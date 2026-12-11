use super::*;

pub(super) async fn unsupported_version(db: &mut Client) -> TestResult {
    // Analysis v2 is not part of the saved wire contract even though OCR supports that number.
    db.execute(
        "UPDATE discord_notifications SET schema_version = 2 WHERE id = $1",
        &[&ID],
    )
    .await?;
    assert!(next_due(db, &[], CLAIM_BUDGET, true).await?.is_none());
    assert!(
        claim(
            db,
            NotificationKind::AnalysisCompleted,
            &[],
            CLAIM_BUDGET,
            true
        )
        .await?
        .is_none()
    );
    db.execute(
        "UPDATE discord_notifications SET status = 'FAILED' WHERE id = $1",
        &[&ID],
    )
    .await?;
    let state = inspect(db, ID)
        .await?
        .ok_or("missing unsupported notification")?;
    assert_eq!(
        state.get("retryable"),
        Some(&serde_json::Value::Bool(false))
    );
    assert!(!retry(db, ID).await?);
    db.execute(
        "UPDATE discord_notifications SET schema_version = 1, status = 'PENDING' WHERE id = $1",
        &[&ID],
    )
    .await?;
    Ok(())
}

pub(super) async fn reclaim_unstarted(db: &mut Client, first: Claim) -> TestResult<Claim> {
    let fresh = db
        .query_one(
            "SELECT claim_expires_at BETWEEN updated_at + interval '59 seconds'
                                         AND updated_at + interval '61 seconds'
             FROM discord_notifications WHERE id = $1",
            &[&first.id],
        )
        .await?;
    assert!(fresh.try_get::<_, bool>(0)?);
    assert!(defer_unstarted(db, &first, Duration::from_secs(8)).await?);
    assert!(!defer_unstarted(db, &first, Duration::ZERO).await?);
    let due = next_due(db, &[], 512 * 1024, true)
        .await?
        .ok_or("missing deferral")?;
    assert!(due > Duration::ZERO && due <= Duration::from_secs(8));
    db.execute(
        "UPDATE discord_notifications SET next_attempt_at = clock_timestamp() WHERE id = $1",
        &[&first.id],
    )
    .await?;
    let second = take(db).await?;
    assert_eq!(second.id, first.id);
    assert_eq!(second.attempt_count, 1);
    Ok(second)
}

pub(super) async fn seed_draft(db: &Client) -> TestResult {
    let count = db
        .execute(
            "INSERT INTO match_drafts(legacy_id, id, status, created_by_account_id)
             SELECT $1, gen_random_uuid(), 'draft_ready', id
             FROM momo_login_accounts ORDER BY id LIMIT 1",
            &[&DRAFT],
        )
        .await?;
    assert_eq!(count, 1);
    Ok(())
}

pub(super) async fn enqueue_ocr(db: &mut Client, suffix: &str) -> TestResult {
    let generation = recovery::generation(db, "ocr_completed").await?;
    let raw = include_str!("../../../../testdata/ocr-submission-v2.json")
        .replace("000000000024", suffix)
        .replace("match-draft-24", DRAFT)
        .replace("9007199254740993", &generation);
    assert_eq!(receive(db, raw.as_bytes(), true).await?, Receipt::Accepted);
    Ok(())
}

pub(super) async fn oversized_fairness(db: &mut Client, running: &Claim) -> TestResult<Claim> {
    seed_draft(db).await?;
    enqueue_ocr(db, "000000000026").await?;
    db.execute(
        "UPDATE discord_notifications SET next_attempt_at = clock_timestamp() - interval '1 day'
         WHERE id = $1",
        &[&SMALL],
    )
    .await?;
    let oldest_small = claim(db, NotificationKind::AnalysisCompleted, &[], 2048, true)
        .await?
        .ok_or("the oldest fitting row should run before a later oversized preferred row")?;
    assert_eq!(oldest_small.id, SMALL);
    assert!(defer_unstarted(db, &oldest_small, Duration::from_secs(8)).await?);
    let active = std::slice::from_ref(&running.id);
    let due = next_due(db, active, 2048, false)
        .await?
        .ok_or("fitting OCR deadline")?;
    assert!(due > Duration::ZERO && due <= Duration::from_secs(8));
    assert!(
        claim(db, NotificationKind::OcrCompleted, active, 2048, false)
            .await?
            .is_none()
    );
    db.execute(
        "UPDATE discord_notifications SET next_attempt_at = clock_timestamp() WHERE id = $1",
        &[&SMALL],
    )
    .await?;
    let ocr = claim(db, NotificationKind::AnalysisCompleted, active, 2048, false)
        .await?
        .ok_or("small opposite kind should be admitted")?;
    assert_eq!(ocr.id, SMALL);
    assert!(fail(db, running, Failure::Rejected, None).await?);
    enqueue_ocr(db, "000000000027").await?;
    let still_running = std::slice::from_ref(&ocr.id);
    assert!(
        claim(
            db,
            NotificationKind::OcrCompleted,
            still_running,
            2048,
            false
        )
        .await?
        .is_none()
    );
    assert!(next_due(db, still_running, 2048, false).await?.is_none());
    assert!(fail(db, &ocr, Failure::Rejected, None).await?);
    let oldest = claim(db, NotificationKind::OcrCompleted, &[], 2048, true)
        .await?
        .ok_or("the empty slot belongs to the older large row")?;
    assert_eq!(oldest.id, RETAINED);
    db.execute("DELETE FROM match_drafts WHERE legacy_id = $1", &[&DRAFT])
        .await?;
    Ok(oldest)
}

pub(super) async fn invalid_saved_context(db: &mut Client) -> TestResult {
    assert!(retry(db, ACTIVE).await?);
    let held = take(db).await?;
    assert_eq!(held.id, ACTIVE);
    let mut frozen = context();
    frozen.web_origin.push('?');
    assert!(plan(db, &held, 1, 1, &frozen).await?);
    assert!(defer_unstarted(db, &held, Duration::ZERO).await?);
    db.execute(
        r#"UPDATE discord_notifications SET delivery_context = delivery_context || '{"channelId":"not-a-channel"}'::jsonb
           WHERE id = $1"#,
        &[&ACTIVE],
    ).await?;
    assert!(
        claim(
            db,
            NotificationKind::AnalysisCompleted,
            &[],
            512 * 1024,
            true
        )
        .await?
        .is_none()
    );
    assert_eq!(status(db, ACTIVE).await?, "FAILED");
    assert!(retry(db, ACTIVE).await?);
    db.execute(
        "UPDATE discord_notifications SET part_count = 0, renderer_version = NULL WHERE id = $1",
        &[&ACTIVE],
    )
    .await?;
    assert!(
        claim(
            db,
            NotificationKind::AnalysisCompleted,
            &[],
            512 * 1024,
            true
        )
        .await?
        .is_none()
    );
    assert_eq!(status(db, ACTIVE).await?, "FAILED");
    Ok(())
}
