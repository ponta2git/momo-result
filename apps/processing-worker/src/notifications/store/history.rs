use super::{StoreError, cancel, cancellation, claims::expire, transaction};
use serde_json::Value;
use tokio_postgres::Client;

/// Reclaim abandoned result claims and prune one bounded batch per transaction. Parents and
/// result identities remain permanently deduplicated even after their payload is purged.
pub(crate) async fn maintenance(db: &mut Client) -> Result<u64, StoreError> {
    let mut total = 0;
    for _ in 0..16 {
        let tx = transaction(db).await?;
        let expired = expire(&tx).await?;
        let rows = tx.query(
            "SELECT n.id FROM discord_notifications n WHERE family='result' AND purged_at IS NULL
                AND claim_token IS NULL AND ((status='DELIVERED' AND terminal_at<=clock_timestamp()-interval '7 days')
                OR (status IN ('FAILED','CANCELLED') AND terminal_at<=clock_timestamp()-interval '30 days'))
                AND NOT EXISTS (SELECT FROM discord_notification_parts WHERE notification_id=n.id AND status='IN_FLIGHT')
             ORDER BY n.id LIMIT 256 FOR UPDATE SKIP LOCKED", &[],
        ).await?;
        let mut ids = Vec::with_capacity(rows.len());
        for row in &rows {
            ids.push(row.try_get::<_, &str>("id")?);
        }
        let purged = if ids.is_empty() {
            0
        } else {
            tx.execute(
                "DELETE FROM discord_notification_parts WHERE notification_id=ANY($1::text[])",
                &[&ids],
            )
            .await?;
            tx.execute(
                "DELETE FROM discord_notification_targets WHERE notification_id=ANY($1::text[])",
                &[&ids],
            )
            .await?;
            tx.execute("UPDATE discord_notifications SET payload=NULL,delivery_context=NULL,purged_at=clock_timestamp(),
                last_error=NULL,updated_at=clock_timestamp() WHERE family='result' AND id=ANY($1::text[])", &[&ids]).await?
        };
        tx.commit().await?;
        total += expired + purged;
        if expired < 256 && purged < 256 {
            break;
        }
    }
    Ok(total)
}

/// Only safe state/part evidence is visible to the CLI; never return payload, endpoint or token.
pub(crate) async fn inspect(db: &mut Client, id: &str) -> Result<Option<Value>, StoreError> {
    let tx = transaction(db).await?;
    let Some(row)=tx.query_opt(
        "SELECT n.status='FAILED' AND n.purged_at IS NULL AND
                ((n.kind='ocr_completed' AND n.schema_version=2) OR (n.kind='analysis_completed' AND n.schema_version=1)) AS eligible,
         jsonb_build_object('notificationId',n.id,'sourceJobId',r.source_job_id,'kind',n.kind,'status',n.status,
               'attemptCount',n.attempt_count,'maxAttempts',n.max_attempts,'retryCycle',n.retry_cycle,
               'nextAttemptAt',n.next_attempt_at,'claimExpiresAt',n.claim_expires_at,
               'cancelReason',n.cancel_reason,'lastError',n.last_error,'purgedAt',n.purged_at,
               'partCount',n.part_count,'rendererVersion',n.renderer_version,
               'parts',COALESCE((SELECT jsonb_agg(jsonb_build_object('partNo',p.part_no,'status',p.status,
                  'attemptCount',p.attempt_count,'deliveredMessageId',p.delivered_message_id) ORDER BY p.part_no)
                  FROM discord_notification_parts p WHERE p.notification_id=n.id),'[]'::jsonb)) AS state
         FROM discord_notifications n JOIN discord_notification_results r ON r.notification_id=n.id
         WHERE n.family='result' AND n.id=$1", &[&id],
    ).await? else { return Ok(None); };
    let eligible: bool = row.try_get("eligible")?;
    let retryable = eligible && cancellation(&tx, id).await?.is_none();
    let mut state: Value = row.try_get("state")?;
    state
        .as_object_mut()
        .ok_or(StoreError::InvalidState)?
        .insert("retryable".to_owned(), Value::Bool(retryable));
    tx.commit().await?;
    Ok(Some(state))
}

pub(crate) async fn retry(db: &mut Client, id: &str) -> Result<bool, StoreError> {
    let tx = transaction(db).await?;
    let row=tx.query_opt("SELECT id FROM discord_notifications WHERE id=$1 AND family='result' AND status='FAILED'
        AND purged_at IS NULL AND ((kind='ocr_completed' AND schema_version=2) OR (kind='analysis_completed' AND schema_version=1))
        FOR UPDATE", &[&id]).await?;
    if row.is_none() {
        return Ok(false);
    }
    if let Some(reason) = cancellation(&tx, id).await? {
        cancel(&tx, id, &reason).await?;
        tx.commit().await?;
        return Ok(false);
    }
    tx.execute("UPDATE discord_notifications SET status='PENDING',attempt_count=0,retry_cycle=retry_cycle+1,
        terminal_at=NULL,last_error=NULL,next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE id=$1 AND family='result'", &[&id]).await?;
    tx.commit().await?;
    Ok(true)
}
