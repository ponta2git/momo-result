use super::{
    CLAIM_DURATION, COMPATIBILITY_BYTES, Claim, DeliveryContext, Failure, ROW_BATCH_SIZE,
    SUPPORTED_SCHEMAS, StoreError, alternate, before, cancel, cancellation, transaction,
};
use momo_notifications::NotificationKind;
use std::time::Duration;
use tokio::time::Instant;
use tokio_postgres::{Client, Row, Transaction};

const CANDIDATE: &str = "
    SELECT id, kind, octet_length(payload::text) AS bytes, attempt_count, max_attempts
    FROM discord_notifications
    WHERE family = 'result' AND status = 'PENDING' AND purged_at IS NULL
      AND schema_version = ($4::jsonb ->> kind)::integer
      AND next_attempt_at <= clock_timestamp() AND NOT (id = ANY($1::text[]))
      AND ($2::text IS NULL OR kind = $2)
      AND ($3::integer IS NULL OR octet_length(payload::text) <= $3)
    ORDER BY next_attempt_at, id
    LIMIT 1 FOR UPDATE SKIP LOCKED";

async fn candidate(
    tx: &Transaction<'_>,
    preferred_kind: NotificationKind,
    excluded: &[String],
    available_bytes: i32,
    allow_oversized: bool,
) -> Result<Option<Row>, StoreError> {
    let first = tx
        .query_opt(
            CANDIDATE,
            &[&excluded, &None::<&str>, &None::<i32>, &*SUPPORTED_SCHEMAS],
        )
        .await?;
    let Some(oldest) = first else { return Ok(None) };
    let kind =
        NotificationKind::from_name(oldest.try_get("kind")?).ok_or(StoreError::InvalidState)?;
    let bytes: i32 = oldest.try_get("bytes")?;
    if bytes > available_bytes {
        if allow_oversized || excluded.is_empty() {
            return Ok(Some(oldest));
        }
        // While its own kind is already running, the oldest large row can share this
        // turn with the other kind. Once that other kind is running, let the slots drain.
        let running = tx
            .query_one(
                "SELECT COALESCE(bool_and(kind = $2), false)
                 FROM discord_notifications WHERE family = 'result' AND id = ANY($1::text[])",
                &[&excluded, &kind.as_str()],
            )
            .await?;
        if running.try_get::<_, bool>(0)? {
            let small = tx
                .query_opt(
                    CANDIDATE,
                    &[
                        &excluded,
                        &Some(alternate(kind).as_str()),
                        &Some(available_bytes),
                        &*SUPPORTED_SCHEMAS,
                    ],
                )
                .await?;
            if small.is_some() {
                return Ok(small);
            }
        }
    } else if kind != preferred_kind {
        let preferred = tx
            .query_opt(
                CANDIDATE,
                &[
                    &excluded,
                    &Some(preferred_kind.as_str()),
                    &None::<i32>,
                    &*SUPPORTED_SCHEMAS,
                ],
            )
            .await?;
        if let Some(other) = preferred
            && other.try_get::<_, i32>("bytes")? <= available_bytes
        {
            return Ok(Some(other));
        }
    }
    Ok(Some(oldest))
}

pub(crate) async fn claim(
    db: &mut Client,
    preferred_kind: NotificationKind,
    excluded: &[String],
    available_bytes: usize,
    allow_oversized: bool,
) -> Result<Option<Claim>, StoreError> {
    let tx = transaction(db).await?;
    expire(&tx).await?;
    let available = i32::try_from(available_bytes).unwrap_or(i32::MAX);
    for _ in 0..ROW_BATCH_SIZE {
        let row = candidate(&tx, preferred_kind, excluded, available, allow_oversized).await?;
        let Some(row) = row else { break };
        let id: String = row.try_get("id")?;
        let bytes: i32 = row.try_get("bytes")?;
        let attempts: i32 = row.try_get("attempt_count")?;
        let maximum: i32 = row.try_get("max_attempts")?;
        if attempts >= maximum || bytes > COMPATIBILITY_BYTES {
            let failure = if attempts >= maximum {
                Failure::AttemptLimit
            } else {
                Failure::InvalidPayload
            };
            reject_candidate(&tx, &id, failure).await?;
            continue;
        }
        if let Some(reason) = cancellation(&tx, &id).await? {
            cancel(&tx, &id, &reason).await?;
            continue;
        }
        if bytes > available && !allow_oversized {
            break;
        }
        let lease_until = Instant::now() + CLAIM_DURATION;
        let held = tx
            .query_one(
                "UPDATE discord_notifications
                 SET status = 'IN_FLIGHT', claim_token = gen_random_uuid(),
                     claim_expires_at = clock_timestamp() + make_interval(secs => $2),
                     attempt_count = attempt_count + 1, updated_at = clock_timestamp()
                 WHERE id = $1 AND family = 'result'
                 RETURNING kind, payload::text, claim_token, part_count, renderer_version,
                           delivery_context::text, ARRAY(
                               SELECT part_no FROM discord_notification_parts
                               WHERE notification_id = $1 AND status = 'DELIVERED'
                               ORDER BY part_no
                           ) AS delivered",
                &[&id, &CLAIM_DURATION.as_secs_f64()],
            )
            .await?;
        let saved: Option<&str> = held.try_get("delivery_context")?;
        let part_count: i32 = held.try_get("part_count")?;
        let context = if part_count == 0 && saved.is_none() {
            None
        } else {
            let parsed = saved
                .and_then(|value| serde_json::from_str::<DeliveryContext>(value).ok())
                .filter(|value| {
                    part_count > 0 && momo_notifications::valid_snowflake(&value.channel_id)
                });
            let Some(context) = parsed else {
                reject_candidate(&tx, &id, Failure::UnsupportedRenderer).await?;
                continue;
            };
            Some(context)
        };
        let claim = Claim {
            id,
            kind: NotificationKind::from_name(held.try_get("kind")?)
                .ok_or(StoreError::InvalidState)?,
            payload: held.try_get("payload")?,
            payload_bytes: usize::try_from(bytes).map_err(|_error| StoreError::InvalidState)?,
            token: held.try_get("claim_token")?,
            part_count,
            renderer_version: held.try_get("renderer_version")?,
            context,
            attempt_count: attempts + 1,
            delivered: held.try_get("delivered")?,
            lease_until,
        };
        tx.commit().await?;
        return Ok(Some(claim));
    }
    tx.commit().await?;
    Ok(None)
}

