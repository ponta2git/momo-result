//! Reclaim only attempts that never passed the durable send boundary.
//! Unknown charges are terminal for automation; an administrator reconciles them.

use tokio_postgres::Transaction;
use uuid::Uuid;

use super::{Lease, Next, Result, authorized, balance};

pub(super) async fn sweep(tx: &Transaction<'_>) -> Result<()> {
    // A different worker version may find the lost response. Release the unsent
    // reservations before settlement can clear the unknown charge.
    if let Some(expired) = tx.query_typed_opt(include_str!("recover.sql"), &[]).await? {
        halt(tx, expired.try_get(0)?, "unresolved_charge", None).await?;
    }
    retire(tx).await
}

/// Recheck under the writer gate, including after pricing. A settlement can race
/// with a worker restart; the ledger preserves its first completion timestamp.
pub(super) async fn retire(tx: &Transaction<'_>) -> Result<()> {
    tx.batch_execute(include_str!("retire.sql")).await?;
    Ok(())
}

pub(super) async fn advance(tx: &Transaction<'_>, batch: Uuid) -> Result<Next> {
    // An older worker could leave an open batch after recovery. Reconciliation
    // changes the accounting only, never the decision to stop sending.
    let state = tx.query_one(
        "SELECT count(*) FILTER (WHERE status IN ('unknown','settled')) > 0,
           count(*) FILTER (WHERE status IN ('sending','leased')) > 0,
           count(*) FILTER (WHERE status='queued') > 0,
           coalesce(sum(max_micros) FILTER (WHERE status='queued' AND
             month < date_trunc('month',transaction_timestamp() AT TIME ZONE 'Asia/Tokyo')::date),0)::bigint
         FROM series_insight_attempts WHERE batch_id=$1", &[&batch]
    ).await?;
    if state.try_get(0)? {
        halt(tx, batch, "unresolved_charge", None).await?;
        return Ok(Next::Progress);
    }
    if !authorized(tx, batch).await? {
        halt(tx, batch, "dispatch_revoked", None).await?;
        return Ok(Next::Idle);
    }
    if state.try_get(1)? {
        return Ok(Next::Idle);
    }
    if !state.try_get::<_, bool>(2)? {
        close(tx, batch, None).await?;
        return Ok(Next::Progress);
    }
    let rollover: i64 = state.try_get(3)?;
    if rollover > 0 {
        let available = balance(tx).await?;
        if available < rollover {
            halt(tx, batch, "rollover_insufficient", Some(available)).await?;
            return Ok(Next::Progress);
        }
        // The ledger moves the reservation between months as one transaction.
        tx.execute(
            "UPDATE series_insight_attempts
             SET month=date_trunc('month',transaction_timestamp() AT TIME ZONE 'Asia/Tokyo')::date
             WHERE batch_id=$1 AND status='queued'",
            &[&batch],
        )
        .await?;
    }
    let item = tx
        .query_one(
            "UPDATE series_insight_attempts a SET status='leased', lease_id=gen_random_uuid(),
           lease_until=least(clock_timestamp()+interval '120 seconds',
             (date_trunc('month',transaction_timestamp() AT TIME ZONE 'Asia/Tokyo')
              + interval '1 month') AT TIME ZONE 'Asia/Tokyo')
         WHERE a.id=(SELECT id FROM series_insight_attempts WHERE batch_id=$1 AND status='queued'
           ORDER BY scope_key,member_id LIMIT 1)
         RETURNING id,lease_id,artifact_id,scope_key,member_id,binding,max_micros,
           ARRAY(SELECT q.member_id FROM series_insight_attempts q
                 WHERE q.batch_id=a.batch_id AND q.scope_key=a.scope_key AND q.status='queued'
                   AND q.id<>a.id LIMIT 3)",
            &[&batch],
        )
        .await?;
    Ok(Next::Deliver(Lease {
        batch,
        attempt: item.try_get(0)?,
        token: item.try_get(1)?,
        artifact: item.try_get(2)?,
        scope: item.try_get(3)?,
        member: item.try_get(4)?,
        binding: item.try_get(5)?,
        maximum: item.try_get(6)?,
        siblings: item.try_get(7)?,
    }))
}

pub(super) async fn halt(
    tx: &Transaction<'_>,
    batch: Uuid,
    code: &str,
    short: Option<i64>,
) -> Result<()> {
    tx.execute(
        "WITH stopped AS (
           UPDATE series_insight_attempts SET status='cancelled',charged_micros=0,
             lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp()
           WHERE batch_id=$1 AND status IN ('queued','leased')
           RETURNING id,game_title_id)
         INSERT INTO series_insight_events(id,game_title_id,attempt_id,code)
         SELECT gen_random_uuid(),game_title_id,id,$2 FROM stopped",
        &[&batch, &code],
    )
    .await?;
    close(tx, batch, short).await
}

pub(super) async fn close(tx: &Transaction<'_>, batch: Uuid, short: Option<i64>) -> Result<()> {
    tx.execute(
        "WITH counts AS (
           SELECT bool_and(status='succeeded') AS success, bool_or(status='succeeded') AS partial,
                  bool_and(status='cancelled') AS cancelled,
                  bool_or(status IN ('queued','leased','sending')) AS outstanding
           FROM series_insight_attempts WHERE batch_id=$1)
         UPDATE series_insight_batches b
         SET status=CASE WHEN $2::bigint IS NOT NULL THEN 'insufficient'
               WHEN c.success THEN 'succeeded' WHEN c.partial THEN 'partial'
               WHEN c.cancelled THEN 'cancelled' ELSE 'failed' END,
             available_micros=$2, finished_at=clock_timestamp()
         FROM counts c WHERE b.id=$1 AND b.status='running' AND NOT c.outstanding",
        &[&batch, &short],
    )
    .await?;
    Ok(())
}
