//! Schedules bounded result-only DB leases. A posting task owns one notification at a time.
use std::{collections::HashMap, sync::Arc, time::Duration};

use momo_notifications::{DiscordClient, PostOutcome, render};
use tokio::{
    sync::{Notify, watch},
    task::{Id, JoinSet},
    time::{self, Instant},
};

use super::store::{self, Claim, DeliveryContext, Failure, StoreError};
use crate::postgres;

const SLOTS: usize = 2;
const PAYLOAD_BUDGET: usize = 512 * 1024;
const IDLE_SCAN: Duration = Duration::from_mins(30);
const ERROR_BACKOFF: Duration = Duration::from_secs(5);
// A post can take 20 seconds. Reconnect, verify the schema and record its receipt before expiry.
const ACK_BUDGET: Duration = Duration::from_secs(25);
const POST_AND_ACK: Duration = momo_notifications::REQUEST_TIMEOUT.saturating_add(ACK_BUDGET);

struct Scheduler {
    tasks: JoinSet<()>,
    active: HashMap<Id, (String, usize)>,
    preferred: &'static str,
    next_cleanup: Instant,
    // Discord can limit the entire bot or channel. Both apply to the remaining result posts.
    throttle: watch::Sender<Instant>,
}

pub(super) async fn run(
    database: &str,
    discord: &Arc<DiscordClient>,
    wake: &Notify,
    mut stop: watch::Receiver<bool>,
) {
    let database: Arc<str> = Arc::from(database);
    let mut scheduler = Scheduler {
        tasks: JoinSet::new(),
        active: HashMap::new(),
        preferred: "ocr_completed",
        next_cleanup: Instant::now(),
        throttle: watch::channel(Instant::now()).0,
    };
    while !stopping(&stop) {
        let at = match scheduler.fill(&database, discord, &stop).await {
            Ok(at) => at,
            Err(error) => {
                tracing::warn!(event="result_notification_dispatch_unavailable", %error);
                Instant::now() + ERROR_BACKOFF
            }
        };
        tokio::select! {
            _ = stop.changed() => {}
            () = wake.notified() => {}
            () = time::sleep_until(at) => {}
            Some(done) = scheduler.tasks.join_next_with_id(), if !scheduler.tasks.is_empty() => {
                let id = match done {
                    Ok((id, ())) => id,
                    Err(error) => {
                        tracing::error!(event = "result_notification_task_failed");
                        error.id()
                    }
                };
                scheduler.active.remove(&id);
            }
        }
    }
    // An HTTP request after a committed begin may already have reached Discord. Give its
    // acknowledgement the shared graceful shutdown budget; hard shutdown drops the JoinSet.
    while let Some(task) = scheduler.tasks.join_next().await {
        if task.is_err() {
            tracing::error!(event = "result_notification_task_failed");
        }
    }
}

fn stopping(stop: &watch::Receiver<bool>) -> bool {
    *stop.borrow() || stop.has_changed().is_err()
}

async fn connect(database: &str) -> Result<postgres::ConnectedClient, StoreError> {
    postgres::connect(database)
        .await
        .map_err(|_error| StoreError::Database)
}

