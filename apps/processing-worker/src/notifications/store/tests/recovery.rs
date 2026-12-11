use super::*;
use crate::postgres::test_support::{CommitFault, DelayedDatabase};

pub(super) async fn generation(db: &Client, kind: &str) -> TestResult<String> {
    Ok(db
        .query_one(
            "SELECT generation::text FROM discord_notification_settings WHERE kind=$1 AND enabled",
            &[&kind],
        )
        .await?
        .try_get(0)?)
}

pub(super) async fn seed_match(db: &Client) -> TestResult {
    db.execute(
        "WITH title AS (
            INSERT INTO game_titles(id,legacy_id,name,layout_family,display_order)
            VALUES(gen_random_uuid(),$1,$1,'momotetsu_2',9999) RETURNING id
         ), event AS (
            INSERT INTO held_events(id,legacy_id,held_date_iso,start_at)
            VALUES(gen_random_uuid(),$1,DATE '2026-01-01',TIMESTAMPTZ '2026-01-01 00:00:00+00') RETURNING id
         ), season AS (
            INSERT INTO season_masters(id,legacy_id,game_title_id,name,display_order)
            SELECT gen_random_uuid(),$1,title.id,$1,1 FROM title RETURNING id
         ), map AS (
            INSERT INTO map_masters(id,legacy_id,game_title_id,name,display_order)
            SELECT gen_random_uuid(),$1,title.id,$1,1 FROM title RETURNING id
         )
         INSERT INTO matches(id,legacy_id,held_event_id,legacy_held_event_id,match_no_in_event,
                             game_title_id,layout_family,season_master_id,owner_member_id,map_master_id,
                             played_at,created_by_account_id)
         SELECT gen_random_uuid(),$2,event.id,$1,1,title.id,'momotetsu_2',season.id,
                (SELECT id FROM members ORDER BY id LIMIT 1),map.id,clock_timestamp(),
                (SELECT id FROM momo_login_accounts ORDER BY id LIMIT 1)
         FROM title,event,season,map",
        &[&FIXTURE, &MATCH],
    )
    .await?;
    Ok(())
}

pub(super) async fn remove_sources(db: &Client) -> TestResult {
    for (sql, id) in [
        ("DELETE FROM matches WHERE legacy_id=$1", MATCH),
        ("DELETE FROM held_events WHERE legacy_id=$1", FIXTURE),
        ("DELETE FROM season_masters WHERE legacy_id=$1", FIXTURE),
        ("DELETE FROM map_masters WHERE legacy_id=$1", FIXTURE),
        ("DELETE FROM game_titles WHERE legacy_id=$1", FIXTURE),
    ] {
        db.execute(sql, &[&id]).await?;
    }
    Ok(())
}

pub(super) async fn alternate_kind(db: &mut Client, original: &Claim) -> TestResult {
    scheduling::seed_draft(db).await?;
    scheduling::enqueue_ocr(db, "000000000025").await?;
    assert!(yield_claim(db, original).await?);
    assert!(
        !yield_claim(db, original).await?,
        "the prior owner yielded only once"
    );
    let hold = claim(db, NotificationKind::OcrCompleted, &[], 512 * 1024, false)
        .await?
        .ok_or("missing alternate OCR")?;
    assert_eq!(hold.id, LIVE_OCR);
    assert!(plan(db, &hold, 1, 2, &context()).await?);
    // Model the result eligibility check against the original projected business ID.
    db.execute("DELETE FROM match_drafts WHERE legacy_id=$1", &[&DRAFT])
        .await?;
    assert!(begin(db, &hold, 0).await?.is_none());
    let observed = inspect(db, LIVE_OCR)
        .await?
        .ok_or("missing cancelled OCR")?;
    assert_eq!(
        observed
            .get("cancelReason")
            .and_then(serde_json::Value::as_str),
        Some("draft_unavailable"),
    );
    Ok(())
}

