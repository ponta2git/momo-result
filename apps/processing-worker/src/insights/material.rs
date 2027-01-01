//! Reconstruct insight inputs from one immutable, attested publication. No gameplay is
//! recalculated here. The caller must fence the artifact again when authorizing dispatch.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use momo_analysis_core::{
    contract::{ARTIFACT_SCHEMA_VERSION, ARTIFACT_VALIDATION_CONTRACT_ID},
    insight::{Map, PrepareError, Prepared},
    model::MAXIMUM_PLAYER_MATCH_ROWS,
};
use thiserror::Error;
use tokio_postgres::{Client, IsolationLevel, Row, Transaction, types::Type};
use uuid::Uuid;

use crate::series_analysis::control::ALGORITHM_VERSION;

mod scope;

#[cfg(test)]
pub(crate) mod fixture;
#[cfg(test)]
mod tests;

#[derive(Debug, Error)]
pub(super) enum MaterialError {
    #[error("could not read the insight publication")]
    Database(#[source] tokio_postgres::Error),
    #[error("insight materialization timed out")]
    Deadline,
    #[error("missing, obsolete or inconsistent insight publication")]
    Invalid,
    #[error("invalid insight evidence")]
    Evidence(#[from] PrepareError),
    #[error("insight preparation task interrupted")]
    Task(#[from] tokio::task::JoinError),
}

// SQL statement deadlines fire before the end-to-end timeout. Unlike
// connection interruptions (also class 57), retrying a large read on every
// scan can starve later requests. Lock contention has its own shorter limit.
impl From<tokio_postgres::Error> for MaterialError {
    fn from(error: tokio_postgres::Error) -> Self {
        if error.code() == Some(&tokio_postgres::error::SqlState::QUERY_CANCELED) {
            Self::Deadline
        } else {
            Self::Database(error)
        }
    }
}

impl MaterialError {
    pub(super) fn is_transient(&self) -> bool {
        match self {
            Self::Database(error) => error.code().is_none_or(|code| {
                matches!(code.code().get(..2), Some("08" | "40" | "53" | "57" | "58"))
                    || crate::postgres::is_lock_contention(error)
            }),
            Self::Task(error) => error.is_cancelled(),
            Self::Deadline | Self::Invalid | Self::Evidence(_) => false,
        }
    }
}

struct Publication {
    artifact: String,
    title: String,
    revision: i64,
    members: BTreeMap<String, (Uuid, String)>,
    maps: BTreeMap<String, Map>,
}

impl Publication {
    // Resolve typed IDs against one snapshot, including every match in a combined scope.
    fn region(&self, row: &Row) -> Result<Option<Map>, MaterialError> {
        row.try_get::<_, Option<&str>>("map_master_id")?
            .map(|id| self.maps.get(id).copied().ok_or(MaterialError::Invalid))
            .transpose()
    }
}

/// The mutable labels used in one prepared input never travel to the ledger. Compare
/// them again under the publication lock before either outward call and on receipt.
pub(super) struct Labels {
    publication: Arc<Publication>,
    region: Option<Map>,
}

pub(super) struct Input {
    pub(super) prepared: Prepared,
    pub(super) labels: Labels,
}

impl Labels {
    /// Read after locking the title, in a fresh `READ COMMITTED` statement. Renames
    /// take the same lock when withdrawing readings, without revising the analysis.
    pub(super) async fn matches(
        &self,
        tx: &Transaction<'_>,
        key: &str,
    ) -> Result<bool, MaterialError> {
        let rows = tx
            .query_typed(
                include_str!("material/labels.sql"),
                &[(&self.publication.artifact, Type::TEXT), (&key, Type::TEXT)],
            )
            .await?;
        if rows.len() != self.publication.members.len() {
            return Ok(false);
        }
        for row in rows {
            let Some((id, name)) = self
                .publication
                .members
                .get(row.try_get::<_, &str>("legacy_id")?)
            else {
                return Ok(false);
            };
            if row.try_get::<_, Uuid>("id")? != *id
                || row.try_get::<_, &str>("display_name")? != name
                || self.publication.region(&row)? != self.region
            {
                return Ok(false);
            }
        }
        // Even a combined scope uses the East/West meaning of its component maps.
        Ok(self.publication.maps == map_labels(tx, &self.publication.artifact).await?)
    }
}

async fn map_labels(
    tx: &Transaction<'_>,
    artifact: &str,
) -> Result<BTreeMap<String, Map>, MaterialError> {
    // Apply the catalog's code-point limit before Unicode trimming. Oversized or
    // missing names must invalidate the whole estimate, not disappear from the join.
    const MAP_NAME_CODE_POINTS: i32 = 256;
    let mut maps = BTreeMap::new();
    for row in tx
        .query_typed(
            "SELECT s.map_master_id, CASE WHEN char_length(m.name) <= $2 THEN m.name END AS map_name
         FROM series_analysis_scope_aggregate_artifacts s
         JOIN series_analysis_artifact_identities a ON a.legacy_id=s.artifact_id
         LEFT JOIN map_masters m ON m.game_title_id=a.game_title_id AND m.legacy_id=s.map_master_id
         WHERE s.artifact_id=$1 AND s.map_master_id IS NOT NULL AND s.season_master_id IS NULL",
            &[(&artifact, Type::TEXT), (&MAP_NAME_CODE_POINTS, Type::INT4)],
        )
        .await?
    {
        let region = match row.try_get::<_, Option<&str>>("map_name")?.map(str::trim) {
            Some("東日本" | "東日本編") => Map::East,
            Some("西日本" | "西日本編") => Map::West,
            _ => return Err(MaterialError::Invalid),
        };
        maps.insert(row.try_get("map_master_id")?, region);
    }
    Ok(maps)
}

/// Dispatch leases are issued in scope order. Keep only the remaining inputs
/// for that scope and batch. Each use still needs a matching binding, a fresh
/// authorization and a check of mutable labels. No wait or error retains data.
#[derive(Default)]
pub(super) struct Pending {
    batch: Option<(Uuid, Uuid)>,
    players: Vec<(String, Uuid, Input)>,
}

impl Pending {
    pub(super) async fn take(
        &mut self,
        client: &mut Client,
        batch: Uuid,
        artifact: Uuid,
        scope: &str,
        member: Uuid,
        siblings: &[Uuid],
    ) -> Result<Input, MaterialError> {
        let matching = |(key, id, _): &(String, Uuid, Input)| key == scope && *id == member;
        if self.batch == Some((batch, artifact))
            && let Some(i) = self.players.iter().position(matching)
        {
            return Ok(self.players.swap_remove(i).2);
        }
        self.players.clear();
        // A fill after partial success can have a single missing member.
        let mut selected = siblings.to_vec();
        selected.push(member);
        selected.sort_unstable();
        selected.dedup();
        let mut players = prepare(
            client,
            artifact,
            Some((scope, &selected)),
            std::convert::identity,
        )
        .await?;
        let i = players
            .iter()
            .position(matching)
            .ok_or(MaterialError::Invalid)?;
        let input = players.swap_remove(i).2;
        self.batch = Some((batch, artifact));
        self.players = players;
        Ok(input)
    }
}

/// Retain only the caller's projection before moving to the next scope.
/// A price estimate never accumulates the full set of requests or citations.
pub(super) async fn prepare<T: Send + 'static>(
    client: &mut Client,
    artifact: Uuid,
    only: Option<(&str, &[Uuid])>,
    project: fn(Input) -> T,
) -> Result<Vec<(String, Uuid, T)>, MaterialError> {
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    tx.batch_execute("SET LOCAL lock_timeout = '500ms'; SET LOCAL statement_timeout = '5s'")
        .await?;
    // The full roster is priced before booking. Only a delivery lease can
    // request a subset of an already booked batch.
    let phase = if only.is_some() {
        Phase::Dispatch
    } else {
        Phase::Admission
    };
    let (publication, scopes) = publication(&tx, artifact, phase).await?;
    let mut results = Vec::new();
    for key in scopes {
        if only.is_some_and(|(selected, _)| key != selected) {
            continue;
        }
        let players = scope::prepare(
            &tx,
            Arc::clone(&publication),
            &key,
            only.map(|(_, ids)| ids.to_vec()),
            project,
        )
        .await?;
        for (id, prepared) in players {
            results.push((key.clone(), id, prepared));
        }
    }
    if only.is_some_and(|(_, ids)| results.len() != ids.len()) {
        return Err(MaterialError::Invalid);
    }
    tx.commit().await?;
    Ok(results)
}

enum Phase {
    Admission,
    Dispatch,
}

pub(super) async fn current(tx: &Transaction<'_>, id: Uuid) -> Result<bool, tokio_postgres::Error> {
    Ok(target_count(tx, id).await?.is_some())
}

/// Scope keys on a validated publication index exactly the non-empty scopes.
pub(super) async fn target_count(
    tx: &Transaction<'_>,
    id: Uuid,
) -> Result<Option<i32>, tokio_postgres::Error> {
    header(tx, id, Phase::Admission, false)
        .await?
        .map(|row| row.try_get("target_count"))
        .transpose()
}

pub(super) async fn dispatchable(
    tx: &Transaction<'_>,
    id: Uuid,
) -> Result<bool, tokio_postgres::Error> {
    Ok(header(tx, id, Phase::Dispatch, false).await?.is_some())
}

async fn header(
    tx: &Transaction<'_>,
    id: Uuid,
    phase: Phase,
    include_scopes: bool,
) -> Result<Option<Row>, tokio_postgres::Error> {
    let limit = i64::try_from(MAXIMUM_PLAYER_MATCH_ROWS).unwrap_or(i64::MAX);
    tx.query_typed_opt(
        include_str!("material/publication.sql"),
        &[
            (&id, Type::UUID),
            (&ALGORITHM_VERSION, Type::TEXT),
            (&i64::from(ARTIFACT_SCHEMA_VERSION), Type::INT8),
            (&ARTIFACT_VALIDATION_CONTRACT_ID, Type::TEXT),
            (&limit, Type::INT8),
            (&include_scopes, Type::BOOL),
            (&matches!(phase, Phase::Dispatch), Type::BOOL),
        ],
    )
    .await
}

async fn publication(
    tx: &Transaction<'_>,
    id: Uuid,
    phase: Phase,
) -> Result<(Arc<Publication>, Vec<String>), MaterialError> {
    let row = header(tx, id, phase, true)
        .await?
        .ok_or(MaterialError::Invalid)?;
    let artifact: String = row.try_get("id")?;
    let scopes: Vec<String> = row.try_get("scope_keys")?;
    if scopes.iter().collect::<BTreeSet<_>>().len() != scopes.len()
        || (!scopes.is_empty() && !scopes.iter().any(|key| key == "overall"))
    {
        return Err(MaterialError::Invalid);
    }
    // The reference table indexes exactly the four published players by legacy ID.
    // Resolve display names and native IDs from those rows only, never login accounts.
    let mut members = BTreeMap::new();
    if !scopes.is_empty() {
        let rows = tx
            .query_typed(
                "SELECT m.legacy_id, m.id, m.display_name
             FROM series_analysis_outlook_reference_artifacts r
             JOIN members m ON m.legacy_id = r.member_id
             WHERE r.artifact_id = $1 AND r.scope_key = 'overall' LIMIT 5",
                &[(&artifact, Type::TEXT)],
            )
            .await?;
        for player in rows {
            members.insert(player.try_get(0)?, (player.try_get(1)?, player.try_get(2)?));
        }
        if members.len() != 4 {
            return Err(MaterialError::Invalid);
        }
    }
    let publication = Publication {
        maps: map_labels(tx, &artifact).await?,
        artifact,
        title: row.try_get("game_title_id")?,
        revision: row.try_get("input_revision")?,
        members,
    };
    Ok((Arc::new(publication), scopes))
}