impl Scheduler {
    async fn fill(
        &mut self,
        database: &Arc<str>,
        discord: &Arc<DiscordClient>,
        stop: &watch::Receiver<bool>,
    ) -> Result<Instant, StoreError> {
        let limited_until = *self.throttle.borrow();
        let now = Instant::now();
        let paused = limited_until > now || self.active.len() >= SLOTS;
        if paused && self.next_cleanup > now {
            // A completed post can wake us sooner. Retention still runs during a long cooldown.
            return Ok(if limited_until > now {
                limited_until.min(self.next_cleanup)
            } else {
                self.next_cleanup
            });
        }
        let mut shutdown = stop.clone();
        let mut client = tokio::select! {
            biased;
            _ = shutdown.wait_for(|stopped| *stopped) => return Ok(Instant::now()),
            connection = async {
                let mut client = connect(database).await?;
                if self.next_cleanup <= Instant::now() {
                    store::maintenance(&mut client).await?;
                    self.next_cleanup = Instant::now() + IDLE_SCAN;
                }
                Ok::<_, StoreError>(client)
            } => connection?,
        };
        if limited_until > Instant::now() {
            return Ok(limited_until.min(self.next_cleanup));
        }
        let mut excluded: Vec<String> = self.active.values().map(|(id, _)| id.clone()).collect();
        let mut used: usize = self.active.values().map(|(_, size)| size).sum();
        while self.active.len() < SLOTS && used < PAYLOAD_BUDGET && !stopping(stop) {
            let Some(claim) = store::claim(
                &mut client,
                self.preferred,
                &excluded,
                PAYLOAD_BUDGET.saturating_sub(used),
                self.active.is_empty(),
            )
            .await?
            else {
                break;
            };
            self.preferred = if claim.kind == "ocr_completed" {
                "analysis_completed"
            } else {
                "ocr_completed"
            };
            let size = claim.payload_bytes;
            let id = claim.id.clone();
            let started = self.tasks.spawn(deliver(
                Arc::clone(database),
                Arc::clone(discord),
                claim,
                self.throttle.clone(),
                stop.clone(),
            ));
            self.active.insert(started.id(), (id.clone(), size));
            used = used.saturating_add(size);
            excluded.push(id);
        }
        if self.active.len() >= SLOTS || used >= PAYLOAD_BUDGET {
            return Ok(self.next_cleanup);
        }
        let next = tokio::select! {
            biased;
            _ = shutdown.wait_for(|stopped| *stopped) => return Ok(Instant::now()),
            next = store::next_due(&client, &excluded, PAYLOAD_BUDGET - used, self.active.is_empty()) => next?,
        };
        let until = match next {
            // A due row may still be locked by another transaction. Avoid polling it in a loop.
            Some(delay) if delay.is_zero() => Instant::now() + ERROR_BACKOFF,
            Some(delay) => Instant::now() + delay.min(IDLE_SCAN),
            None => self.next_cleanup,
        };
        Ok(until.min(self.next_cleanup))
    }
}

/// Freeze just the text spans and boundaries on a blocking thread. The async sender
/// materializes a single missing Discord message at a time.
fn stored_plan(
    raw: String,
    expected_id: &str,
    expected_kind: &str,
    origin: &str,
) -> Result<render::RenderPlan<'static>, Failure> {
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_error| Failure::InvalidPayload)?;
    drop(raw);
    if value
        .get("notificationId")
        .and_then(serde_json::Value::as_str)
        != Some(expected_id)
        || value.get("kind").and_then(serde_json::Value::as_str) != Some(expected_kind)
    {
        return Err(Failure::InvalidPayload);
    }
    render::plan(&value, origin, render::RenderMode::Stored)
        .map(render::RenderPlan::into_owned)
        .map_err(|error| match error {
            render::RenderError::UnsupportedVersion | render::RenderError::InvalidOrigin => {
                Failure::UnsupportedRenderer
            }
            render::RenderError::InvalidPayload | render::RenderError::TooLarge => {
                Failure::InvalidPayload
            }
        })
}

async fn deliver(
    database: Arc<str>,
    discord: Arc<DiscordClient>,
    mut claim: Claim,
    throttle: watch::Sender<Instant>,
    stop: watch::Receiver<bool>,
) {
    if let Err(error) = deliver_claim(&database, &discord, &mut claim, &throttle, &stop).await {
        tracing::warn!(event="result_notification_dispatch_incomplete",%error);
    }
}

