use super::*;
use crate::{
    notifications::NotificationSink,
    series_analysis::{
        config::AnalysisConsumerConfig,
        control::{
            AttemptFailure, PublicationResult, claim_job, finish_failure,
            lifecycle::finish_terminal_failure, retry_transient_failure, supersede,
        },
    },
};
use uuid::Uuid;

#[tokio::test]
#[ignore = "requires explicitly isolated ANALYSIS_CONTROL_SMOKE_DATABASE_URL"]
async fn real_postgres_resolves_insights_at_terminal_analysis_only() -> SmokeResult {
    if std::env::var("ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED").as_deref() != Ok("true") {
        return Err("explicit isolated fixture is required".into());
    }
    let database_url = std::env::var("ANALYSIS_CONTROL_SMOKE_DATABASE_URL")?;
    let mut client = crate::identity::fixtures::connect(&database_url).await?;
    let peer = crate::identity::fixtures::connect(&database_url).await?;
    cleanup(&client).await?;
    prepare_owned_attempt(&client).await?;
    let directory = TempDir::new()?;
    let config =
        notifications::config(&database_url, NotificationSink::default(), directory.path())?;
    let metrics = AttemptMetrics::default();
    let failure = AttemptFailure::failed(SafeFailureCode::CalculationFailed);
    let first = claim(OLD_ATTEMPT_ID, 1, OLD_FENCE)?;
    let ledger = enable_if_installed(&client).await?;
    let initial = reserve(&client, &first, ledger, false).await?;
    let _retry = retry_transient_failure(&mut client, &first, &config, &metrics).await?;
    initial.check(&peer, "pending", "waiting", None).await?;
    let retry = claim_queued(&mut client, &config).await?;
    advance_revision(&client).await?;
    let _replaced = supersede(&mut client, &retry, &config, &metrics).await?;
    initial.check(&peer, "pending", "waiting", None).await?;

    // The newer input is published once, even though the original reservation was for
    // an earlier revision. A rolled-back failure cannot consume it or leave an event.
    let current = claim_queued(&mut client, &config).await?;
    assert_eq!(current.input_revision, 2);
    let joined = reserve(&client, &current, ledger, false).await?;
    let tx = client.transaction().await?;
    lock_owned(&tx, &current, &config.worker_id).await?;
    finish_terminal_failure(
        &tx,
        &current,
        failure,
        &metrics,
        &mut TransactionEffects::empty(),
    )
    .await?;
    initial.check(&peer, "assigned", "waiting", None).await?;
    tx.rollback().await?;
    assert_eq!(
        notifications::publish(&mut client, &config, &current).await?,
        PublicationResult::Published
    );
    let published = artifact_id_for_attempt(&current.attempt_id);
    initial
        .check(&peer, "fulfilled", "ready", Some(&published))
        .await?;
    joined
        .check(&peer, "fulfilled", "ready", Some(&published))
        .await?;

    let reused = notifications::next_job(&client, &current, "insight-reuse").await?;
    let same = reserve(&client, &reused, ledger, false).await?;
    assert_eq!(
        notifications::publish(&mut client, &config, &reused).await?,
        PublicationResult::Reused
    );
    same.check(&peer, "fulfilled", "ready", Some(&published))
        .await?;

    let failed = notifications::next_job(&client, &reused, "insight-fail").await?;
    let terminal = reserve(&client, &failed, ledger, false).await?;
    // One more OCR intent has not been assigned, and the administrator is already
    // waiting for the newer input. Neither can be failed by the older attempt.
    advance_revision(&client).await?;
    let pending = reserve(&client, &failed, ledger, true).await?;
    let _failed = finish_failure(&mut client, &failed, &config, failure, &metrics).await?;
    terminal.check(&peer, "fulfilled", "failed", None).await?;
    pending.check(&peer, "pending", "waiting", None).await?;
    let follow_up = claim_queued(&mut client, &config).await?;
    assert_eq!(
        notifications::publish(&mut client, &config, &follow_up).await?,
        PublicationResult::Published
    );
    drop(config);
    let next = artifact_id_for_attempt(&follow_up.attempt_id);
    pending
        .check(&peer, "fulfilled", "ready", Some(&next))
        .await?;
    terminal.check(&peer, "fulfilled", "failed", None).await?;
    initial
        .check(&peer, "fulfilled", "ready", Some(&published))
        .await?;
    cleanup(&client).await
}

async fn enable_if_installed(client: &Client) -> SmokeResult<bool> {
    let installed: bool = client
        .query_one(
            "SELECT to_regclass('public.series_insight_requests') IS NOT NULL",
            &[],
        )
        .await?
        .try_get(0)?;
    if installed {
        client.execute(
            "INSERT INTO series_insight_controls(game_title_id, config_key, changed_by, ocr_enabled, manual_enabled)
             VALUES (pg_temp.fixture_uuid('game_titles', $1), 'fixture',
                     pg_temp.fixture_uuid('momo_login_accounts', 'account_ponta'), true, true)",
            &[&TITLE_ID],
        ).await?;
    }
    Ok(installed)
}

struct Reservation {
    source: Uuid,
    ledger: bool,
}