async fn reject_candidate(
    tx: &Transaction<'_>,
    id: &str,
    failure: Failure,
) -> Result<(), StoreError> {
    // This transaction already locked the candidate. No owner has received this claim.
    tx.execute(
        "UPDATE discord_notifications
         SET status = 'FAILED', claim_token = NULL, claim_expires_at = NULL, last_error = $2,
             terminal_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE family = 'result' AND id = $1",
        &[&id, &failure.as_str()],
    )
    .await?;
    Ok(())
}

pub(crate) async fn renew(db: &mut Client, hold: &mut Claim) -> Result<bool, StoreError> {
    let refreshed = before(hold.lease_until, async {
        let tx = transaction(db).await?;
        let deadline = Instant::now() + CLAIM_DURATION;
        let changed = tx
            .execute(
                "UPDATE discord_notifications
                 SET claim_expires_at = clock_timestamp() + make_interval(secs => $3),
                     updated_at = clock_timestamp()
                 WHERE family = 'result' AND id = $1 AND status = 'IN_FLIGHT'
                   AND claim_token = $2 AND claim_expires_at > clock_timestamp()",
                &[&hold.id, &hold.token, &CLAIM_DURATION.as_secs_f64()],
            )
            .await?;
        tx.commit().await?;
        Ok((changed == 1).then_some(deadline))
    })
    .await?;
    if let Some(deadline) = refreshed {
        hold.lease_until = deadline;
    }
    Ok(refreshed.is_some())
}

pub(super) async fn expire(tx: &Transaction<'_>) -> Result<u64, StoreError> {
    let rows = tx
        .query(
            "SELECT id FROM discord_notifications
             WHERE family = 'result' AND status IN ('IN_FLIGHT', 'CANCELLED')
               AND claim_expires_at <= clock_timestamp()
             ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED",
            &[&i64::from(ROW_BATCH_SIZE)],
        )
        .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let mut ids = Vec::with_capacity(rows.len());
    for row in &rows {
        ids.push(row.try_get::<_, &str>("id")?);
    }
    tx.execute(
        "UPDATE discord_notification_parts p
         SET status = CASE WHEN n.status = 'CANCELLED' THEN 'CANCELLED' ELSE 'PENDING' END,
             claim_token = NULL
         FROM discord_notifications n
         WHERE n.family = 'result' AND n.id = ANY($1::text[])
           AND p.notification_id = n.id AND p.status = 'IN_FLIGHT'",
        &[&ids],
    )
    .await?;
    let expired = tx
        .execute(
            "UPDATE discord_notifications
             SET status = CASE WHEN status = 'CANCELLED' THEN status
                               WHEN attempt_count >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
                 claim_token = NULL, claim_expires_at = NULL,
                 next_attempt_at = clock_timestamp(), updated_at = clock_timestamp(),
                 last_error = CASE WHEN status <> 'CANCELLED' AND attempt_count >= max_attempts
                                   THEN 'attempt_limit' ELSE last_error END,
                 terminal_at = CASE WHEN status = 'CANCELLED' THEN terminal_at
                                    WHEN attempt_count >= max_attempts THEN clock_timestamp() END
             WHERE family = 'result' AND id = ANY($1::text[])",
            &[&ids],
        )
        .await?;
    Ok(expired)
}

pub(crate) async fn next_due(
    db: &Client,
    excluded: &[String],
    available_bytes: usize,
    allow_oversized: bool,
) -> Result<Option<Duration>, StoreError> {
    let available = i32::try_from(available_bytes).unwrap_or(i32::MAX);
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] =
        &[&excluded, &available, &allow_oversized, &*SUPPORTED_SCHEMAS];
    let row = tokio::time::timeout(
        Duration::from_secs(10),
        db.query_one(include_str!("next_due.sql"), params),
    )
    .await
    .map_err(|_elapsed| StoreError::Deadline)??;
    let millis: Option<i64> = row.try_get(0)?;
    Ok(millis.map(|value| Duration::from_millis(u64::try_from(value).unwrap_or(0))))
}
