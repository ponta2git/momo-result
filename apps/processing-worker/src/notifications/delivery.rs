//! Schedules bounded result-only DB leases. A posting task owns one notification at a time.
use std::{collections::HashMap, sync::Arc, time::Duration};

use momo_notifications::{DiscordClient, PostOutcome, render};
use tokio::{
    sync::{Notify, mpsc, watch},
    task::{Id, JoinSet},
    time::{self, Instant},
};

use super::store::{self, Claim, DeliveryContext, StoreError};
use crate::postgres;

const SLOTS: usize = 2;
const PAYLOAD_BUDGET: usize = 512 * 1024;
const IDLE_SCAN: Duration = Duration::from_mins(30);
const ERROR_BACKOFF: Duration = Duration::from_secs(5);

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
                    Err(error) => {tracing::error!(event="result_notification_task_failed"); error.id()}
                };
                scheduler.active.remove(&id);
            }
        }
    }
    // An HTTP request after a committed begin may already have reached Discord. Give its
    // acknowledgement the shared graceful shutdown budget; hard shutdown drops the JoinSet.
    scheduler.tasks.join_all().await;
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
        if limited_until > Instant::now() {
            return Ok(limited_until);
        }
        if self.active.len() >= SLOTS {
            return Ok(self.next_cleanup.max(Instant::now() + IDLE_SCAN));
        }
        let mut client = connect(database).await?;
        if self.next_cleanup <= Instant::now() {
            store::maintenance(&mut client).await?;
            self.next_cleanup = Instant::now() + IDLE_SCAN;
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
        let next = store::next_due(&client, &excluded).await?;
        let until = match next {
            // A waiting oversized row can use the budget when the current slot finishes.
            Some(delay) if delay.is_zero() && !self.active.is_empty() => self.next_cleanup,
            Some(delay) => Instant::now() + delay.min(IDLE_SCAN),
            None => self.next_cleanup,
        };
        Ok(until.min(self.next_cleanup))
    }
}

enum Rendered {
    Plan { version: i32, count: i32 },
    Part { number: i32, content: String },
    Invalid(&'static str),
}

/// One blocking renderer per occupied slot. It retains the frozen payload and at most one
/// queued part while the async task handles Discord. Closing the receiver stops production.
fn render_parts(raw: String, origin: String, delivered: Vec<i32>) -> mpsc::Receiver<Rendered> {
    let (tx, rx) = mpsc::channel(1);
    tokio::task::spawn_blocking(move || {
        let Ok(value) = serde_json::from_str(&raw) else {
            drop(tx.blocking_send(Rendered::Invalid("invalid_payload")));
            return;
        };
        drop(raw);
        let plan = match render::plan(&value, &origin, render::RenderMode::Stored) {
            Ok(plan) => plan,
            Err(error) => {
                let code = match error {
                    render::RenderError::UnsupportedVersion
                    | render::RenderError::InvalidOrigin => "unsupported_renderer",
                    render::RenderError::InvalidPayload | render::RenderError::TooLarge => {
                        "invalid_payload"
                    }
                };
                drop(tx.blocking_send(Rendered::Invalid(code)));
                return;
            }
        };
        let Ok(count) = i32::try_from(plan.part_count()) else {
            return;
        };
        if tx
            .blocking_send(Rendered::Plan {
                version: plan.renderer_version(),
                count,
            })
            .is_err()
        {
            return;
        }
        for i in 0..count {
            if delivered.binary_search(&i).is_ok() {
                continue;
            }
            let Some(content) = usize::try_from(i).ok().and_then(|n| plan.content(n)) else {
                return;
            };
            if tx
                .blocking_send(Rendered::Part { number: i, content })
                .is_err()
            {
                return;
            }
        }
    });
    rx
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

async fn deliver_claim(
    database: &str,
    discord: &DiscordClient,
    claim: &mut Claim,
    throttle: &watch::Sender<Instant>,
    stop: &watch::Receiver<bool>,
) -> Result<(), StoreError> {
    let mut client = connect(database).await?;
    let context = match claim.context.clone() {
        Some(saved) => saved,
        None if claim.part_count == 0 => DeliveryContext {
            web_origin: discord.web_origin().to_owned(),
            channel_id: discord.channel_id().to_owned(),
        },
        None => {
            store::fail(&mut client, claim, "unsupported_renderer", None).await?;
            return Ok(());
        }
    };
    let mut parts = render_parts(
        std::mem::take(&mut claim.payload),
        context.web_origin.clone(),
        std::mem::take(&mut claim.delivered),
    );
    let (version, count) = match parts.recv().await {
        Some(Rendered::Plan { version, count }) => (version, count),
        Some(Rendered::Invalid(code)) => {
            store::fail(&mut client, claim, code, None).await?;
            return Ok(());
        }
        Some(Rendered::Part { .. }) | None => return Err(StoreError::InvalidState),
    };
    if claim.part_count > 0
        && (claim.renderer_version != Some(version) || claim.part_count != count)
    {
        store::fail(&mut client, claim, "unsupported_renderer", None).await?;
        return Ok(());
    }
    if !store::plan(&mut client, claim, count, version, &context).await? {
        return Ok(());
    }
    while let Some(Rendered::Part { number, content }) = parts.recv().await {
        if stopping(stop) {
            return Ok(());
        }
        let remaining_limit = throttle.borrow().checked_duration_since(Instant::now());
        if let Some(wait) = remaining_limit {
            store::fail(&mut client, claim, "discord_rate_limited", Some(wait)).await?;
            return Ok(());
        }
        if claim.lease_until.saturating_duration_since(Instant::now()) < Duration::from_secs(25)
            && !store::renew(&mut client, claim).await?
        {
            return Ok(());
        }
        let Some(started) = store::begin(&mut client, claim, number).await? else {
            return Ok(());
        };
        client.release();
        let part_no = usize::try_from(number).map_err(|_error| StoreError::InvalidState)?;
        let nonce = render::nonce(&claim.id, part_no);
        let posted = time::timeout_at(
            claim.lease_until,
            discord.post(&context.channel_id, &content, &nonce),
        )
        .await
        .unwrap_or(PostOutcome::Uncertain);
        let retry = retry_delay(claim.attempt_count);
        if let PostOutcome::RateLimited(wait) = &posted {
            let until = Instant::now()
                .checked_add(*wait)
                .ok_or(StoreError::InvalidState)?;
            throttle.send_modify(|old| *old = (*old).max(until));
        }
        client
            .resume(database)
            .await
            .map_err(|_error| StoreError::Database)?;
        let (code, delay) = match posted {
            PostOutcome::Delivered(message) => {
                if !store::complete(&mut client, started, &message).await? || number + 1 == count {
                    return Ok(());
                }
                if store::yield_claim(&mut client, claim).await? {
                    return Ok(());
                }
                continue;
            }
            PostOutcome::RateLimited(wait) => ("discord_rate_limited", Some(wait.max(retry))),
            PostOutcome::Unavailable => ("discord_unavailable", Some(retry)),
            PostOutcome::Uncertain => ("delivery_uncertain", Some(retry)),
            PostOutcome::Rejected => ("delivery_failed", None),
            PostOutcome::InvalidPayload => ("invalid_payload", None),
        };
        store::fail(&mut client, claim, code, delay).await?;
        return Ok(());
    }
    Ok(())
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