async fn reserve(
    client: &Client,
    claim: &ClaimedJob,
    ledger: bool,
    pending: bool,
) -> SmokeResult<Reservation> {
    // Reservation history survives title and job cleanup. Each run needs a new source.
    let source: Uuid = client.query_one(
        "INSERT INTO series_analysis_job_requests
           (id, legacy_id, game_title_id, legacy_game_title_id, input_revision, algorithm_version,
            artifact_schema_version, validation_contract_id, trigger, status, assigned_job_id,
            assigned_attempt_id, legacy_assigned_attempt_id)
         SELECT pg_temp.fixture_uuid('series_analysis_job_requests', key), key, j.game_title_id,
                $1, j.input_revision, j.algorithm_version, j.artifact_schema_version,
                j.validation_contract_id, 'match_mutation', CASE WHEN $3 THEN 'pending' ELSE 'assigned' END,
                j.id, CASE WHEN NOT $3 THEN j.lease_attempt_id END,
                CASE WHEN NOT $3 THEN j.legacy_lease_attempt_id END
         FROM series_analysis_jobs j CROSS JOIN (SELECT gen_random_uuid()::text AS key) k
         WHERE j.legacy_id = $2 RETURNING id",
        &[&TITLE_ID, &claim.job_id, &pending],
    ).await?.try_get(0)?;
    if ledger {
        client
            .execute(
                "INSERT INTO series_insight_requests
               (id, game_title_id, requested_by, operation, idempotency_key_hash, request_hash,
                analysis_request_id, input_revision, max_targets, max_micros)
             SELECT gen_random_uuid(), r.game_title_id, c.changed_by, op, gen_random_uuid()::text,
                    r.id::text, CASE WHEN op = 'ocr' THEN r.id END,
                    CASE WHEN op = 'ocr' THEN r.input_revision ELSE s.input_revision END, 4, 100
             FROM series_analysis_job_requests r
             JOIN series_analysis_title_states s USING (game_title_id)
             JOIN series_insight_controls c USING (game_title_id)
             CROSS JOIN (VALUES ('ocr'),('fill')) operations(op)
             WHERE r.id = $1",
                &[&source],
            )
            .await?;
    }
    Ok(Reservation { source, ledger })
}

impl Reservation {
    async fn check(
        &self,
        client: &Client,
        request_status: &str,
        status: &str,
        artifact: Option<&str>,
    ) -> SmokeResult {
        // A pre-ledger database must still complete every ordinary analysis transition.
        let row = client
            .query_one(
                "SELECT status FROM series_analysis_job_requests WHERE id = $1",
                &[&self.source],
            )
            .await?;
        assert_eq!(row.try_get::<_, String>(0)?, request_status);
        if self.ledger {
            let rows = client
                .query(
                    "SELECT i.status, i.reason_code, a.legacy_id,
                        ARRAY(SELECT code FROM series_insight_events WHERE request_id = i.id)
                 FROM series_insight_requests i
                 LEFT JOIN series_analysis_artifact_identities a ON a.id = i.artifact_id
                 WHERE i.request_hash = $1::uuid::text",
                    &[&self.source],
                )
                .await?;
            assert_eq!(rows.len(), 2, "one OCR and one manual reservation");
            for row in rows {
                assert_eq!(row.try_get::<_, String>(0)?, status);
                assert_eq!(
                    row.try_get::<_, Option<String>>(1)?.as_deref(),
                    (status == "failed").then_some("analysis_failed")
                );
                assert_eq!(row.try_get::<_, Option<String>>(2)?.as_deref(), artifact);
                let events = row.try_get::<_, Vec<String>>(3)?;
                let expected: Vec<_> = (status != "waiting")
                    .then(|| format!("analysis_{status}"))
                    .into_iter()
                    .collect();
                assert_eq!(events, expected);
            }
        }
        Ok(())
    }
}

async fn advance_revision(client: &Client) -> SmokeResult {
    client.execute(
        "UPDATE series_analysis_title_states SET input_revision = input_revision + 1, pending_work = true
         WHERE game_title_id = pg_temp.fixture_uuid('game_titles', $1)",
        &[&TITLE_ID],
    ).await?;
    Ok(())
}

async fn claim_queued(
    client: &mut Client,
    config: &AnalysisConsumerConfig,
) -> SmokeResult<ClaimedJob> {
    let job: String = client
        .query_one(
            "UPDATE series_analysis_jobs SET available_at = clock_timestamp()
         WHERE game_title_id = pg_temp.fixture_uuid('game_titles', $1) AND status = 'queued'
         RETURNING legacy_id",
            &[&TITLE_ID],
        )
        .await?
        .try_get(0)?;
    let ClaimResult::Claimed(next) = claim_job(client, &job, config).await?.value else {
        return Err("queued analysis was not claimed".into());
    };
    Ok(next)
}

async fn cleanup(client: &Client) -> SmokeResult {
    client
        .execute(
            "DELETE FROM series_analysis_job_requests WHERE legacy_game_title_id = $1",
            &[&TITLE_ID],
        )
        .await?;
    cleanup_database(client).await
}
