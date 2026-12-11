use super::*;
use std::error::Error;

mod recovery;
mod scheduling;

type TestResult<T = ()> = Result<T, Box<dyn Error + Send + Sync>>;
const SOURCE: &str = "notification-store-contract";
const ID: &str = "result:analysis_completed:notification-store-contract";
const SECOND: &str = "result:analysis_completed:notification-store-contract-second";
const OCR: &str = "result:ocr_completed:submission:00000000-0000-4000-8000-000000000024";
const ATTENDANCE: &str = "attendance:notification-store-contract";
const LIVE_OCR: &str = "result:ocr_completed:submission:00000000-0000-4000-8000-000000000025";
const DRAFT: &str = "notification-store-contract-draft";
const BEFORE: &str = "result:analysis_completed:notification-store-before-commit";
const AFTER: &str = "result:analysis_completed:notification-store-after-commit";
const RETAINED: &str = "result:analysis_completed:notification-store-contract-retained";
const SETTINGS: &str = "result:analysis_completed:notification-store-contract-settings";
const MATCH: &str = "notification-store-contract-match";
const FIXTURE: &str = "notification-store-contract-context";
const ACTIVE: &str = "result:analysis_completed:notification-store-contract-active";
const SMALL: &str = "result:ocr_completed:submission:00000000-0000-4000-8000-000000000026";
const SECOND_SMALL: &str = "result:ocr_completed:submission:00000000-0000-4000-8000-000000000027";
const FAILED_POST: &str = "result:analysis_completed:notification-store-contract-failed-post";

// New data validation and rendering have their own producer/renderer contract tests. These
// cases exercise the immutable raw bytes and the target projection passed to the DB adapter.
fn body(source: &str, generation: &str) -> String {
    serde_json::json!({
        "notificationId":format!("result:analysis_completed:{source}"),
        "kind":"analysis_completed","sourceJobId":source,"schemaVersion":1,
        "occurredAt":"2026-01-01T00:00:00.000Z","settingsGeneration":generation,
        "data":{"matches":[],"sourceRevision":"1","averageRank":1,
                "large":9_007_199_254_740_993_i64,"scale":100,"order":[1,2]}
    })
    .to_string()
}

fn context() -> DeliveryContext {
    DeliveryContext {
        web_origin: "https://example.invalid".to_owned(),
        channel_id: "109999999999999999".to_owned(),
    }
}

async fn cleanup(db: &Client) -> TestResult {
    db.execute(
        "DELETE FROM discord_notifications WHERE id=ANY($1::text[])",
        &[&[
            ID,
            SECOND,
            OCR,
            LIVE_OCR,
            ATTENDANCE,
            BEFORE,
            AFTER,
            RETAINED,
            SETTINGS,
            ACTIVE,
            SMALL,
            SECOND_SMALL,
            FAILED_POST,
        ]
        .as_slice()],
    )
    .await?;
    db.execute("DELETE FROM match_drafts WHERE legacy_id=$1", &[&DRAFT])
        .await?;
    recovery::remove_sources(db).await?;
    Ok(())
}

async fn take(db: &mut Client) -> TestResult<Claim> {
    claim(
        db,
        NotificationKind::AnalysisCompleted,
        &[],
        CLAIM_BUDGET,
        true,
    )
    .await?
    .ok_or_else(|| "expected an eligible result claim".into())
}

async fn status(db: &mut Client, id: &str) -> TestResult<String> {
    let state = inspect(db, id).await?.ok_or("missing result")?;
    Ok(state
        .get("status")
        .and_then(serde_json::Value::as_str)
        .ok_or("missing state")?
        .to_owned())
}

#[tokio::test]
#[ignore = "requires the explicitly isolated migrated notification/scheduler smoke database"]
async fn real_postgres_result_delivery_preserves_receipts_parts_and_ownership() -> TestResult {
    if std::env::var("ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED").as_deref() != Ok("true") {
        return Err("isolated database is required".into());
    }
    let url = std::env::var("PROCESSING_SCHEDULER_SMOKE_DATABASE_URL")?;
    let mut db = crate::postgres::connect(&url).await?;
    let mut peer = crate::postgres::connect(&url).await?;
    cleanup(&db).await?;
    let result = contracts(&mut db, &mut peer, &url).await;
    cleanup(&db).await?;
    result
}

