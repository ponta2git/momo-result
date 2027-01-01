//! Short writer transactions only. The D1 triggers own both movements of a monthly
//! reservation and the final charge. No network request holds this gate or a database client.

mod admission;
mod dispatch;
mod recovery;

use tokio_postgres::{Client, Transaction};
use uuid::Uuid;

use crate::series_analysis::control::release_allows_admission;

use super::{Error, Result};
pub(super) use admission::{Target, admit, reject};
pub(super) use dispatch::{Receipt, before_count, begin, cancel, finish};

use momo_analysis_core::insight::VERSION as CONFIG;

#[derive(Clone, Copy)]
pub(super) struct Publication {
    pub(super) anchor: Uuid,
    pub(super) title: Uuid,
    pub(super) artifact: Uuid,
    pub(super) rebuild: bool,
}

pub(super) struct Lease {
    pub(super) batch: Uuid,
    pub(super) attempt: Uuid,
    pub(super) token: Uuid,
    pub(super) artifact: Uuid,
    pub(super) scope: String,
    pub(super) member: Uuid,
    /// A prefetch hint, never permission to send or charge another member.
    pub(super) siblings: Vec<Uuid>,
    pub(super) binding: String,
    pub(super) maximum: i64,
}

pub(super) enum Next {
    Idle,
    Progress,
    Plan(Publication),
    Deliver(Lease),
}

pub(super) async fn installed(client: &Client) -> Result<bool> {
    Ok(client.query_one(
        "SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.series_insight_batches')
          AND tgname = 'insight_batch_admission' AND tgenabled IN ('O','A'))
         AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.series_insight_attempts')
          AND tgname = 'insight_post_cost' AND tgenabled IN ('O','A'))", &[]
    ).await?.try_get(0)?)
}

async fn writer(client: &mut Client) -> Result<Transaction<'_>> {
    let tx = gate(client).await?;
    if !release_allows_admission(&tx).await? {
        return Err(Error::Standby);
    }
    Ok(tx)
}

async fn gate(client: &mut Client) -> Result<Transaction<'_>> {
    let tx = client.transaction().await?;
    tx.batch_execute("SET LOCAL lock_timeout = '500ms'; SET LOCAL statement_timeout = '10s'")
        .await?;
    // Unlike a session lock this cannot survive an aborted transaction or pool reuse.
    tx.query_one("SELECT pg_advisory_xact_lock(19790514, 2)", &[])
        .await?;
    Ok(tx)
}

pub(super) async fn scan(client: &mut Client, ceiling: i64) -> Result<Next> {
    if !installed(client).await? {
        return Ok(Next::Idle);
    }
    let tx = gate(client).await?;
    if !release_allows_admission(&tx).await? {
        return Ok(Next::Idle);
    }
    recovery::sweep(&tx).await?;
    // The active slot belongs to the title, across configuration changes. A replacement
    // may retire live work only after the title switches to this worker's version.
    // An unresolved dispatch is terminal on every version, even after settlement.
    let action = if let Some(batch) = tx
        .query_opt(
            "SELECT b.id FROM series_insight_batches b
             WHERE b.status='running' AND (b.config_key=$1 OR EXISTS (
                 SELECT 1 FROM series_insight_controls c
                 WHERE c.game_title_id=b.game_title_id AND c.config_key=$1 FOR SHARE)
               OR EXISTS (SELECT 1 FROM series_insight_attempts a
                 WHERE a.batch_id=b.id AND a.status IN ('unknown','settled')))
             ORDER BY b.created_at, b.id LIMIT 1 FOR UPDATE OF b",
            &[&CONFIG],
        )
        .await?
    {
        recovery::advance(&tx, batch.try_get(0)?).await?
    } else {
        admission::candidate(&tx, ceiling).await?
    };
    tx.commit().await?;
    Ok(action)
}

/// Hold the publication, controls and at least one still-authorized sponsor through commit.
/// Closing intake alone does not revoke a previously accepted reservation.
async fn authorized(tx: &Transaction<'_>, batch: Uuid) -> Result<bool> {
    let row = tx
        .query_opt(
            "SELECT b.artifact_id FROM series_insight_batches b
          JOIN series_analysis_title_states s USING (game_title_id)
          JOIN series_insight_controls c USING (game_title_id)
          JOIN game_titles g ON g.id = b.game_title_id
          JOIN series_insight_requests r ON r.batch_id = b.id
          JOIN momo_login_accounts a ON a.id = r.requested_by
         WHERE b.id = $1 AND b.status = 'running' AND s.current_artifact_id = b.artifact_id
           AND g.layout_family = 'momotetsu_2' AND c.enabled AND c.config_key = b.config_key
           AND b.config_key = $2 AND r.status = 'attached' AND a.login_enabled
           AND (r.operation = 'ocr' OR a.role IN ('admin','operator'))
         LIMIT 1 FOR SHARE OF s,c,g,a,b",
            &[&batch, &CONFIG],
        )
        .await?;
    let Some(active) = row else { return Ok(false) };
    Ok(super::material::dispatchable(tx, active.try_get(0)?).await?)
}

async fn event(tx: &Transaction<'_>, attempt: Uuid, code: &str) -> Result<()> {
    tx.execute(
        "INSERT INTO series_insight_events (id,game_title_id,attempt_id,code)
         SELECT gen_random_uuid(),game_title_id,id,$2 FROM series_insight_attempts WHERE id=$1",
        &[&attempt, &code],
    )
    .await?;
    Ok(())
}

/// Compare the entire unsent set with the same locked month. Its reservation is posted by
/// attempt inserts (or by the atomic rollover), never by writing the counters directly.
async fn balance(tx: &Transaction<'_>) -> Result<i64> {
    tx.execute(
        "INSERT INTO series_insight_budgets(month)
         VALUES(date_trunc('month',transaction_timestamp() AT TIME ZONE 'Asia/Tokyo')::date)
         ON CONFLICT DO NOTHING",
        &[],
    )
    .await?;
    Ok(tx
        .query_one(
            "SELECT limit_micros - spent_micros - reserved_micros FROM series_insight_budgets
         WHERE month = date_trunc('month',transaction_timestamp() AT TIME ZONE 'Asia/Tokyo')::date
         FOR UPDATE",
            &[],
        )
        .await?
        .try_get(0)?)
}
