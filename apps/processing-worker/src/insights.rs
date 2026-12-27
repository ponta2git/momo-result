//! Independent insight delivery. Materialization and transmission never run inside an
//! analysis child, while holding a transaction, or under a scheduler execution lease.

mod material;
mod provider;
mod store;
#[cfg(test)]
mod tests;

use momo_analysis_core::insight::Prepared;
use std::{sync::Arc, time::Duration};
use thiserror::Error;
use tokio::{
    sync::{Notify, watch},
    task::JoinSet,
    time,
};

use crate::postgres;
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
    Material(#[from] material::MaterialError),
    #[error("insight limit exceeded")]
    Bound,
    #[error("waiting for the active analysis release")]
    Standby,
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
    while !stopping(&stop) {
        let delay = match time::timeout(Duration::from_secs(240), step(&database, &provider, &stop))
            .await
        {
            Ok(Ok(true)) => continue,
            Ok(Ok(false) | Err(Error::Standby)) => Duration::from_secs(30),
            Ok(Err(error)) => {
                tracing::warn!(event="insight_scan_deferred", %error);
                Duration::from_secs(5)
            }
            Err(_) => {
                tracing::warn!(event = "insight_step_expired");
                Duration::from_secs(5)
            }
        };
        tokio::select! {
            _ = stop.changed()=>{},
            () = wake.notified()=>{},
            () = time::sleep(delay)=>{},
        }
    }
}

fn stopping(stop: &watch::Receiver<bool>) -> bool {
    *stop.borrow() || stop.has_changed().is_err()
}

async fn step(database: &str, provider: &Provider, stop: &watch::Receiver<bool>) -> Result<bool> {
    let mut client = postgres::connect(database).await?;
    match store::scan(&mut client).await? {
        Next::Idle => return Ok(false),
        Next::Progress => (),
        Next::Plan(plan) => price(&mut client, plan, provider, stop).await?,
        Next::Deliver(lease) => deliver(database, provider, stop, client, &lease).await?,
    }
    Ok(true)
}

async fn price(
    client: &mut tokio_postgres::Client,
    plan: Publication,
    provider: &Provider,
    stop: &watch::Receiver<bool>,
) -> Result<()> {
    let projected = time::timeout(
        Duration::from_secs(90),
        material::prepare(client, plan.artifact, None, |input| {
            let item = input.prepared;
            provider
                .max_micros(&item)
                .map(|maximum| (item.binding().to_owned(), maximum))
        }),
    )
    .await
    .map_err(|_timeout| Error::Deadline)?;
    let rows = match projected {
        Ok(rows) => rows,
        Err(error) if error.is_transient() => return Err(error.into()),
        Err(_invalid) => return store::reject(client, plan, "invalid_publication").await,
    };
    if stopping(stop) {
        return Ok(());
    }
    let mut targets = Vec::with_capacity(rows.len());
    for (scope, member, price) in rows {
        let Some((binding, maximum)) = price else {
            return store::reject(client, plan, "estimate_unavailable").await;
        };
        targets.push(Target {
            scope,
            member,
            binding,
            maximum,
        });
    }
    store::admit(client, plan, targets).await
}

async fn deliver(
    database: &str,
    provider: &Provider,
    stop: &watch::Receiver<bool>,
    mut client: postgres::ConnectedClient,
    lease: &Lease,
) -> Result<()> {
    let prepared = time::timeout(
        Duration::from_secs(60),
        material::prepare(
            &mut client,
            lease.artifact,
            Some((&lease.scope, lease.member)),
            std::convert::identity,
        ),
    )
    .await
    .map_err(|_timeout| Error::Deadline)?;
    let item = match prepared {
        Ok(mut rows) => rows.pop().map(|(_, _, item)| item),
        Err(error) if error.is_transient() => return Err(error.into()),
        Err(_invalid) => None,
    };
    let Some(material::Input {
        prepared: item,
        labels,
    }) = item.filter(|source| {
        source.prepared.binding() == lease.binding
            && provider.max_micros(&source.prepared) == Some(lease.maximum)
    })
    else {
        return store::cancel(&mut client, lease, "material_changed").await;
    };
    if stopping(stop) || !store::before_count(&mut client, lease, &labels).await? {
        return Ok(());
    }
    drop(client);
    let counted = match provider.count(&item).await {
        Ok(counted) => counted,
        Err(code) => {
            return store::cancel(&mut *postgres::connect(database).await?, lease, code).await;
        }
    };
    if stopping(stop) {
        return Ok(());
    }
    let mut writer = postgres::connect(database).await?;
    if stopping(stop) {
        return Ok(());
    }
    let allowed = confirmed_in_time(store::begin(&mut writer, lease, &labels)).await?;
    drop(writer);
    if !allowed {
        return Ok(());
    }
    // A lost response, validation crash or failed COMMIT leaves a sending record. Recovery
    // never moves that record back to queued.
    let outcome = provider.send(counted).await;
    let receipt = validate(&item, lease, outcome);
    let mut settlement = postgres::connect(database).await?;
    store::finish(&mut settlement, lease, &labels, &receipt).await
}

/// Reserve time for the HTTP operation and settlement within the 180s sending lease.
/// A timeout can poll a newly ready future first. Check the clock on success too.
async fn confirmed_in_time(ack: impl Future<Output = Result<bool>>) -> Result<bool> {
    let deadline = time::Instant::now() + Duration::from_secs(15);
    let allowed = time::timeout_at(deadline, ack)
        .await
        .map_err(|_timeout| Error::Deadline)??;
    Ok(allowed && time::Instant::now() < deadline)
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
