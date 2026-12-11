//! Worker-owned supervision of the notification transport, separate from business execution.

use tokio::{
    task::JoinHandle,
    time::{self, Instant},
};

use super::{NotificationConfig, NotificationSink, delivery, store};
use momo_notifications::{DiscordClient, QueuedNotification, render};
use std::sync::Arc;
use tokio::sync::{Notify, mpsc, watch};

pub(crate) struct NotificationDriver {
    receiver: mpsc::Receiver<QueuedNotification>,
    discord: Arc<DiscordClient>,
    database_url: String,
}

impl NotificationDriver {
    pub(crate) fn start(
        config: NotificationConfig,
        database_url: &str,
        stop: watch::Receiver<bool>,
    ) -> (NotificationSink, NotificationHandle) {
        let Some(discord) = config else {
            return (
                NotificationSink::default(),
                NotificationHandle {
                    task: None,
                    rescan: None,
                    abort_requested: false,
                },
            );
        };
        let (sink, receiver) = NotificationSink::channel();
        let wake = Arc::new(Notify::new());
        let mut handle = NotificationHandle::spawn(
            Self {
                receiver,
                discord: Arc::new(discord),
                database_url: database_url.to_owned(),
            }
            .run(stop, Arc::clone(&wake)),
        );
        handle.rescan = Some(wake);
        (sink, handle)
    }

    async fn run(mut self, stop: watch::Receiver<bool>, wake: Arc<Notify>) {
        tokio::join!(
            receive(
                &mut self.receiver,
                &self.database_url,
                self.discord.web_origin(),
                &wake
            ),
            delivery::run(&self.database_url, &self.discord, &wake, stop)
        );
    }
}

async fn receive(
    receiver: &mut mpsc::Receiver<QueuedNotification>,
    database: &str,
    web_origin: &str,
    wake: &Notify,
) {
    let origin: Arc<str> = Arc::from(web_origin);
    while let Some(mut entry) = receiver.recv().await {
        let Ok(mut client) = crate::postgres::connect(database).await else {
            tracing::warn!(
                event = "result_notification_receipt_failed",
                reason = "connection"
            );
            continue;
        };
        loop {
            let origin = Arc::clone(&origin);
            let checked = tokio::task::spawn_blocking(move || {
                let admissible = serde_json::from_slice(entry.body()).is_ok_and(|payload| {
                    render::plan(&payload, &origin, render::RenderMode::New).is_ok()
                });
                (entry, admissible)
            })
            .await;
            let Ok((snapshot, admissible)) = checked else {
                tracing::warn!(
                    event = "result_notification_receipt_failed",
                    reason = "preparation"
                );
                break;
            };
            let outcome = time::timeout(
                std::time::Duration::from_secs(15),
                store::receive(&mut client, snapshot.body(), admissible),
            )
            .await
            .unwrap_or(Err(store::StoreError::Deadline));
            if let Err(error) = observe_receipt(wake, outcome) {
                tracing::warn!(event = "result_notification_receipt_failed", %error);
                break;
            }
            drop(snapshot);
            match receiver.try_recv() {
                Ok(next) => entry = next,
                Err(_) => break,
            }
        }
    }
}

fn observe_receipt(
    wake: &Notify,
    outcome: Result<store::Receipt, store::StoreError>,
) -> Result<(), store::StoreError> {
    match outcome {
        Ok(store::Receipt::Accepted) => wake.notify_one(),
        Ok(disposition) => tracing::info!(event = "result_notification_receipt", ?disposition),
        Err(error) => {
            // COMMIT can succeed before its acknowledgement is lost. Discover the durable row
            // promptly without replaying the producer.
            wake.notify_one();
            return Err(error);
        }
    }
    Ok(())
}

/// The worker owns this handle until the transport has stopped. Sender failures close admission
/// and are logged here; they never become a business-runtime error or start a resend loop.
pub(crate) struct NotificationHandle {
    task: Option<JoinHandle<()>>,
    rescan: Option<Arc<Notify>>,
    abort_requested: bool,
}

impl NotificationHandle {
    fn spawn(sender: impl Future<Output = ()> + Send + 'static) -> Self {
        Self {
            task: Some(tokio::spawn(sender)),
            rescan: None,
            abort_requested: false,
        }
    }

    /// Writer reconnects or an actual generation change can reveal newly due stored work.
    pub(crate) fn rescan(&self) {
        if let Some(wake) = &self.rescan {
            wake.notify_one();
        }
    }

    /// Waits for one completion without moving the owned handle out before the await.
    /// Cancellation is safe; after completion this branch stays pending in a select loop.
    pub(crate) async fn completed(&mut self) {
        let Some(task) = &mut self.task else {
            return std::future::pending().await;
        };
        let result = task.await;
        self.task = None;
        if let Err(error) = result {
            if error.is_cancelled() && self.abort_requested {
                tracing::info!(event = "result_notification_sender_aborted");
            } else {
                let error_kind = if error.is_panic() {
                    "panic"
                } else {
                    "unexpected_cancellation"
                };
                tracing::error!(
                    event = "result_notification_sender_stopped",
                    error_kind,
                    "notification delivery is disabled for this worker"
                );
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn is_finished(&self) -> bool {
        self.task.as_ref().is_none_or(JoinHandle::is_finished)
    }

    fn abort(&mut self) {
        self.abort_requested = true;
        if let Some(task) = &self.task {
            task.abort();
        }
    }

    /// Producers must have dropped their sinks and reservations before this is called.
    /// The worker reserves the interval between these deadlines for observing forced shutdown.
    /// Neither a delivery timeout nor an abort changes the business shutdown result.
    pub(crate) async fn drain_until(&mut self, graceful_until: Instant, deadline: Instant) {
        if self.task.is_none() {
            return;
        }
        if time::timeout_at(graceful_until.min(deadline), self.completed())
            .await
            .is_err()
        {
            tracing::warn!(event = "result_notification_drain_expired");
            self.abort();
            // Both phases use the original worker budget. If cancellation cannot be observed
            // by its hard deadline, retain the aborted handle for runtime teardown.
            if time::timeout_at(deadline, self.completed()).await.is_err() {
                tracing::warn!(event = "result_notification_abort_expired");
            }
        }
    }
}

impl Drop for NotificationHandle {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

#[cfg(test)]
mod tests;