pub(super) async fn retained_payload(
    db: &mut Client,
    peer: &mut Client,
    settings: &str,
) -> TestResult {
    let active = body("notification-store-contract-active", settings);
    assert_eq!(
        receive(db, active.as_bytes(), true).await?,
        Receipt::Accepted
    );
    let running = take(db).await?;
    assert_eq!(running.id, ACTIVE);
    let source = "notification-store-contract-retained";
    let mut payload: serde_json::Value = serde_json::from_str(&body(source, settings))?;
    payload
        .get_mut("data")
        .and_then(serde_json::Value::as_object_mut)
        .ok_or("test envelope is missing data")?
        .insert("memo".to_owned(), "x".repeat(270 * 1024).into());
    let raw = serde_json::to_string(&payload)?;
    assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::TooLarge);
    receive_during_legacy_commit(db, peer, &raw, source, settings).await?;
    assert_eq!(
        receive(db, raw.as_bytes(), false).await?,
        Receipt::Duplicate
    );
    assert!(
        claim(db, NotificationKind::AnalysisCompleted, &[], 1024, false)
            .await?
            .is_none()
    );
    let only = scheduling::oversized_fairness(db, &running).await?;
    assert_eq!(only.id, RETAINED);
    assert_eq!(only.payload_bytes, only.payload.len());
    assert!(only.payload_bytes > 256 * 1024);
    db.execute(
        "UPDATE discord_notifications SET max_attempts=1,claim_expires_at=clock_timestamp()
         WHERE id=$1",
        &[&RETAINED],
    )
    .await?;
    assert!(maintenance(db).await? > 0);
    let exhausted = inspect(db, RETAINED)
        .await?
        .ok_or("missing expired result")?;
    assert_eq!(
        exhausted
            .get("lastError")
            .and_then(serde_json::Value::as_str),
        Some("attempt_limit")
    );
    assert_eq!(status(db, RETAINED).await?, "FAILED");
    assert!(
        claim(db, NotificationKind::AnalysisCompleted, &[], 1024, true)
            .await?
            .is_none()
    );
    db.execute(
        "UPDATE discord_notifications SET schema_version=1,status='FAILED',cancel_reason=NULL WHERE id=$1",
        &[&OCR],
    ).await?;
    assert!(inspect(db, OCR).await?.is_some());
    assert!(
        !retry(db, OCR).await?,
        "historical OCR version 1 cannot be retried"
    );
    db.execute(
        "UPDATE discord_notifications SET status='PENDING',terminal_at=NULL WHERE id=$1",
        &[&OCR],
    )
    .await?;
    assert!(next_due(db, &[], 512 * 1024, true).await?.is_none());
    assert!(
        claim(db, NotificationKind::OcrCompleted, &[], 512 * 1024, true)
            .await?
            .is_none()
    );
    Ok(())
}

async fn receive_during_legacy_commit(
    db: &mut Client,
    peer: &mut Client,
    raw: &str,
    source: &str,
    settings: &str,
) -> TestResult {
    // Seed the pre-upgrade producer's complete JSONB and its immutable content hash.
    // This fixture contains integer tokens only, so JSONB text requires no numeric scale trim.
    let waiter: i32 = peer
        .query_one("SELECT pg_backend_pid()", &[])
        .await?
        .try_get(0)?;
    let legacy = transaction(db).await?;
    legacy
        .execute(
            "WITH p AS (SELECT $2::text::jsonb AS body)
         INSERT INTO discord_notifications(id,family,kind,dedupe_key,payload,payload_hash)
         SELECT $1,'result','analysis_completed',$1,body,
             encode(sha256(convert_to(body::text,'UTF8')),'hex') FROM p",
            &[&RETAINED, &raw],
        )
        .await?;
    legacy.execute(
        "INSERT INTO discord_notification_results(notification_id,kind,source_job_id,occurred_at,settings_generation)
         VALUES($1,'analysis_completed',$2,clock_timestamp(),$3::text::bigint)",
        &[&RETAINED, &source, &settings],
    ).await?;
    // The caller sees no identity before normalization and waits for this uncommitted
    // legacy receipt at the result gate. Its second lookup must accept the retained hash.
    let release = async {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let waiting = legacy.query_one(
                    "SELECT EXISTS (
                         SELECT FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted
                     )",
                    &[&waiter],
                ).await?;
                if waiting.try_get::<_, bool>(0)? {
                    return Ok::<_, tokio_postgres::Error>(());
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }).await??;
        legacy.commit().await?;
        TestResult::Ok(())
    };
    let (committed, collision) = tokio::join!(release, receive(peer, raw.as_bytes(), false));
    committed?;
    assert_eq!(collision?, Receipt::Duplicate);
    Ok(())
}

pub(super) async fn unknown_commits(db: &mut Client, url: &str, settings: &str) -> TestResult {
    for (fault, id, source, committed) in [
        (
            CommitFault::BeforeCommit,
            BEFORE,
            "notification-store-before-commit",
            false,
        ),
        (
            CommitFault::LostReply,
            AFTER,
            "notification-store-after-commit",
            true,
        ),
    ] {
        let proxy = DelayedDatabase::commit_fault(url, fault).await?;
        let mut through_proxy = crate::postgres::connect_unchecked(&proxy.url).await?;
        let raw = body(source, settings);
        assert!(
            receive(&mut through_proxy, raw.as_bytes(), true)
                .await
                .is_err()
        );
        assert_eq!(inspect(db, id).await?.is_some(), committed);
        if committed {
            assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::Duplicate);
            let recovered = take(db).await?;
            assert_eq!(recovered.id, id);
        }
    }
    Ok(())
}

