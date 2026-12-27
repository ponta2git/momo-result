use std::sync::Arc;

use futures_util::TryStreamExt;
use momo_analysis_core::{
    canonical::sha256_prefixed,
    contract::{MAXIMUM_SCHEMA_CHUNK_BYTES, ScopeRef},
    insight::{self, Map, Rules, Snapshot, Target},
    model::MAXIMUM_PLAYER_MATCH_ROWS,
};
use serde_json::Value;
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

pub(super) async fn prepare(
    tx: &Transaction<'_>,
    publication: Arc<Publication>,
    key: &str,
    only: Option<Uuid>,
) -> Result<Vec<(Uuid, Input)>, MaterialError> {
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
            contexts.sort_by_cached_key(|value| {
                value.pointer("/match/matchIndex").and_then(Value::as_u64)
            });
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
                if only.is_none_or(|id| id == *member) {
                    target.subject.clone_from(legacy);
                    let input = Input {
                        prepared: insight::prepare(&target, snapshot)?,
                        labels: Labels {
                            publication: Arc::clone(&publication),
                            region: map,
                        },
                    };
                    players.push((*member, input));
                }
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
fn decode(row: &Row, payload: &str, checksum: &str) -> Result<Value, MaterialError> {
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
) -> Result<Vec<Value>, MaterialError> {
    let parameters: [(&(dyn ToSql + Sync), Type); 3] = [
        (&artifact, Type::TEXT),
        (&key, Type::TEXT),
        (&limit, Type::INT8),
    ];
    let rows = tx
        .query_typed_raw(
            "SELECT match_id, source_match_revision::text, payload, checksum
         FROM series_analysis_match_context_artifacts
         WHERE artifact_id = $1 AND scope_key = $2 AND encoded_bytes <= $3 AND item_count = 4",
            parameters,
        )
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

async fn decode_batch(rows: Vec<Row>) -> Result<Vec<Value>, MaterialError> {
    DECODER
        .run(move || {
            rows.into_iter()
                .map(|row| {
                    let mut context = decode(&row, "payload", "checksum")?;
                    if context.get("matchId").and_then(Value::as_str)
                        != Some(row.try_get("match_id")?)
                        || context.get("sourceMatchRevision").and_then(Value::as_str)
                            != Some(row.try_get("source_match_revision")?)
                    {
                        return Err(INVALID);
                    }
                    // Keep the game and player facts; the UI's potentially large lists of links
                    // and display features are not inputs to the evidence index.
                    let game = context
                        .get_mut("match")
                        .and_then(Value::as_object_mut)
                        .ok_or(INVALID)?;
                    game.remove("focusedItemIds");
                    game.remove("features");
                    Ok(context)
                })
                .collect()
        })
        .await?
}