async fn contracts(db: &mut Client, peer: &mut Client, url: &str) -> TestResult {
    let generation = recovery::generation(db, "analysis_completed").await?;
    let raw = body(SOURCE, &generation);
    let (left, right) = tokio::join!(
        receive(db, raw.as_bytes(), true),
        receive(peer, raw.as_bytes(), true)
    );
    assert!(
        matches!(
            (left?, right?),
            (Receipt::Accepted, Receipt::Duplicate) | (Receipt::Duplicate, Receipt::Accepted)
        ),
        "concurrent receipts converge on one identity"
    );
    scheduling::unsupported_version(db).await?;
    assert_eq!(
        receive(
            db,
            raw.replace("\"averageRank\":1", "\"averageRank\":1.000e0")
                .replace("\"scale\":100", "\"scale\":1e2")
                .replace("\"schemaVersion\":1", "\"schemaVersion\":1.0e0")
                .as_bytes(),
            false
        )
        .await?,
        Receipt::Duplicate
    );
    for changed in [
        raw.replace("\"averageRank\":1", "\"averageRank\":null"),
        raw.replace("\"averageRank\":1,", ""),
        raw.replace("9007199254740993", "9007199254740992"),
        raw.replace("[1,2]", "[2,1]"),
    ] {
        assert_eq!(
            receive(db, changed.as_bytes(), true).await?,
            Receipt::Conflict
        );
    }
    let old = include_str!("../../../testdata/ocr-submission-v2.json")
        .replace("\"schemaVersion\": 2", "\"schemaVersion\": 1");
    assert_eq!(
        receive(db, old.as_bytes(), true).await?,
        Receipt::Unsupported
    );
    let ocr = include_bytes!("../../../testdata/ocr-submission-v2.json");
    assert_eq!(receive(db, ocr, true).await?, Receipt::Cancelled);
    assert!(!retry(db, OCR).await?, "a cancelled OCR cannot be retried");
    assert!(inspect(db, OCR).await?.is_some());
    db.execute(
        "INSERT INTO discord_notifications(id,family,kind,dedupe_key,payload,payload_hash,status)
        VALUES($1,'attendance','send_message',$1,'{}'::jsonb,repeat('d',64),'PENDING')",
        &[&ATTENDANCE],
    )
    .await?;
    assert!(
        inspect(db, ATTENDANCE).await?.is_none(),
        "inspection is result-only"
    );
    assert!(!retry(db, ATTENDANCE).await?);
    assert_eq!(
        next_due(db, &[], 512 * 1024, true).await?,
        Some(Duration::ZERO)
    );
    multipart(db).await?;
    purge(db, &raw).await?;
    cancelled_after_begin(db, peer, &generation).await?;
    recovery::failed_after_begin(db, &generation).await?;
    recovery::retained_payload(db, peer, &generation).await?;
    scheduling::invalid_saved_context(db).await?;
    recovery::unknown_commits(db, url, &generation).await?;
    recovery::setting_change(db, peer, &generation).await?;
    let attendance: String = db
        .query_one(
            "SELECT status FROM discord_notifications WHERE id=$1",
            &[&ATTENDANCE],
        )
        .await?
        .try_get(0)?;
    assert_eq!(attendance, "PENDING");
    Ok(())
}

