//! Short, result-family PostgreSQL commands. Source writes take the same gate after all
//! business writes; commands here never lock a source row or retain a transaction across HTTP.

use momo_notifications::NotificationKind;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use std::time::Duration;
use tokio::time::Instant;
use tokio_postgres::{Client, IsolationLevel, Transaction};
use uuid::Uuid;

mod claims;
mod delivery;
mod history;
mod receipt;

pub(crate) use claims::{claim, next_due, renew};
pub(crate) use delivery::{
    Failure, begin, complete, defer_unstarted, fail, fail_started, plan, yield_claim,
};
pub(crate) use history::{inspect, maintenance, retry};
pub(crate) use receipt::{Receipt, receive};

const COMPATIBILITY_BYTES: i32 = 8 * 1024 * 1024;
const CLAIM_DURATION: Duration = Duration::from_secs(60);
/// Total JSONB bytes normally claimed concurrently, including large retained payloads.
pub(super) const CLAIM_BUDGET: usize = 512 * 1024;
/// Maximum rows processed in one claim or retention batch under the result gate.
const ROW_BATCH_SIZE: u16 = 256;
// Bind the same kind-to-version registry to every SQL operation that selects supported rows.
static SUPPORTED_SCHEMAS: LazyLock<serde_json::Value> = LazyLock::new(|| {
    NotificationKind::ALL
        .into_iter()
        .map(|kind| {
            (
                kind.as_str().to_owned(),
                serde_json::Value::from(kind.schema_version()),
            )
        })
        .collect()
});

/// Never expose driver errors: SQL details can contain notification bodies and credentials.
#[derive(Debug, thiserror::Error)]
pub(crate) enum StoreError {
    #[error("result notification database command failed")]
    Database,
    #[error("result notification stored data is invalid")]
    InvalidState,
    #[error("result notification command deadline elapsed")]
    Deadline,
}

impl From<tokio_postgres::Error> for StoreError {
    fn from(_error: tokio_postgres::Error) -> Self {
        Self::Database
    }
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DeliveryContext {
    pub(crate) web_origin: String,
    pub(crate) channel_id: String,
}

pub(crate) struct Claim {
    pub(crate) id: String,
    pub(crate) kind: NotificationKind,
    pub(crate) payload: String,
    pub(crate) payload_bytes: usize,
    pub(crate) part_count: i32,
    pub(crate) renderer_version: Option<i32>,
    pub(crate) context: Option<DeliveryContext>,
    pub(crate) delivered: Vec<i32>,
    pub(crate) attempt_count: i32,
    pub(crate) lease_until: Instant,
    token: Uuid,
}

/// The other queue gets the next scheduling preference after this kind starts.
pub(super) const fn alternate(kind: NotificationKind) -> NotificationKind {
    match kind {
        NotificationKind::OcrCompleted => NotificationKind::AnalysisCompleted,
        NotificationKind::AnalysisCompleted => NotificationKind::OcrCompleted,
    }
}

/// Linear evidence of a committed send-start. It carries neither a connection nor a payload.
pub(crate) struct StartedPart {
    id: String,
    token: Uuid,
    part: i32,
    lease_until: Instant,
}

async fn start_transaction(client: &mut Client) -> Result<Transaction<'_>, StoreError> {
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::ReadCommitted)
        .start()
        .await?;
    tx.batch_execute(
        "SET LOCAL lock_timeout = '5s';
         SET LOCAL statement_timeout = '10s';
         SET LOCAL transaction_timeout = '20s'",
    )
    .await?;
    Ok(tx)
}

pub(super) async fn lock_results(tx: &Transaction<'_>) -> Result<(), tokio_postgres::Error> {
    tx.query_typed_one("SELECT pg_advisory_xact_lock(19790514, 1)", &[])
        .await?;
    Ok(())
}

async fn transaction(client: &mut Client) -> Result<Transaction<'_>, StoreError> {
    let tx = start_transaction(client).await?;
    lock_results(&tx).await?;
    Ok(tx)
}

async fn before<T>(
    deadline: Instant,
    operation: impl Future<Output = Result<T, StoreError>>,
) -> Result<T, StoreError> {
    if Instant::now() >= deadline {
        return Err(StoreError::Deadline);
    }
    tokio::time::timeout_at(deadline, operation)
        .await
        .map_err(|_elapsed| StoreError::Deadline)?
}

async fn cancellation(tx: &Transaction<'_>, id: &str) -> Result<Option<String>, StoreError> {
    Ok(tx
        .query_one(include_str!("store/cancellation.sql"), &[&id])
        .await?
        .try_get(0)?)
}

async fn cancel(tx: &Transaction<'_>, id: &str, reason: &str) -> Result<(), StoreError> {
    tx.execute(
        "UPDATE discord_notification_parts
         SET status = 'CANCELLED', claim_token = NULL
         WHERE notification_id = $1 AND status = 'PENDING'",
        &[&id],
    )
    .await?;
    tx.execute(
        "WITH sending AS (
             SELECT EXISTS (
                 SELECT FROM discord_notification_parts
                 WHERE notification_id = $1 AND status = 'IN_FLIGHT'
             ) AS active
         )
         UPDATE discord_notifications
         SET status = 'CANCELLED', cancel_reason = $2,
             terminal_at = clock_timestamp(), updated_at = clock_timestamp(),
             claim_token = CASE WHEN sending.active THEN claim_token END,
             claim_expires_at = CASE WHEN sending.active THEN claim_expires_at END
         FROM sending
         WHERE family = 'result' AND id = $1 AND status IN ('PENDING', 'IN_FLIGHT', 'FAILED')",
        &[&id, &reason],
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests;
