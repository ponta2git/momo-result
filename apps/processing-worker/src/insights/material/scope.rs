use std::sync::Arc;

use futures_util::TryStreamExt;
use momo_analysis_core::{
    canonical::sha256_prefixed,
    contract::{MAXIMUM_SCHEMA_CHUNK_BYTES, ScopeRef},
    insight::{self, Map, MatchContext, Rules, Snapshot, Target},
    model::MAXIMUM_PLAYER_MATCH_ROWS,
};
use serde::de::DeserializeOwned;
use tokio_postgres::{
    Row, Transaction,
    types::{ToSql, Type},
};
use uuid::Uuid;

use super::{Input, Labels, MaterialError, Publication};
use crate::blocking::BlockingWork;

const INVALID: MaterialError = MaterialError::Invalid;
// Analysis finalization inspects its own admission flag on timeout. A cancelled
// insight read must neither set that flag nor overlap a subsequent insight decode.
static DECODER: BlockingWork = BlockingWork::new();

pub(super) async fn prepare<T: Send + 'static>(
    tx: &Transaction<'_>,
    publication: Arc<Publication>,
    key: &str,
    selected: Option<Vec<Uuid>>,
    project: fn(Input) -> T,
) -> Result<Vec<(Uuid, T)>, MaterialError> {
    let limit = i64::try_from(MAXIMUM_SCHEMA_CHUNK_BYTES).map_err(|_err| INVALID)?;
    let row = tx
        .query_typed_opt(
            include_str!("scope.sql"),
            &[
                (&publication.artifact, Type::TEXT),
                (&key, Type::TEXT),
                (&publication.title, Type::TEXT),
                (&limit, Type::INT8),
            ],
        )
        .await?
        .ok_or(INVALID)?;
    let (scope, map) = scope_identity(&row)?;
    let item_count =
        usize::try_from(row.try_get::<_, i32>("item_count")?).map_err(|_err| INVALID)?;
    if scope.key() != key || item_count > MAXIMUM_PLAYER_MATCH_ROWS {
        return Err(INVALID);
    }
    let mut contexts = contexts(tx, &publication.artifact, key, item_count / 4, limit).await?;
    DECODER
        .run(move || {
            contexts.sort_unstable_by_key(MatchContext::match_index);
            MatchContext::number_seasons(&mut contexts);
            let aggregate = decode(&row, "aggregate_payload", "aggregate_checksum")?;
            let review = decode(&row, "review_payload", "review_checksum")?;
            let achievements = (scope == ScopeRef::Overall)
                .then(|| decode(&row, "achievement_payload", "achievement_checksum"))
                .transpose()?;
            drop(row);
            let snapshot = Snapshot {
                game_title_id: &publication.title,
                input_revision: publication.revision,
                aggregate: &aggregate,
                review: &review,
                contexts: &contexts,
                achievements: achievements.as_ref(),
            };
            let mut target = Target {
                rule_set: Rules::Momotetsu2OneYear,
                artifact: publication.artifact.clone(),
                scope,
                map,
                subject: String::new(),
                names: publication
                    .members
                    .iter()
                    .map(|(legacy, (_, name))| (legacy.clone(), name.clone()))
                    .collect(),
            };
            let mut players = Vec::new();
            for (legacy, (member, _)) in &publication.members {
                if selected.as_ref().is_some_and(|ids| !ids.contains(member)) {
                    continue;
                }
                target.subject.clone_from(legacy);
                let input = Input {
                    prepared: insight::prepare(&target, snapshot)?,
                    labels: Labels {
                        publication: Arc::clone(&publication),
                        region: map,
                    },
                };
                players.push((*member, project(input)));
            }
            Ok(players)
        })
        .await?
}

fn scope_identity(row: &Row) -> Result<(ScopeRef, Option<Map>), MaterialError> {
    let season = row.try_get::<_, Option<String>>("season_master_id")?;
    let map = row.try_get::<_, Option<String>>("map_master_id")?;
    let region = region(row)?;
    let scope = match (season, map) {
        (None, None) => ScopeRef::Overall,
        (Some(season_master_id), None) => ScopeRef::Season { season_master_id },
        (None, Some(map_master_id)) => ScopeRef::Map { map_master_id },
        (Some(season_master_id), Some(map_master_id)) => ScopeRef::SeasonMap {
            season_master_id,
            map_master_id,
        },
    };
    Ok((scope, region))
}

pub(super) fn region(row: &Row) -> Result<Option<Map>, MaterialError> {
    let mapped = row.try_get::<_, Option<&str>>("map_master_id")?.is_some();
    let name = row.try_get::<_, Option<&str>>("map_name")?;
    match (mapped, name.map(str::trim)) {
        (false, None) => Ok(None),
        (true, Some("東日本" | "東日本編")) => Ok(Some(Map::East)),
        (true, Some("西日本" | "西日本編")) => Ok(Some(Map::West)),
        _ => Err(INVALID),
    }
}

// The full validator attested the original canonical bytes before publication. Verify
// the immutable resource checksum on read and let analysis-core check the joined facts.
fn decode<T: DeserializeOwned>(
    row: &Row,
    payload: &str,
    checksum: &str,
) -> Result<T, MaterialError> {
    let bytes = row.try_get::<_, &[u8]>(payload)?;
    if sha256_prefixed(bytes) != row.try_get::<_, &str>(checksum)? {
        return Err(INVALID);
    }
    serde_json::from_slice(bytes).map_err(|_err| INVALID)
}

async fn contexts(
    tx: &Transaction<'_>,
    artifact: &str,
    key: &str,
    count: usize,
    limit: i64,
) -> Result<Vec<MatchContext>, MaterialError> {
    let parameters: [(&(dyn ToSql + Sync), Type); 3] = [
        (&artifact, Type::TEXT),
        (&key, Type::TEXT),
        (&limit, Type::INT8),
    ];
    let rows = tx
        .query_typed_raw(include_str!("contexts.sql"), parameters)
        .await?;
    tokio::pin!(rows);
    let mut result = Vec::with_capacity(count);
    let mut batch = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.try_next().await? {
        if result.len() + batch.len() >= count {
            return Err(INVALID);
        }
        let size =
            u64::try_from(row.try_get::<_, &[u8]>("payload")?.len()).map_err(|_err| INVALID)?;
        if bytes + size > MAXIMUM_SCHEMA_CHUNK_BYTES {
            result.extend(decode_batch(std::mem::take(&mut batch)).await?);
            bytes = 0;
        }
        batch.push(row);
        bytes += size;
    }
    result.extend(decode_batch(batch).await?);
    if result.len() != count {
        return Err(INVALID);
    }
    Ok(result)
}

async fn decode_batch(rows: Vec<Row>) -> Result<Vec<MatchContext>, MaterialError> {
    DECODER
        .run(move || {
            rows.into_iter()
                .map(|row| {
                    let mut context: MatchContext = decode(&row, "payload", "checksum")?;
                    if context.match_id() != row.try_get::<_, &str>("match_id")?
                        || context.source_revision()
                            != row.try_get::<_, &str>("source_match_revision")?
                    {
                        return Err(INVALID);
                    }
                    let extra = serde_json::from_value(row.try_get("supplement")?)
                        .map_err(|_error| INVALID)?;
                    context.attach(&extra, region(&row)?.ok_or(INVALID)?)?;
                    Ok(context)
                })
                .collect()
        })
        .await?
}