async fn prepare_delivery(
    client: &mut postgres::ConnectedClient,
    discord: &DiscordClient,
    claim: &mut Claim,
) -> Result<Option<(DeliveryContext, render::RenderPlan<'static>)>, StoreError> {
    let context = match claim.context.take() {
        Some(saved) => saved,
        None if claim.part_count == 0 => DeliveryContext {
            web_origin: discord.web_origin().to_owned(),
            channel_id: discord.channel_id().to_owned(),
        },
        None => {
            store::fail(client, claim, Failure::UnsupportedRenderer, None).await?;
            return Ok(None);
        }
    };
    let raw = std::mem::take(&mut claim.payload);
    let id = claim.id.clone();
    let kind = claim.kind.clone();
    let origin = context.web_origin.clone();
    let prepared = tokio::task::spawn_blocking(move || stored_plan(raw, &id, &kind, &origin))
        .await
        .map_err(|_join_error| StoreError::InvalidState)?;
    let plan = match prepared {
        Ok(plan) => plan,
        Err(failure) => {
            store::fail(client, claim, failure, None).await?;
            return Ok(None);
        }
    };
    let count = i32::try_from(plan.part_count()).map_err(|_error| StoreError::InvalidState)?;
    let version = plan.renderer_version();
    if claim.part_count > 0
        && (claim.renderer_version != Some(version) || claim.part_count != count)
    {
        store::fail(client, claim, Failure::UnsupportedRenderer, None).await?;
        return Ok(None);
    }
    match store::plan(client, claim, count, version, &context).await {
        Ok(true) => Ok(Some((context, plan))),
        Ok(false) => Ok(None),
        Err(StoreError::InvalidState) => {
            store::fail(client, claim, Failure::UnsupportedRenderer, None).await?;
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

async fn deliver_claim(
    database: &str,
    discord: &DiscordClient,
    claim: &mut Claim,
    throttle: &watch::Sender<Instant>,
    stop: &watch::Receiver<bool>,
) -> Result<(), StoreError> {
    let mut client = connect(database).await?;
    if stopping(stop) {
        store::defer_unstarted(&mut client, claim, Duration::ZERO).await?;
        return Ok(());
    }
    let Some((context, plan)) = prepare_delivery(&mut client, discord, claim).await? else {
        return Ok(());
    };
    let count = i32::try_from(plan.part_count()).map_err(|_error| StoreError::InvalidState)?;
    for number in 0..count {
        if claim.delivered.binary_search(&number).is_ok() {
            continue;
        }
        if !ready_to_post(&mut client, database, claim, throttle, stop).await? {
            return Ok(());
        }
        if claim.lease_until.saturating_duration_since(Instant::now()) < POST_AND_ACK
            && !store::renew(&mut client, claim).await?
        {
            return Ok(());
        }
        let index = usize::try_from(number).map_err(|_error| StoreError::InvalidState)?;
        let message = plan.content(index).ok_or(StoreError::InvalidState)?;
        let nonce = render::nonce(&claim.id, index);
        let Some(started) = store::begin(&mut client, claim, number).await? else {
            return Ok(());
        };
        let post_until = claim.lease_until - ACK_BUDGET;
        if Instant::now() >= post_until {
            // No request has been issued. Leave enough time to persist a retry under our fence.
            store::fail_started(
                &mut client,
                started,
                Failure::Unavailable,
                Some(retry_delay(claim.attempt_count)),
            )
            .await?;
            return Ok(());
        }
        client.release();
        let posted = time::timeout_at(
            post_until,
            discord.post(&context.channel_id, &message, &nonce),
        )
        .await
        .unwrap_or(PostOutcome::Uncertain);
        let cooldown = match &posted {
            PostOutcome::Delivered { retry_after, .. } => *retry_after,
            PostOutcome::RateLimited(wait) => Some(*wait),
            PostOutcome::Unavailable
            | PostOutcome::Uncertain
            | PostOutcome::Rejected
            | PostOutcome::InvalidPayload => None,
        };
        if let Some(wait) = cooldown {
            let until = Instant::now() + wait;
            throttle.send_modify(|old| *old = (*old).max(until));
        }
        reconnect(&mut client, database, claim.lease_until).await?;
        let retry = retry_delay(claim.attempt_count);
        let (failure, delay) = match posted {
            PostOutcome::Delivered { message_id, .. } => {
                if !store::complete(&mut client, started, &message_id).await? || number + 1 == count
                {
                    return Ok(());
                }
                if store::yield_claim(&mut client, claim).await? {
                    return Ok(());
                }
                continue;
            }
            PostOutcome::RateLimited(wait) => (Failure::RateLimited, Some(wait.max(retry))),
            PostOutcome::Unavailable => (Failure::Unavailable, Some(retry)),
            PostOutcome::Uncertain => (Failure::Uncertain, Some(retry)),
            PostOutcome::Rejected => (Failure::Rejected, None),
            PostOutcome::InvalidPayload => (Failure::InvalidPayload, None),
        };
        store::fail_started(&mut client, started, failure, delay).await?;
        return Ok(());
    }
    Ok(())
}

async fn reconnect(
    client: &mut postgres::ConnectedClient,
    database: &str,
    deadline: Instant,
) -> Result<(), StoreError> {
    time::timeout_at(deadline, client.resume(database))
        .await
        .map_err(|_timeout| StoreError::Deadline)?
        .map_err(|_error| StoreError::Database)?;
    Ok(())
}

/// Keep the rendered plan through short bucket pauses, release the DB connection while waiting,
/// and return a still-unstarted claim without charging an attempt on shutdown or a long pause.
async fn ready_to_post(
    client: &mut postgres::ConnectedClient,
    database: &str,
    claim: &Claim,
    throttle: &watch::Sender<Instant>,
    stop: &watch::Receiver<bool>,
) -> Result<bool, StoreError> {
    let mut shutdown = stop.clone();
    loop {
        if stopping(&shutdown) {
            store::defer_unstarted(client, claim, Duration::ZERO).await?;
            return Ok(false);
        }
        let until = *throttle.borrow();
        let Some(wait) = until.checked_duration_since(Instant::now()) else {
            return Ok(true);
        };
        if until >= claim.lease_until - ACK_BUDGET {
            store::defer_unstarted(client, claim, wait).await?;
            return Ok(false);
        }
        client.release();
        tokio::select! {
            _ = shutdown.wait_for(|stopped| *stopped) => {}
            () = time::sleep_until(until) => {}
        }
        reconnect(client, database, claim.lease_until).await?;
    }
}

const fn retry_delay(attempt: i32) -> Duration {
    let seconds = match attempt {
        i32::MIN..=1 => 1,
        2 => 2,
        3 => 5,
        4 => 15,
        5 => 60,
        6 => 300,
        _ => 900,
    };
    Duration::from_secs(seconds)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    #[expect(
        clippy::panic_in_result_fn,
        reason = "fixture errors and identity regressions have different diagnostics"
    )]
    fn stored_envelope_must_belong_to_the_claim_before_delivery()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../crates/notifications/src/render/fixtures/ocr.json"
        ))?;
        let payload = fixture.get("payload").ok_or("missing payload")?;
        let id = payload
            .get("notificationId")
            .and_then(Value::as_str)
            .ok_or("missing id")?;
        let kind = payload
            .get("kind")
            .and_then(Value::as_str)
            .ok_or("missing kind")?;
        let origin = fixture
            .pointer("/context/webOrigin")
            .and_then(Value::as_str)
            .ok_or("missing origin")?;
        for (row_id, row_kind) in [
            ("result:ocr_completed:other", kind),
            (id, "analysis_completed"),
        ] {
            assert!(
                matches!(
                    stored_plan(payload.to_string(), row_id, row_kind, origin),
                    Err(Failure::InvalidPayload)
                ),
                "invalid stored identity"
            );
        }
        let plan = stored_plan(payload.to_string(), id, kind, origin)
            .map_err(|_failure| "valid identity")?;
        assert_eq!(plan.part_count(), 1);
        Ok(())
    }
}
