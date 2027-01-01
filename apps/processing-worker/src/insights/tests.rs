#![expect(
    clippy::panic_in_result_fn,
    reason = "assertions identify failed contracts separately from fixture setup errors"
)]

use serde_json::{Value, json};
use std::net::Ipv4Addr;
use tokio::net::TcpListener;
use tokio_postgres::Client;
use uuid::Uuid;

use super::{
    material::fixture::{self, TestResult},
    provider::tests::{exchange, http},
    *,
};

mod handover;
mod recovery;
mod reservations;
mod retention;
mod settlement;

const ONE: i64 = 140_000;
const BATCH: i64 = 16 * ONE;
const ACTUAL: i64 = 39_000;

#[tokio::test]
async fn an_interrupted_scan_does_not_stop_recovery() {
    let interrupted =
        supervise(async { std::panic::resume_unwind(Box::new("interrupted operation")) }).await;
    assert!(matches!(interrupted, Err(Error::Interrupted)));
    assert!(matches!(supervise(async { Ok(true) }).await, Ok(true)));
}

#[tokio::test]
async fn late_commit_cannot_authorize_a_send() {
    time::pause();
    let delayed = confirmed_in_time(async {
        time::advance(Duration::from_secs(181)).await;
        Ok(true)
    })
    .await;
    assert!(
        matches!(delayed, Err(Error::Deadline)),
        "a delayed acknowledgement must not outlive the sending lease"
    );
}

#[tokio::test]
#[ignore = "requires explicitly isolated ANALYSIS_CONTROL_SMOKE_DATABASE_URL"]
async fn real_postgres_books_and_settles() -> TestResult {
    if std::env::var("ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED").as_deref() != Ok("true") {
        return Err("requires isolated database".into());
    }
    let database = std::env::var("ANALYSIS_CONTROL_SMOKE_DATABASE_URL")?;
    let mut client = crate::identity::fixtures::connect(&database).await?;
    if !store::installed(&client).await? {
        assert!(
            matches!(store::scan(&mut client, ONE).await?, Next::Idle),
            "pre-ledger runtime must be idle"
        );
        return Ok(());
    }
    let (title, artifact) = fixture::publish(&mut client, &database).await?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let provider = Provider::for_test(listener.local_addr()?).ok_or("loopback required")?;
    let (_running, stop) = watch::channel(false);
    let context = Context {
        database: &database,
        listener,
        provider,
        stop,
        title,
        artifact,
    };
    context.setup(&client).await?;
    // The control fixture publishes a compatible artifact, while a clean database
    // can still be awaiting its first promotion. Restore the shared singleton.
    let prior = client
        .query_one(
            "SELECT algorithm_version,artifact_schema_version,validation_contract_id
         FROM series_analysis_release_state WHERE singleton_key='current'",
            &[],
        )
        .await?;
    client
        .execute(
            "UPDATE series_analysis_release_state SET
            algorithm_version=s.algorithm_version,artifact_schema_version=s.artifact_schema_version,
            validation_contract_id=s.validation_contract_id
         FROM series_analysis_title_states s WHERE singleton_key='current' AND s.game_title_id=$1",
            &[&title],
        )
        .await?;
    let result = async {
        context.verify_timeouts(&mut client).await?;
        context.verify_coalescing(&mut client).await?;
        context.verify_admission(&mut client).await?;
        context.verify_delivery(&mut client).await?;
        context.verify_recovery(&mut client).await?;
        handover::verify(&context, &mut client).await?;
        settlement::verify(&context, &mut client).await?;
        retention::verify(&context, &mut client).await
    }
    .await;
    client.execute(
        "UPDATE series_analysis_release_state SET algorithm_version=$1, artifact_schema_version=$2,
            validation_contract_id=$3 WHERE singleton_key='current'",
        &[&prior.try_get::<_,String>(0)?,&prior.try_get::<_,i32>(1)?,&prior.try_get::<_,Option<String>>(2)?],
    ).await?;
    client
        .execute(
            "DELETE FROM matches WHERE game_title_id=$1 AND match_no_in_event>1",
            &[&title],
        )
        .await?;
    fixture::cleanup(&client).await?;
    result
}

/// Model a rolling deployment before promotion, both with a pending request and
/// with a funded batch. Restore the active generation before checking the result.
async fn assert_standby(client: &mut Client) -> TestResult {
    let algorithm: String = client.query_one(
        "SELECT algorithm_version FROM series_analysis_release_state WHERE singleton_key='current'",
        &[],
    ).await?.try_get(0)?;
    client
        .execute(
            "UPDATE series_analysis_release_state SET algorithm_version='series-analysis-v1'
         WHERE singleton_key='current'",
            &[],
        )
        .await?;
    let scan = store::scan(client, ONE).await;
    client.execute(
        "UPDATE series_analysis_release_state SET algorithm_version=$1 WHERE singleton_key='current'",
        &[&algorithm],
    ).await?;
    assert!(matches!(scan?, Next::Idle), "candidate must not take work");
    Ok(())
}

