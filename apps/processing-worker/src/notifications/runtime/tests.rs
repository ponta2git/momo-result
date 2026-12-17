#![expect(
    clippy::panic_in_result_fn,
    reason = "assertions preserve the tested task/transport boundary while fixture setup errors propagate"
)]

use std::{error::Error, time::Duration};

use futures_util::FutureExt as _;

use super::*;
use crate::notifications::{
    NotificationEnvelope, NotificationKind, NotificationRejection, PreparedNotification,
};
type TestResult<T = ()> = Result<T, Box<dyn Error + Send + Sync>>;

#[test]
fn uncertain_receipts_wake_the_dispatcher_to_look_for_a_committed_row() {
    let wake = Notify::new();
    for error in [store::StoreError::Database, store::StoreError::Deadline] {
        assert!(observe_receipt(&wake, Err(error)).is_err());
        assert!(wake.notified().now_or_never().is_some());
    }
    assert!(observe_receipt(&wake, Ok(store::Receipt::Duplicate)).is_ok());
    assert!(wake.notified().now_or_never().is_none());
}

fn prepared(sink: &NotificationSink) -> TestResult<PreparedNotification> {
    let envelope = NotificationEnvelope::new(
        NotificationKind::OcrCompleted,
        "sender-lifecycle-fixture",
        "2026-01-01T00:00:00.000Z".to_owned(),
        "0".to_owned(),
        serde_json::json!({"context": {"gameTitleName": "fixture"}}),
    );
    Ok(sink
        .reserve(1024)
        .map_err(|_error| "reserve notification fixture")?
        .prepare_for_test(&envelope)
        .map_err(|_error| "encode notification fixture")?)
}

#[tokio::test]
#[expect(
    clippy::panic,
    reason = "a transport task unwind must close admission without unwinding the business task"
)]
#[expect(
    clippy::significant_drop_tightening,
    reason = "the notification must be reserved before sender failure and dispatched afterward"
)]
async fn sender_panic_closes_admission_without_failing_business() -> TestResult {
    let (sink, driver) = NotificationSink::channel();
    let reserved = prepared(&sink)?;
    let mut handle = NotificationHandle::spawn(async move {
        let _driver = driver;
        panic!("injected sender task panic");
    });
    time::timeout(Duration::from_secs(2), handle.completed()).await?;
    assert!(handle.is_finished());
    assert!(matches!(
        sink.reserve(1),
        Err(NotificationRejection::SenderClosed)
    ));
    // An already prepared last commit also tolerates the failed receiver.
    reserved.dispatch();
    assert_eq!(tokio::spawn(async { 42 }).await?, 42);
    Ok(())
}

#[tokio::test]
#[expect(
    clippy::significant_drop_tightening,
    reason = "the reservation intentionally spans cancellation of the sender completion observer"
)]
async fn last_dispatch_survives_cancelled_observation_and_drains() -> TestResult {
    let (sink, mut rx) = NotificationSink::channel();
    let reserved = prepared(&sink)?;
    let expected = reserved.payload()?;
    let (seen, recorded) = tokio::sync::oneshot::channel();
    let mut handle = NotificationHandle::spawn(async move {
        if let Some(queued) = rx.recv().await {
            drop(seen.send(queued.body().to_vec()));
        }
    });
    // Cancel the first observation while the receiver still waits for dispatch.
    assert!(handle.completed().now_or_never().is_none());
    reserved.dispatch();
    drop(sink);
    let deadline = Instant::now() + Duration::from_secs(2);
    handle.drain_until(deadline, deadline).await;
    assert!(handle.is_finished());
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&recorded.await?)?,
        expected
    );
    Ok(())
}

#[tokio::test]
async fn stalled_task_is_reaped_within_original_stop_deadline() {
    let mut handle = NotificationHandle::spawn(std::future::pending());
    let now = Instant::now();
    handle.drain_until(now, now + Duration::from_secs(2)).await;
    assert!(handle.abort_requested && handle.is_finished());
}

#[tokio::test]
async fn dropping_owner_closes_admission() -> TestResult {
    let (sink, mut rx) = NotificationSink::channel();
    let handle = NotificationHandle::spawn(async move { while rx.recv().await.is_some() {} });
    drop(handle);
    time::timeout(Duration::from_secs(2), async {
        while !matches!(sink.reserve(1), Err(NotificationRejection::SenderClosed)) {
            tokio::task::yield_now().await;
        }
    })
    .await?;
    Ok(())
}
