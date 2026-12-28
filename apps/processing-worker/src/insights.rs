//! Materialize from a read-only snapshot outside the analysis child and scheduler lease.
//! Never hold a transaction or database connection during an outbound call.

mod material;
mod provider;
mod store;
#[cfg(test)]
mod tests;

use futures_util::FutureExt;
use momo_analysis_core::insight::Prepared;
use std::{panic::AssertUnwindSafe, sync::Arc, time::Duration};
use thiserror::Error;
use tokio::{
    sync::{Notify, watch},
    task::JoinSet,
    time,
};

use crate::postgres;
use material::MaterialError;
use provider::{Outcome, Provider};
use store::{Lease, Next, Publication, Receipt, Target};

type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Error)]
enum Error {
    #[error("insight storage unavailable")]
    Storage(#[from] postgres::PostgresError),
    #[error("insight transaction interrupted")]
    Database(#[from] tokio_postgres::Error),
    #[error("insight materialization interrupted")]
    Material(#[from] MaterialError),
    #[error("insight limit exceeded")]
    Bound,
    #[error("waiting for the active analysis release")]
    Standby,
    #[error("insight scan interrupted")]
    Interrupted,
    #[error("insight operation timed out")]
    Deadline,
}

/// One supervised task per enabled worker. The shared durable lease, not this task,
/// serializes dispatches across processes. Dropping the set aborts an overdue drain.
pub(crate) struct Driver {
    task: JoinSet<()>,
    wake: Arc<Notify>,
}

impl Driver {
    pub(crate) fn start(database: &str, stop: watch::Receiver<bool>) -> Option<Self> {
        if std::env::var("SERIES_INSIGHTS_MODE").as_deref() != Ok("enabled") {
            return None;
        }
        let configured = std::env::var("SERIES_INSIGHTS_TARIFF")
            .ok()
            .zip(std::env::var("SERIES_INSIGHTS_OPENAI_API_KEY").ok())
            .and_then(|(tariff, key)| Provider::new(&key, &tariff));
        let Some(provider) = configured else {
            tracing::warn!(event = "insight_configuration_unavailable");
            return None;
        };
        let mut task = JoinSet::new();
        let wake = Arc::new(Notify::new());
        task.spawn(run(database.to_owned(), provider, stop, Arc::clone(&wake)));
        Some(Self { task, wake })
    }

    pub(crate) fn rescan(&self) {
        self.wake.notify_one();
    }

    pub(crate) async fn completed(&mut self) {
        if self.task.is_empty() {
            return std::future::pending().await;
        }
        if let Some(Err(error)) = self.task.join_next().await
            && !error.is_cancelled()
        {
            tracing::error!(event = "insight_driver_interrupted");
        }
    }

    pub(crate) async fn drain(&mut self, graceful: time::Instant, deadline: time::Instant) {
        if !self.task.is_empty()
            && time::timeout_at(graceful.min(deadline), self.completed())
                .await
                .is_err()
        {
            self.task.abort_all();
            if time::timeout_at(deadline, self.completed()).await.is_err() {
                tracing::warn!(event = "insight_drain_expired");
            }
        }
    }
}

async fn run(
    database: String,
    provider: Provider,
    mut stop: watch::Receiver<bool>,
    wake: Arc<Notify>,
) {
    let mut pending = material::Pending::default();
    while !stopping(&stop) {
        let operation = step(&database, &provider, &stop, &mut pending);
        let delay = match supervise(operation).await {
            Ok(true) => continue,
            Ok(false) | Err(Error::Standby) => Duration::from_secs(30),
            Err(error) => {
                tracing::warn!(event="insight_scan_deferred", %error);
                Duration::from_secs(5)
            }
        };
        pending = material::Pending::default();
        tokio::select! {
            _ = stop.changed()=>{},
            () = wake.notified()=>{},
            () = time::sleep(delay)=>{},
        }
    }
}

// An unwind must not leave the only scanner dormant. Drop the whole
// operation and its client, discard pending inputs in the error path above,
// and recover exclusively from durable attempts on the next scan.
fn supervise(operation: impl Future<Output = Result<bool>>) -> impl Future<Output = Result<bool>> {
    AssertUnwindSafe(operation)
        .catch_unwind()
        .map(|outcome| outcome.unwrap_or(Err(Error::Interrupted)))
}

fn stopping(stop: &watch::Receiver<bool>) -> bool {
    *stop.borrow() || stop.has_changed().is_err()
}

// A slow scan or materialization must not use up the time for settling a
// later paid response. Bound each stage separately, against its own lease.
async fn within<T>(seconds: u64, op: impl Future<Output = Result<T>>) -> Result<T> {
    time::timeout(Duration::from_secs(seconds), op)
        .await
        .map_err(|_timeout| Error::Deadline)?
}

async fn step(
    database: &str,
    provider: &Provider,
    stop: &watch::Receiver<bool>,
    pending: &mut material::Pending,
) -> Result<bool> {
    let (mut client, next) = within(60, async {
        let mut client = postgres::connect(database).await?;
        let next = store::scan(&mut client, provider.ceiling()).await?;
        Ok((client, next))
    })
    .await?;
    match next {
        Next::Idle => return Ok(false),
        Next::Progress => (),
        Next::Plan(plan) => {
            *pending = material::Pending::default();
            within(120, price(&mut client, plan, provider, stop)).await?;
        }
        Next::Deliver(lease) => deliver(database, provider, stop, client, &lease, pending).await?,
    }
    Ok(true)
}

async fn deliver(
    database: &str,
    provider: &Provider,
    stop: &watch::Receiver<bool>,
    client: postgres::ConnectedClient,
    lease: &Lease,
    pending: &mut material::Pending,
) -> Result<()> {
    let Some((input, counted)) = within(
        120,
        preflight(database, provider, stop, client, lease, pending),
    )
    .await?
    else {
        return Ok(());
    };
    if stopping(stop) {
        return Ok(());
    }
    let allowed = authorize(database, lease, &input.labels, async {
        let mut writer = postgres::connect(database).await?;
        if stopping(stop) {
            return Ok(false);
        }
        store::begin(&mut writer, lease, &input.labels).await
    })
    .await?;
    if !allowed {
        return Ok(());
    }
    // Sending has already been durably recorded. No return path from
    // here, including an uncertain commit, resends this call.
    let outcome = provider.send(counted).await;
    let receipt = validate(&input.prepared, lease, outcome);
    settle(database, lease, &input.labels, &receipt).await
}

async fn price(
    client: &mut tokio_postgres::Client,
    plan: Publication,
    provider: &Provider,
    stop: &watch::Receiver<bool>,
) -> Result<()> {
    // A slow publication must not stay first in the ready queue forever.
    // Only a revalidated sponsor may be failed. Shutdown leaves work intact.
    let projected = time::timeout(
        Duration::from_secs(90),
        material::prepare(client, plan.artifact, None, |input| {
            Provider::can_price(&input.prepared).then(|| input.prepared.binding().to_owned())
        }),
    )
    .await
    .unwrap_or(Err(MaterialError::Deadline));
    if stopping(stop) {
        return Ok(());
    }
    let rows = match projected {
        Ok(rows) => rows,
        Err(MaterialError::Deadline) => {
            return store::reject(client, plan, "estimate_timeout").await;
        }
        Err(error) if error.is_transient() => return Err(error.into()),
        Err(_invalid) => return store::reject(client, plan, "invalid_publication").await,
    };
    let mut targets = Vec::with_capacity(rows.len());
    for (scope, member, price) in rows {
        let Some(binding) = price else {
            return store::reject(client, plan, "estimate_unavailable").await;
        };
        targets.push(Target {
            scope,
            member,
            binding,
            maximum: provider.ceiling(),
        });
    }
    store::admit(client, plan, targets).await
}

async fn preflight<'p>(
    database: &str,
    provider: &'p Provider,
    stop: &watch::Receiver<bool>,
    mut client: postgres::ConnectedClient,
    lease: &Lease,
    pending: &mut material::Pending,
) -> Result<Option<(material::Input, provider::Counted<'p>)>> {
    let item = time::timeout(
        Duration::from_secs(60),
        pending.take(
            &mut client,
            lease.batch,
            lease.artifact,
            &lease.scope,
            lease.member,
            &lease.siblings,
        ),
    )
    .await
    .unwrap_or(Err(MaterialError::Deadline));
    if stopping(stop) {
        return Ok(None);
    }
    let input = match item {
        Ok(item)
            if item.prepared.binding() == lease.binding && provider.ceiling() == lease.maximum =>
        {
            item
        }
        Err(MaterialError::Deadline) => {
            store::cancel(&mut client, lease, "material_timeout").await?;
            return Ok(None);
        }
        Err(error) if error.is_transient() => return Err(error.into()),
        Ok(_) | Err(_) => {
            store::cancel(&mut client, lease, "material_changed").await?;
            return Ok(None);
        }
    };
    if !store::before_count(&mut client, lease, &input.labels).await? {
        return Ok(None);
    }
    drop(client);
    match provider.count(&input.prepared).await {
        Ok(counted) => Ok(Some((input, counted))),
        Err(code) => {
            store::cancel(&mut *postgres::connect(database).await?, lease, code).await?;
            Ok(None)
        }
    }
}

/// Only this process owns this pre-send token. If its authorization reply
/// was lost or late, we know the HTTP call was never made. A fresh transaction
/// can release an already committed "sending" row for exactly that token.
/// An expired, reclaimed or uncommitted lease is left to regular recovery.
async fn authorize(
    database: &str,
    lease: &Lease,
    labels: &material::Labels,
    start: impl Future<Output = Result<bool>>,
) -> Result<bool> {
    let result = confirmed_in_time(start).await;
    if result.is_err() {
        let unsent = Receipt::Rejected {
            charge: 0,
            code: "send_not_started",
            field: None,
        };
        settle(database, lease, labels, &unsent).await?;
    }
    result
}

async fn settle(
    database: &str,
    lease: &Lease,
    labels: &material::Labels,
    receipt: &Receipt,
) -> Result<()> {
    within(30, async {
        // A failed connection setup did not start a settlement transaction.
        // Allow one fresh handshake within the same budget, never a commit replay.
        let mut client = match postgres::connect(database).await {
            Err(
                postgres::PostgresError::ConnectionTimeout | postgres::PostgresError::Postgres(_),
            ) => postgres::connect(database).await?,
            other => other?,
        };
        store::finish(&mut client, lease, labels, receipt).await
    })
    .await
}

/// Reserve time for the HTTP operation and settlement within the 180s sending lease.
/// A timeout can poll a newly ready future first. Check the clock on success too.
async fn confirmed_in_time(ack: impl Future<Output = Result<bool>>) -> Result<bool> {
    let deadline = time::Instant::now() + Duration::from_secs(15);
    let allowed = time::timeout_at(deadline, ack)
        .await
        .map_err(|_timeout| Error::Deadline)??;
    if allowed && time::Instant::now() >= deadline {
        return Err(Error::Deadline);
    }
    Ok(allowed)
}

fn validate(item: &Prepared, lease: &Lease, outcome: Outcome) -> Receipt {
    let Some(charge) = outcome.charge else {
        return Receipt::Unknown(outcome.code);
    };
    if !(0..=lease.maximum).contains(&charge) {
        return Receipt::Unknown("charge_out_of_range");
    }
    let Some(answer) = outcome.answer else {
        return Receipt::Rejected {
            charge,
            code: outcome.code,
            field: None,
        };
    };
    match item.validate(&lease.binding, &answer) {
        Ok(reading) => match serde_json::to_value(reading) {
            Ok(reading) => Receipt::Accepted { charge, reading },
            Err(_invalid) => Receipt::Rejected {
                charge,
                code: "reading_invalid",
                field: None,
            },
        },
        Err(rejection) => Receipt::Rejected {
            charge,
            code: rejection.code,
            field: Some(rejection.field),
        },
    }
}
