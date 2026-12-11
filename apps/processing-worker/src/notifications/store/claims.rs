use super::{
    CLAIM_DURATION, COMPATIBILITY_BYTES, Claim, StoreError, before, cancel, cancellation,
    transaction,
};
use std::time::Duration;
use tokio::time::Instant;
use tokio_postgres::{Client, Row, Transaction};

// Inspect size before loading the payload into the Rust process.
const CANDIDATE: &str = "SELECT id,kind,octet_length(payload::text) AS bytes,attempt_count,max_attempts
    FROM discord_notifications WHERE family='result' AND status='PENDING' AND purged_at IS NULL
      AND ((kind='ocr_completed' AND schema_version=2) OR (kind='analysis_completed' AND schema_version=1))
      AND next_attempt_at<=clock_timestamp() AND NOT(id=ANY($1::text[]))
      AND ($2::text IS NULL OR kind=$2)
    ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED";

async fn candidate(
    tx: &Transaction<'_>,
    preferred_kind: &str,
    excluded: &[String],
    available_bytes: usize,
    allow_oversized: bool,
) -> Result<Option<Row>, StoreError> {
    let Some(oldest) = tx.query_opt(CANDIDATE, &[&excluded, &None::<&str>]).await? else {
        return Ok(None);
    };
    let fits = |row: &Row| -> Result<bool, StoreError> {
        let bytes: i32 = row.try_get("bytes")?;
        Ok(usize::try_from(bytes).map_err(|_error| StoreError::InvalidState)? <= available_bytes)
    };
    if oldest.try_get::<_, &str>("kind")? != preferred_kind
        && fits(&oldest)?
        && let Some(other) = tx
            .query_opt(CANDIDATE, &[&excluded, &Some(preferred_kind)])
            .await?
        && (allow_oversized || fits(&other)?)
    {
        return Ok(Some(other));
    }
    Ok(Some(oldest))
}

pub(crate) async fn claim(
    db: &mut Client,
    preferred_kind: &str,
    excluded: &[String],
    available_bytes: usize,
    allow_oversized: bool,
) -> Result<Option<Claim>, StoreError> {
    let tx = transaction(db).await?;
    expire(&tx).await?;
    for _ in 0..256 {
        let Some(row) = candidate(
            &tx,
            preferred_kind,
            excluded,
            available_bytes,
            allow_oversized,
        )
        .await?
        else {
            break;
        };
        let id: String = row.try_get("id")?;
        let bytes: i32 = row.try_get("bytes")?;
        let bytes_usize = usize::try_from(bytes).map_err(|_error| StoreError::InvalidState)?;
        let count: i32 = row.try_get("attempt_count")?;
        let max: i32 = row.try_get("max_attempts")?;
        if count >= max || bytes > COMPATIBILITY_BYTES {
            let code = if count >= max {
                "attempt_limit"
            } else {
                "invalid_payload"
            };
            tx.execute("UPDATE discord_notifications SET status='FAILED',last_error=$2,terminal_at=clock_timestamp(),updated_at=clock_timestamp() WHERE family='result' AND id=$1", &[&id,&code]).await?;
            continue;
        }
        if let Some(reason) = cancellation(&tx, &id).await? {
            cancel(&tx, &id, &reason).await?;
            continue;
        }
        if bytes_usize > available_bytes && !allow_oversized {
            break;
        }
        let lease_until = Instant::now() + CLAIM_DURATION;
        let held = tx.query_one(
            "UPDATE discord_notifications SET status='IN_FLIGHT',claim_token=gen_random_uuid(),
             claim_expires_at=clock_timestamp()+interval '30 seconds', attempt_count=attempt_count+1,updated_at=clock_timestamp()
             WHERE id=$1 AND family='result'
             RETURNING kind,payload::text,claim_token,part_count,renderer_version,delivery_context,
               ARRAY(SELECT part_no FROM discord_notification_parts WHERE notification_id=$1
                     AND status='DELIVERED' ORDER BY part_no) AS delivered",
            &[&id],
        ).await?;
        let context: Option<serde_json::Value> = held.try_get("delivery_context")?;
        let claim = Claim {
            id,
            kind: held.try_get("kind")?,
            payload: held.try_get("payload")?,
            payload_bytes: bytes_usize,
            token: held.try_get("claim_token")?,
            part_count: held.try_get("part_count")?,
            renderer_version: held.try_get("renderer_version")?,
            context: context.and_then(|value| serde_json::from_value(value).ok()),
            attempt_count: count + 1,
            delivered: held.try_get("delivered")?,
            lease_until,
            lease: tokio::sync::watch::channel(lease_until).0,
        };
        tx.commit().await?;
        return Ok(Some(claim));
    }
    tx.commit().await?;
    Ok(None)
}

