use super::*;
use std::error::Error;

type TestResult<T = ()> = Result<T, Box<dyn Error + Send + Sync>>;
const SOURCE: &str = "notification-store-contract";
const ID: &str = "result:analysis_completed:notification-store-contract";
const SECOND: &str = "result:analysis_completed:notification-store-contract-second";
const OCR: &str = "result:ocr_completed:submission:00000000-0000-4000-8000-000000000024";
const ATTENDANCE: &str = "attendance:notification-store-contract";

// New data validation and rendering have their own producer/renderer contract tests. These
// cases exercise the immutable raw bytes and the target projection passed to the DB adapter.
fn body(source: &str, generation: &str) -> String {
    serde_json::json!({
        "notificationId":format!("result:analysis_completed:{source}"),
        "kind":"analysis_completed","sourceJobId":source,"schemaVersion":1,
        "occurredAt":"2026-01-01T00:00:00.000Z","settingsGeneration":generation,
        "data":{"matches":[],"sourceRevision":"1","averageRank":1}
    })
    .to_string()
}

fn context() -> DeliveryContext {
    DeliveryContext {
        web_origin: "https://example.invalid".to_owned(),
        channel_id: "test-channel".to_owned(),
    }
}

async fn cleanup(db: &Client) -> TestResult {
    db.execute(
        "DELETE FROM discord_notifications WHERE id=ANY($1::text[])",
        &[&[ID, SECOND, OCR, ATTENDANCE].as_slice()],
    )
    .await?;
    Ok(())
}

async fn take(db: &mut Client) -> TestResult<Claim> {
    claim(
        db,
        "analysis_completed",
        &[],
        usize::try_from(CLAIM_BUDGET)?,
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
    let result = contracts(&mut db, &mut peer).await;
    cleanup(&db).await?;
    result
}

async fn contracts(db: &mut Client, peer: &mut Client) -> TestResult {
    let generation: String=db.query_one("SELECT generation::text FROM discord_notification_settings WHERE kind='analysis_completed' AND enabled",&[]).await?.try_get(0)?;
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
    assert_eq!(
        receive(
            db,
            raw.replace("\"averageRank\":1", "\"averageRank\":1.000e0")
                .as_bytes(),
            false
        )
        .await?,
        Receipt::Duplicate
    );
    for changed in [
        raw.replace("\"averageRank\":1", "\"averageRank\":null"),
        raw.replace("\"averageRank\":1,", ""),
        raw.replace("\"averageRank\":1", "\"averageRank\":9007199254740993"),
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
    assert_eq!(next_due(db, &[]).await?, Some(Duration::ZERO));
    multipart(db).await?;
    purge(db, &raw).await?;
    cancelled_after_begin(db, peer, &generation).await?;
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
    assert!(complete(db, part, "receipt-part-0").await?);
    assert!(
        !yield_claim(db, &first).await?,
        "only a due alternate kind can request a yield"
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
    assert!(begin(db, &replacement, 2).await?.is_some());
    assert!(
        fail(
            db,
            &replacement,
            "discord_rate_limited",
            Some(Duration::from_secs(11))
        )
        .await?
    );
    let due = next_due(db, &[]).await?.ok_or("retry deadline")?;
    assert!(due > Duration::ZERO && due <= Duration::from_secs(11));
    db.execute(
        "UPDATE discord_notifications SET next_attempt_at=clock_timestamp() WHERE id=$1",
        &[&ID],
    )
    .await?;
    replacement = take(db).await?;
    assert!(fail(db, &replacement, "delivery_failed", None).await?);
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
    let raw = body("notification-store-contract-second", generation);
    assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::Accepted);
    let hold = take(db).await?;
    assert_eq!(hold.id, SECOND);
    assert!(plan(db, &hold, 2, 2, &context()).await?);
    let part = begin(db, &hold, 0).await?.ok_or("start cancelled part")?;
    let cancel_tx = transaction(peer).await?;
    cancel(&cancel_tx, SECOND, "setting_off").await?;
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