pub(super) async fn failed_after_begin(db: &mut Client, settings: &str) -> TestResult {
    let raw = body("notification-store-contract-failed-post", settings);
    assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::Accepted);
    let first = take(db).await?;
    assert_eq!(first.id, FAILED_POST);
    assert!(plan(db, &first, 3, 1, &context()).await?);
    let stale = begin(db, &first, 0).await?.ok_or("first post")?;
    assert!(!fail(db, &first, Failure::Rejected, None).await?);
    // Even evidence with the right parent token cannot finish a different part.
    let wrong_part = StartedPart {
        id: first.id.clone(),
        token: first.token,
        part: 1,
        lease_until: first.lease_until,
    };
    assert!(!fail_started(db, wrong_part, Failure::Uncertain, None).await?);
    assert_eq!(status(db, FAILED_POST).await?, "IN_FLIGHT");
    db.execute(
        "UPDATE discord_notifications SET claim_expires_at = clock_timestamp() WHERE id = $1",
        &[&FAILED_POST],
    )
    .await?;
    let replacement = take(db).await?;
    let resumed = begin(db, &replacement, 0)
        .await?
        .ok_or("replacement post")?;
    assert!(!fail_started(db, stale, Failure::Rejected, None).await?);
    assert!(complete(db, resumed, "first-receipt").await?);
    let pending = begin(db, &replacement, 1).await?.ok_or("second post")?;
    let tx = transaction(db).await?;
    cancel(&tx, FAILED_POST, "setting_off").await?;
    tx.commit().await?;
    assert!(!fail(db, &replacement, Failure::Rejected, None).await?);
    assert!(
        fail_started(
            db,
            pending,
            Failure::Uncertain,
            Some(Duration::from_secs(2))
        )
        .await?
    );
    let observed = inspect(db, FAILED_POST)
        .await?
        .ok_or("cancelled notification")?;
    for (path, expected) in [
        ("/status", "CANCELLED"),
        ("/lastError", "delivery_uncertain"),
        ("/parts/0/status", "DELIVERED"),
        ("/parts/0/deliveredMessageId", "first-receipt"),
        ("/parts/1/status", "CANCELLED"),
        ("/parts/2/status", "CANCELLED"),
    ] {
        assert_eq!(
            observed.pointer(path).and_then(serde_json::Value::as_str),
            Some(expected)
        );
    }
    assert!(
        observed
            .get("claimExpiresAt")
            .is_some_and(serde_json::Value::is_null)
    );
    assert!(!retry(db, FAILED_POST).await?);
    Ok(())
}

pub(super) async fn setting_change(
    db: &mut Client,
    peer: &mut Client,
    initial: &str,
) -> TestResult {
    let raw = body("notification-store-contract-settings", initial);
    assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::Accepted);
    let disable = transaction(peer).await?;
    disable
        .execute(
            "UPDATE discord_notification_settings SET enabled=false,generation=generation+1
         WHERE kind='analysis_completed'",
            &[],
        )
        .await?;
    assert_eq!(
        cancellation(&disable, SETTINGS).await?.as_deref(),
        Some("setting_off")
    );
    cancel(&disable, SETTINGS, "setting_off").await?;
    disable.commit().await?;
    let enable = transaction(peer).await?;
    enable
        .execute(
            "UPDATE discord_notification_settings SET enabled=true,generation=generation+1
         WHERE kind='analysis_completed'",
            &[],
        )
        .await?;
    enable.commit().await?;
    let old_data = body("notification-store-before-commit", initial);
    let stale = receive(db, old_data.as_bytes(), true).await?;
    let reason = inspect(db, BEFORE).await?.ok_or("missing late receipt")?;
    let retryable = retry(db, SETTINGS).await?;
    let duplicate = receive(db, raw.as_bytes(), false).await?;
    let cancelled = status(db, SETTINGS).await?;
    let restore = transaction(peer).await?;
    restore
        .execute(
            "UPDATE discord_notification_settings SET enabled=true,generation=$1::text::bigint
         WHERE kind='analysis_completed'",
            &[&initial],
        )
        .await?;
    restore.commit().await?;
    assert_eq!(stale, Receipt::Cancelled);
    assert_eq!(
        reason
            .get("cancelReason")
            .and_then(serde_json::Value::as_str),
        Some("stale_generation")
    );
    assert_eq!(duplicate, Receipt::Duplicate);
    assert_eq!(cancelled, "CANCELLED");
    assert!(!retryable);
    Ok(())
}