pub(crate) async fn renew(db: &mut Client, hold: &mut Claim) -> Result<bool, StoreError> {
    let refreshed = before(hold.lease_until, async {
        let tx = transaction(db).await?;
        let new_deadline = Instant::now() + CLAIM_DURATION;
        let changed = tx.execute("UPDATE discord_notifications SET claim_expires_at=clock_timestamp()+interval '30 seconds',
            updated_at=clock_timestamp() WHERE family='result' AND id=$1 AND status='IN_FLIGHT'
            AND claim_token=$2 AND claim_expires_at>clock_timestamp()", &[&hold.id,&hold.token]).await?;
        tx.commit().await?;
        Ok((changed == 1).then_some(new_deadline))
    }).await?;
    if let Some(deadline) = refreshed {
        hold.lease_until = deadline;
        hold.lease.send_replace(deadline);
    }
    Ok(refreshed.is_some())
}

pub(super) async fn expire(tx: &Transaction<'_>) -> Result<u64, StoreError> {
    let rows = tx.query(
        "SELECT id FROM discord_notifications
         WHERE family='result' AND status IN ('IN_FLIGHT','CANCELLED') AND claim_expires_at<=clock_timestamp()
         ORDER BY id LIMIT 256 FOR UPDATE SKIP LOCKED", &[],
    ).await?;
    let count = u64::try_from(rows.len()).map_err(|_error| StoreError::InvalidState)?;
    if count == 0 {
        return Ok(0);
    }
    let mut ids = Vec::with_capacity(rows.len());
    for row in &rows {
        ids.push(row.try_get::<_, &str>("id")?);
    }
    tx.execute(
        "UPDATE discord_notification_parts p SET
        status=CASE WHEN n.status='CANCELLED' THEN 'CANCELLED' ELSE 'PENDING' END, claim_token=NULL
        FROM discord_notifications n WHERE n.family='result' AND n.id=ANY($1::text[])
        AND p.notification_id=n.id AND p.status='IN_FLIGHT'",
        &[&ids],
    )
    .await?;
    tx.execute("UPDATE discord_notifications SET status=CASE WHEN status='CANCELLED' THEN status
        WHEN attempt_count>=max_attempts THEN 'FAILED' ELSE 'PENDING' END,
        claim_token=NULL,claim_expires_at=NULL,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp(),
        last_error=CASE WHEN status<>'CANCELLED' AND attempt_count>=max_attempts THEN 'attempt_limit' ELSE last_error END,
        terminal_at=CASE WHEN status='CANCELLED' THEN terminal_at WHEN attempt_count>=max_attempts THEN clock_timestamp() END
        WHERE family='result' AND id=ANY($1::text[])", &[&ids]).await?;
    Ok(count)
}

pub(crate) async fn next_due(
    db: &Client,
    excluded: &[String],
) -> Result<Option<Duration>, StoreError> {
    let due = "WITH due AS (
           SELECT min(next_attempt_at) AS at FROM discord_notifications WHERE family='result'
             AND ((kind='ocr_completed' AND schema_version=2) OR (kind='analysis_completed' AND schema_version=1))
             AND status='PENDING' AND purged_at IS NULL AND NOT(id=ANY($1::text[]))
           UNION ALL
           SELECT min(claim_expires_at) FROM discord_notifications WHERE family='result'
             AND ((kind='ocr_completed' AND schema_version=2) OR (kind='analysis_completed' AND schema_version=1))
             AND status IN ('IN_FLIGHT','CANCELLED') AND claim_token IS NOT NULL AND NOT(id=ANY($1::text[])))
         SELECT ceil(extract(epoch FROM (min(at)-clock_timestamp()))*1000)::bigint FROM due";
    let row = tokio::time::timeout(Duration::from_secs(10), db.query_one(due, &[&excluded]))
        .await
        .map_err(|_elapsed| StoreError::Deadline)??;
    let millis: Option<i64> = row.try_get(0)?;
    Ok(millis.map(|value| Duration::from_millis(u64::try_from(value).unwrap_or(0))))
}
