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
    Database(#[from] tokio_postgres::Error),
    #[error("missing, obsolete or inconsistent insight publication")]
    Invalid,
    #[error("invalid insight evidence")]
    Evidence(#[from] PrepareError),
    #[error("insight preparation task interrupted")]
    Task(#[from] tokio::task::JoinError),
}

impl MaterialError {
    pub(super) fn is_transient(&self) -> bool {
        match self {
            Self::Database(error) => error.code().is_none_or(|code| {
                matches!(code.code().get(..2), Some("08" | "40" | "53" | "57" | "58"))
                    || crate::postgres::is_lock_contention(error)
            }),
            Self::Task(error) => error.is_cancelled(),
            Self::Invalid | Self::Evidence(_) => false,
        }
    }
}

struct Publication {
    artifact: String,
    title: String,
    revision: i64,
    members: BTreeMap<String, (Uuid, String)>,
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
                &[
                    (&self.publication.artifact, Type::TEXT),
                    (&key, Type::TEXT),
                    (&self.publication.title, Type::TEXT),
                ],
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
                || scope::region(&row)? != self.region
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

/// Project each prepared input before moving to the next scope. Batch estimates retain
/// only the caller's compact projection. A single dispatch can use the identity function.
pub(super) async fn prepare<T>(
    client: &mut Client,
    artifact: Uuid,
    only: Option<(&str, Uuid)>,
    mut project: impl FnMut(Input) -> T,
) -> Result<Vec<(String, Uuid, T)>, MaterialError> {
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    tx.batch_execute("SET LOCAL statement_timeout = '5s'")
        .await?;
    let (publication, scopes) = publication(&tx, artifact).await?;
    let mut results = Vec::new();
    for key in scopes {
        if only.is_some_and(|(selected, _)| key != selected) {
            continue;
        }
        let players =
            scope::prepare(&tx, Arc::clone(&publication), &key, only.map(|(_, id)| id)).await?;
        for (id, prepared) in players {
            results.push((key.clone(), id, project(prepared)));
        }
    }
    if only.is_some() && results.len() != 1 {
        return Err(MaterialError::Invalid);
    }
    tx.commit().await?;
    Ok(results)
}

pub(super) async fn current(tx: &Transaction<'_>, id: Uuid) -> Result<bool, tokio_postgres::Error> {
    Ok(header(tx, id, false).await?.is_some())
}

async fn header(
    tx: &Transaction<'_>,
    id: Uuid,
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
        ],
    )
    .await
}

async fn publication(
    tx: &Transaction<'_>,
    id: Uuid,
) -> Result<(Arc<Publication>, Vec<String>), MaterialError> {
    let row = header(tx, id, true).await?.ok_or(MaterialError::Invalid)?;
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
        artifact,
        title: row.try_get("game_title_id")?,
        revision: row.try_get("input_revision")?,
        members,
    };
    Ok((Arc::new(publication), scopes))
}