// Only commit once a Worker holds the writer gate and is waiting on this API
// transaction. Its blocked statement cannot see the new request at READ COMMITTED.
async fn commit_during_admission(intake: tokio_postgres::Transaction<'_>) -> TestResult {
    time::timeout(Duration::from_secs(15), async {
        loop {
            let blocked: bool = intake
                .query_one(
                    "SELECT EXISTS (SELECT 1 FROM pg_locks
                     WHERE locktype='advisory' AND classid=19790514 AND objid=2 AND granted
                       AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))",
                    &[],
                )
                .await?
                .try_get(0)?;
            if blocked {
                return intake.commit().await;
            }
            tokio::task::yield_now().await;
        }
    })
    .await??;
    Ok(())
}

struct Context<'a> {
    database: &'a str,
    provider: Provider,
    listener: TcpListener,
    stop: watch::Receiver<bool>,
    title: Uuid,
    artifact: Uuid,
}

impl Context<'_> {
    async fn setup(&self, client: &Client) -> TestResult {
        client.execute(
            "INSERT INTO series_insight_controls(game_title_id,config_key,changed_by,enabled,manual_enabled,ocr_enabled)
             SELECT $1,$2,id,true,true,true FROM momo_login_accounts WHERE legacy_id='account_ponta'",
            &[&self.title, &momo_analysis_core::insight::VERSION]).await?;
        Ok(())
    }

    async fn submit(&self, client: &Client, mode: &str, max: i64) -> TestResult<Uuid> {
        Ok(client.query_one(
            "INSERT INTO series_insight_requests(id,game_title_id,requested_by,operation,
                idempotency_key_hash,request_hash,input_revision,max_targets,max_micros,status,artifact_id)
             SELECT gen_random_uuid(),s.game_title_id,c.changed_by,$2,gen_random_uuid()::text,
                'fixture',s.input_revision,16,$3,'ready',s.current_artifact_id
             FROM series_analysis_title_states s JOIN series_insight_controls c USING(game_title_id)
             WHERE s.game_title_id=$1 RETURNING id",&[&self.title,&mode,&max]
        ).await?.try_get(0)?)
    }

    async fn limit(client: &Client, amount: i64) -> TestResult {
        client
            .execute(
                "INSERT INTO series_insight_budgets(month,limit_micros)
             VALUES(date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')::date,$1)
             ON CONFLICT (month) DO UPDATE SET limit_micros=excluded.limit_micros",
                &[&amount],
            )
            .await?;
        Ok(())
    }

    async fn funds(client: &Client) -> TestResult<(i64, i64)> {
        let row = client
            .query_one(
                "SELECT reserved_micros,spent_micros FROM series_insight_budgets
             WHERE month=date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')::date",
                &[],
            )
            .await?;
        Ok((row.try_get(0)?, row.try_get(1)?))
    }

    async fn tick(&self) -> TestResult<bool> {
        Ok(step(
            self.database,
            &self.provider,
            &self.stop,
            &mut material::Pending::default(),
        )
        .await?)
    }

    async fn verify_admission(&self, client: &mut Client) -> TestResult {
        Self::limit(client, BATCH - 1).await?;
        let insufficient = self.submit(client, "fill", BATCH).await?;
        assert!(
            matches!(store::scan(client, ONE).await?, Next::Progress),
            "with no existing readings, reject before expensive pricing"
        );
        let row=client.query_one(
            "SELECT b.status,b.required_micros,b.available_micros FROM series_insight_requests r
             JOIN series_insight_batches b ON b.id=r.batch_id WHERE r.id=$1", &[&insufficient]).await?;
        assert_eq!(row.try_get::<_, String>(0)?, "insufficient");
        assert_eq!(
            (row.try_get::<_, i64>(1)?, row.try_get::<_, i64>(2)?),
            (BATCH, BATCH - 1)
        );
        Self::limit(client, BATCH).await?;
        assert!(
            !self.tick().await?,
            "raising the limit must not restart a rejected batch"
        );
        assert_eq!(Self::funds(client).await?, (0, 0));

        let small = self.submit(client, "fill", BATCH - 1).await?;
        self.tick().await?;
        let status = client
            .query_one(
                "SELECT status FROM series_insight_requests WHERE id=$1",
                &[&small],
            )
            .await?;
        assert_eq!(status.try_get::<_, String>(0)?, "reconfirm");

        let first = self.submit(client, "fill", BATCH).await?;
        let second = self.submit(client, "fill", BATCH).await?;
        assert_standby(client).await?;
        let Next::Plan(plan) = store::scan(client, ONE).await? else {
            return Err("no work to price".into());
        };
        let mut peer = postgres::connect(self.database).await?;
        // The API locks the title before accepting another fill for the same quote.
        let mut api = postgres::connect(self.database).await?;
        let intake = api.transaction().await?;
        intake
            .query_one(
                "SELECT game_title_id FROM series_analysis_title_states
                 WHERE game_title_id=$1 FOR UPDATE",
                &[&self.title],
            )
            .await?;
        let joining = self.submit(intake.client(), "fill", BATCH).await?;
        let (left, right, committed) = tokio::join!(
            price(client, plan, &self.provider, &self.stop),
            price(&mut peer, plan, &self.provider, &self.stop),
            commit_during_admission(intake),
        );
        left?;
        right?;
        committed?;
        let counts = client
            .query_one(
                "SELECT count(DISTINCT r.id),count(DISTINCT r.batch_id),count(DISTINCT a.id)
             FROM series_insight_requests r JOIN series_insight_attempts a USING (batch_id)
             WHERE r.id IN ($1,$2,$3)",
                &[&first, &second, &joining],
            )
            .await?;
        assert_eq!(
            (
                counts.try_get::<_, i64>(0)?,
                counts.try_get::<_, i64>(1)?,
                counts.try_get::<_, i64>(2)?
            ),
            (3, 1, 16)
        );
        assert_standby(client).await?;
        assert_eq!(Self::funds(client).await?, (BATCH, 0));
        Ok(())
    }

    async fn generate(&self, output: &Value, pending: &mut material::Pending) -> TestResult {
        let reply=http(&json!({
            "model":"gpt-6.2-sol","service_tier":"default","status":"completed",
            "usage":{"input_tokens":7000,"input_tokens_details":{"cached_tokens":0,"cache_write_tokens":0},
                "output_tokens":2500,"total_tokens":9500},
            "output":[{"type":"message","role":"assistant","status":"completed",
                "content":[{"type":"output_text","text":output.to_string()}]}]
        }).to_string());
        let server = async {
            let counted = exchange(
                &self.listener,
                "/input_tokens",
                &http(r#"{"input_tokens":7000}"#),
            )
            .await?;
            let body = exchange(&self.listener, "", &reply).await?;
            assert_eq!(body.get("input"), counted.get("input"));
            assert_eq!(body.get("store"), Some(&Value::Bool(false)));
            TestResult::Ok(())
        };
        time::timeout(Duration::from_secs(15), async {
            let (progress, response) = tokio::join!(
                step(self.database, &self.provider, &self.stop, pending),
                server
            );
            assert!(progress?, "one task delivered");
            response
        })
        .await??;
        Ok(())
    }

    async fn verify_delivery(&self, client: &mut Client) -> TestResult {
        let valid = json!({"ref":"H5","presentation":"single"});
        let mut pending = material::Pending::default();
        for _ in 0..16 {
            self.generate(&valid, &mut pending).await?;
        }
        assert!(!self.tick().await?, "no implicit second run");
        assert_eq!(Self::funds(client).await?, (0, 16 * ACTUAL));
        let published = client
            .query_one(
                "SELECT count(*) FROM series_insight_readings WHERE artifact_id=$1 AND
             reading->'answer'->>'status'='hold' AND jsonb_array_length(reading->'citations')>0",
                &[&self.artifact],
            )
            .await?;
        assert_eq!(published.try_get::<_, i64>(0)?, 16);
        let duplicate = self.submit(client, "fill", 0).await?;
        self.tick().await?;
        let no_op = client
            .query_one(
                "SELECT b.target_count FROM series_insight_batches b JOIN series_insight_requests r
             ON r.batch_id=b.id WHERE r.id=$1 AND b.status='succeeded'",
                &[&duplicate],
            )
            .await?;
        assert_eq!(no_op.try_get::<_, i32>(0)?, 0);

        // The same remaining budget permits the zero-target fill above but
        // cannot fund a fresh rebuild, even with every old reading present.
        let rebuild = self.submit(client, "rebuild", BATCH).await?;
        assert!(matches!(store::scan(client, ONE).await?, Next::Progress));
        let refusal = client
            .query_one(
                "SELECT b.required_micros FROM series_insight_requests r
             JOIN series_insight_batches b ON b.id=r.batch_id
             WHERE r.id=$1 AND b.status='insufficient'",
                &[&rebuild],
            )
            .await?;
        assert_eq!(refusal.try_get::<_, i64>(0)?, BATCH);
        assert_eq!(Self::funds(client).await?, (0, 16 * ACTUAL));

        Self::limit(client, 20_000_000).await?;
        self.submit(client, "rebuild", BATCH).await?;
        self.tick().await?;
        self.generate(&json!({"answer":{}}), &mut pending).await?;
        assert_eq!(Self::funds(client).await?, (15 * ONE, 17 * ACTUAL));
        let outcomes = client
            .query_one(
                "SELECT count(*) FILTER (WHERE status='failed'),
             (SELECT count(*) FROM series_insight_readings WHERE artifact_id=$1)
             FROM series_insight_attempts WHERE artifact_id=$1",
                &[&self.artifact],
            )
            .await?;
        assert_eq!(
            (
                outcomes.try_get::<_, i64>(0)?,
                outcomes.try_get::<_, i64>(1)?
            ),
            (1, 16)
        );
        Ok(())
    }
}
