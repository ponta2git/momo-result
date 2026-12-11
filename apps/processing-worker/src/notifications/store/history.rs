use super::{
    ROW_BATCH_SIZE, SUPPORTED_SCHEMAS, StoreError, cancel, cancellation, claims::expire,
    transaction,
};
use serde_json::Value;
use tokio_postgres::Client;

/// Purge retained terminal bodies in bounded transactions. The parent and result identities
/// remain available for content comparison after their payload and parts are pruned.
pub(crate) async fn maintenance(db: &mut Client) -> Result<u64, StoreError> {
    let mut total = 0;
    for _ in 0..16 {
        let tx = transaction(db).await?;
        let expired = expire(&tx).await?;
        let rows = tx
            .query(
                "SELECT n.id FROM discord_notifications n
                 WHERE n.family = 'result' AND n.purged_at IS NULL AND n.claim_token IS NULL
                   AND ((n.status = 'DELIVERED' AND n.terminal_at <= clock_timestamp() - interval '7 days')
                     OR (n.status IN ('FAILED', 'CANCELLED') AND n.terminal_at <= clock_timestamp() - interval '30 days'))
                   AND NOT EXISTS (
                       SELECT FROM discord_notification_parts
                       WHERE notification_id = n.id AND status = 'IN_FLIGHT'
                   )
                 ORDER BY n.id LIMIT $1 FOR UPDATE SKIP LOCKED",
                &[&i64::from(ROW_BATCH_SIZE)],
            )
            .await?;
        let mut ids = Vec::with_capacity(rows.len());
        for row in &rows {
            ids.push(row.try_get::<_, &str>("id")?);
        }
        let purged = if ids.is_empty() {
            0
        } else {
            tx.execute(
                "DELETE FROM discord_notification_parts WHERE notification_id = ANY($1::text[])",
                &[&ids],
            )
            .await?;
            tx.execute(
                "DELETE FROM discord_notification_targets WHERE notification_id = ANY($1::text[])",
                &[&ids],
            )
            .await?;
            tx.execute(
                "UPDATE discord_notifications
                 SET payload = NULL, delivery_context = NULL, purged_at = clock_timestamp(),
                     last_error = NULL, updated_at = clock_timestamp()
                 WHERE family = 'result' AND id = ANY($1::text[])",
                &[&ids],
            )
            .await?
        };
        tx.commit().await?;
        total += expired + purged;
        if expired < u64::from(ROW_BATCH_SIZE) && purged < u64::from(ROW_BATCH_SIZE) {
            break;
        }
    }
    Ok(total)
}

/// The CLI receives state and part evidence without the payload, endpoint or claim token.
pub(crate) async fn inspect(db: &mut Client, id: &str) -> Result<Option<Value>, StoreError> {
    let tx = transaction(db).await?;
    let Some(row) = tx
        .query_opt(include_str!("inspect.sql"), &[&id, &*SUPPORTED_SCHEMAS])
        .await?
    else {
        return Ok(None);
    };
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
    let row = tx
        .query_opt(
            "SELECT id FROM discord_notifications
             WHERE id = $1 AND family = 'result' AND status = 'FAILED' AND purged_at IS NULL
               AND schema_version = ($2::jsonb ->> kind)::integer
             FOR UPDATE",
            &[&id, &*SUPPORTED_SCHEMAS],
        )
        .await?;
    if row.is_none() {
        return Ok(false);
    }
    if let Some(reason) = cancellation(&tx, id).await? {
        cancel(&tx, id, &reason).await?;
        tx.commit().await?;
        return Ok(false);
    }
    tx.execute(
        "UPDATE discord_notifications
         SET status = 'PENDING', attempt_count = 0, retry_cycle = retry_cycle + 1,
             terminal_at = NULL, last_error = NULL,
             next_attempt_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE id = $1 AND family = 'result'",
        &[&id],
    )
    .await?;
    tx.commit().await?;
    Ok(true)
}
