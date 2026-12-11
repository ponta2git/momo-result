//! Compare published artifacts, then freeze display metadata at the final success boundary.

use std::time::Duration;

use tokio::time::{Instant, timeout};
use tokio_postgres::Transaction;

use super::{
    NotificationKind, NotificationReservation, NotificationSink, PreparedNotification, SkipReason,
    log_skip,
};
use momo_notifications::payload_limits::analysis::{
    MAXIMUM_LISTED_MATCHES, MAXIMUM_LISTED_SEASONS,
};
pub(crate) use types::BaselinePointer;
use types::{Artifact, Baseline};

mod artifacts;
mod comparison;
mod intent;
mod snapshot;
mod types;

const KIND: &str = NotificationKind::AnalysisCompleted.as_str();
// Bound the intermediate database snapshot independently of the final wire envelope.
const MAXIMUM_SNAPSHOT_BYTES: i32 = 256 * 1024;
const COMPARISON_TIMEOUT: Duration = Duration::from_secs(10);
// Limit stored identifiers by UTF-8 length. The database fetches at most one extra scalar
// so the validator can distinguish an oversized identifier from an exactly fitting one.
const MAXIMUM_ID_BYTES: u16 = 200;

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= usize::from(MAXIMUM_ID_BYTES)
}

/// Immutable job identity needed to freeze a notification; no lease, fence or runtime settings.
#[derive(Clone, Copy)]
pub(crate) struct AnalysisSource<'a> {
    pub(crate) job_id: &'a str,
    pub(crate) attempt_id: &'a str,
    pub(crate) game_title_id: &'a str,
    pub(crate) input_revision: i64,
    pub(crate) algorithm_version: &'a str,
    pub(crate) artifact_schema_version: i32,
}

/// Owns reserved capacity and the immutable input comparison until finalization. Preparation
/// checks the independent baseline; only the caller's confirmed publication COMMIT may dispatch.
/// One Box keeps both retained snapshots out of the enclosing async frames.
pub(crate) struct Comparison {
    reservation: NotificationReservation,
    previous: Baseline,
    current: Artifact,
    changes: comparison::Changes,
}

pub(crate) async fn load(
    sink: &NotificationSink,
    database_url: &str,
    source: AnalysisSource<'_>,
    candidate_id: &str,
    deadline: Instant,
) -> Option<(crate::postgres::ConnectedClient, Option<Box<Comparison>>)> {
    let started = Instant::now();
    let attempt = async {
        let reservation =
            sink.reserve(NotificationKind::AnalysisCompleted.maximum_jsonb_bytes())?;
        let mut client = crate::postgres::connect(database_url)
            .await
            .map_err(|error| {
                tracing::warn!(event = "result_notification_connection_failed", kind = KIND,
                source_job_id = %source.job_id, error_kind = error.kind());
                SkipReason::PreparationFailed
            })?;
        if !intent::has_assigned_match_mutation(&client, source)
            .await
            .map_err(|error| {
                tracing::warn!(
                    event = "result_notification_database_failed",
                    phase = "intent",
                    sqlstate = error.code().map(tokio_postgres::error::SqlState::code)
                );
                SkipReason::PreparationFailed
            })?
        {
            log_skip(KIND, source.job_id, SkipReason::NoMatchMutation);
            return Ok((client, None));
        }
        let Some(artifacts::ComparedArtifacts {
            previous,
            current,
            changes,
        }) = artifacts::load(&mut client, source, candidate_id).await?
        else {
            log_skip(KIND, source.job_id, SkipReason::NoInputChanges);
            return Ok((client, None));
        };
        tracing::info!(
            event = "result_notification_comparison_ready",
            kind = KIND,
            source_job_id = %source.job_id,
            elapsed_milliseconds = started.elapsed().as_millis(),
            changed_match_count = changes.matches.len(),
        );
        Ok((
            client,
            Some(Box::new(Comparison {
                reservation,
                previous,
                current,
                changes,
            })),
        ))
    };
    // Connection setup and the complete MVCC read share this allowance. Keep most of the
    // parent deadline available for fenced publication, recovery and COMMIT.
    let budget = (deadline.saturating_duration_since(started) / 3).min(COMPARISON_TIMEOUT);
    match timeout(budget, attempt).await {
        Ok(Ok((client, comparison))) => {
            // Deliberate skips either started no transaction or committed their read snapshot.
            // Failed/timed-out reads never lend their connection to a publication writer.
            Some((client, comparison))
        }
        Ok(Err(reason)) => {
            log_skip(KIND, source.job_id, reason);
            None
        }
        Err(_error) => {
            tracing::warn!(event = "result_notification_comparison_timeout", kind = KIND,
                source_job_id = %source.job_id, budget_milliseconds = budget.as_millis(),
                elapsed_milliseconds = started.elapsed().as_millis());
            log_skip(KIND, source.job_id, SkipReason::ComparisonTimeout);
            None
        }
    }
}

impl Comparison {
    pub(crate) async fn prepare(
        self: Box<Self>,
        transaction: &Transaction<'_>,
        source: AnalysisSource<'_>,
        baseline: &BaselinePointer,
        deadline: Instant,
    ) -> Result<Option<PreparedNotification>, tokio_postgres::Error> {
        if *baseline != self.previous.pointer() {
            log_skip(KIND, source.job_id, SkipReason::InvalidSnapshot);
            return Ok(None);
        }
        super::preparation::recoverable(
            transaction,
            KIND,
            source.job_id,
            deadline,
            snapshot::prepare(transaction, source, self),
        )
        .await
    }
}