async fn multipart(db: &mut Client) -> TestResult {
    let mut first = take(db).await?;
    assert_eq!(first.id, ID);
    first = scheduling::reclaim_unstarted(db, first).await?;
    let destination = context();
    assert!(plan(db, &first, 3, 2, &destination).await?);
    assert!(plan(db, &first, 3, 2, &destination).await?);
    assert!(
        plan(db, &first, 2, 2, &destination).await.is_err(),
        "immutable part count"
    );
    assert!(
        begin(db, &first, 1).await?.is_none(),
        "a later part cannot overtake the first"
    );
    assert!(renew(db, &mut first).await?);
    let part = begin(db, &first, 0).await?.ok_or("part 0 start")?;
    assert!(
        !defer_unstarted(db, &first, Duration::ZERO).await?,
        "a started post keeps its claim"
    );
    assert!(complete(db, part, "receipt-part-0").await?);
    assert!(
        !yield_claim(db, &first).await?,
        "only a due alternate kind can request a yield"
    );
    recovery::alternate_kind(db, &first).await?;
    first = take(db).await?;
    assert_eq!(first.id, ID);
    assert_eq!(
        first.attempt_count, 1,
        "a fairness yield consumes no attempt"
    );
    let stale = begin(db, &first, 1).await?.ok_or("part 1 start")?;
    db.execute("UPDATE discord_notifications SET claim_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",&[&ID]).await?;
    let mut replacement = take(db).await?;
    assert_eq!(replacement.delivered, [0]);
    assert_eq!(replacement.attempt_count, 2);
    assert_eq!(replacement.part_count, 3);
    assert!(replacement.context.as_ref() == Some(&destination));
    assert!(!complete(db, stale, "obsolete").await?);
    assert!(!renew(db, &mut first).await?);
    let resumed = begin(db, &replacement, 1).await?.ok_or("part 1 restart")?;
    assert!(complete(db, resumed, "receipt-part-1").await?);
    let limited = begin(db, &replacement, 2)
        .await?
        .ok_or("start rate-limited part")?;
    assert!(
        fail_started(
            db,
            limited,
            Failure::RateLimited,
            Some(Duration::from_secs(11))
        )
        .await?
    );
    let due = next_due(db, &[], 512 * 1024, true)
        .await?
        .ok_or("retry deadline")?;
    assert!(due > Duration::ZERO && due <= Duration::from_secs(11));
    db.execute(
        "UPDATE discord_notifications SET next_attempt_at=clock_timestamp() WHERE id=$1",
        &[&ID],
    )
    .await?;
    replacement = take(db).await?;
    assert!(fail(db, &replacement, Failure::Rejected, None).await?);
    assert_eq!(status(db, ID).await?, "FAILED");
    assert!(retry(db, ID).await?);
    let final_attempt = take(db).await?;
    assert_eq!(final_attempt.attempt_count, 1);
    assert_eq!(final_attempt.delivered, [0, 1]);
    let last = begin(db, &final_attempt, 2)
        .await?
        .ok_or("last part start")?;
    assert!(complete(db, last, "receipt-part-2").await?);
    assert_eq!(status(db, ID).await?, "DELIVERED");
    Ok(())
}

async fn purge(db: &mut Client, raw: &str) -> TestResult {
    db.execute("UPDATE discord_notifications SET terminal_at=clock_timestamp()-interval '8 days' WHERE id=$1", &[&ID]).await?;
    assert!(maintenance(db).await? > 0);
    let row = db
        .query_one(
            "SELECT payload IS NULL,delivery_context IS NULL,
       (SELECT count(*) FROM discord_notification_parts WHERE notification_id=$1)
       FROM discord_notifications WHERE id=$1",
            &[&ID],
        )
        .await?;
    assert!(row.try_get::<_, bool>(0)? && row.try_get::<_, bool>(1)?);
    assert_eq!(row.try_get::<_, i64>(2)?, 0);
    assert_eq!(
        receive(db, raw.as_bytes(), false).await?,
        Receipt::Duplicate
    );
    Ok(())
}

async fn cancelled_after_begin(db: &mut Client, peer: &mut Client, generation: &str) -> TestResult {
    recovery::seed_match(db).await?;
    let raw = body("notification-store-contract-second", generation).replace(
        "\"matches\":[]",
        &format!(r#""matches":[{{"matchId":"{MATCH}"}}]"#),
    );
    assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::Accepted);
    let hold = take(db).await?;
    assert_eq!(hold.id, SECOND);
    assert!(plan(db, &hold, 2, 2, &context()).await?);
    let part = begin(db, &hold, 0).await?.ok_or("start cancelled part")?;
    // Source writers take the common result gate after their business writes.
    let cancel_tx = peer.transaction().await?;
    cancel_tx
        .execute("DELETE FROM matches WHERE legacy_id=$1", &[&MATCH])
        .await?;
    cancel_tx
        .query_one("SELECT pg_advisory_xact_lock(19790514, 1)", &[])
        .await?;
    assert_eq!(
        cancellation(&cancel_tx, SECOND).await?.as_deref(),
        Some("match_deleted")
    );
    cancel(&cancel_tx, SECOND, "match_deleted").await?;
    // The common gate serializes the API/source cancellation with the next part's begin.
    let (committed, denied) = tokio::join!(
        async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            cancel_tx.commit().await
        },
        begin(db, &hold, 1)
    );
    committed?;
    assert!(denied?.is_none());
    assert!(complete(db, part, "already-started").await?);
    let state = inspect(db, SECOND).await?.ok_or("cancelled state")?;
    assert_eq!(
        state.pointer("/status").and_then(serde_json::Value::as_str),
        Some("CANCELLED")
    );
    assert_eq!(
        state
            .pointer("/parts/0/status")
            .and_then(serde_json::Value::as_str),
        Some("DELIVERED")
    );
    assert_eq!(
        state
            .pointer("/parts/1/status")
            .and_then(serde_json::Value::as_str),
        Some("CANCELLED")
    );
    Ok(())
}
