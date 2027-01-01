use super::*;

#[expect(
    clippy::multiple_inherent_impl,
    reason = "exercise mixed OCR and manual intents independently from transport"
)]
impl Context<'_> {
    // Expire only the in-memory deadline. The PostgreSQL clock and the
    // durable ownership token are still current, so recovery can be immediate.
    pub(super) async fn verify_timeouts(&self, client: &mut Client) -> TestResult {
        let request = self.submit(client, "fill", BATCH).await?;
        let Next::Plan(plan) = store::scan(client, ONE).await? else {
            return Err("missing pricing candidate".into());
        };
        time::pause();
        let (priced, ()) = tokio::join!(biased;
            price(client, plan, &self.provider, &self.stop),
            expire_materialization(),
        );
        priced?;
        let row = client
            .query_one(
                "SELECT reason_code FROM series_insight_requests WHERE id=$1 AND status='failed'",
                &[&request],
            )
            .await?;
        assert_eq!(row.try_get::<_, String>(0)?, "estimate_timeout");
        assert!(!self.tick().await?, "do not keep pricing the same request");

        self.submit(client, "fill", BATCH).await?;
        assert!(self.tick().await?, "a new request can proceed");
        let Next::Deliver(lease) = store::scan(client, ONE).await? else {
            return Err("missing delivery candidate".into());
        };
        let worker = postgres::connect(self.database).await?;
        let mut pending = material::Pending::default();
        time::pause();
        let (result, ()) = tokio::join!(biased;
            preflight(self.database, &self.provider, &self.stop, worker, &lease, &mut pending),
            expire_materialization(),
        );
        assert!(result?.is_none(), "no count or delivery");
        assert_eq!(Self::funds(client).await?, (0, 0));
        assert!(!self.tick().await?, "no automatic retry");
        Ok(())
    }

    // The administrator may already be waiting for analysis when another result is
    // confirmed. Both reservations turn ready on the very same publication.
    pub(super) async fn verify_coalescing(&self, client: &mut Client) -> TestResult {
        for ocr_first in [false, true] {
            let ocr = if ocr_first {
                let request = self.ready_ocr(client).await?;
                self.submit(client, "rebuild", BATCH).await?;
                request
            } else {
                self.submit(client, "rebuild", BATCH).await?;
                self.ready_ocr(client).await?
            };
            assert!(self.tick().await?, "admission of the combined request");
            let mode = client.query_one(
                "SELECT mode FROM series_insight_batches WHERE artifact_id=$1 AND status='running'",
                &[&self.artifact],
            ).await?;
            assert_eq!(mode.try_get::<_, String>(0)?, "rebuild");
            let Next::Deliver(lease) = store::scan(client, ONE).await? else {
                return Err("missing merged lease".into());
            };
            assert_eq!(lease.siblings.len(), 3, "three others queued in this scope");
            assert!(
                !lease.siblings.contains(&lease.member),
                "skip the leased member"
            );
            // Interrupt the batch. Its overlapping OCR intent must not retry unsent work.
            store::cancel(client, &lease, "count_failed").await?;
            assert!(!self.tick().await?, "no second batch after an interruption");
            let reason = client.query_one(
                "SELECT reason_code FROM series_insight_requests WHERE id=$1 AND status='cancelled'",
                &[&ocr],
            ).await?;
            assert_eq!(reason.try_get::<_, String>(0)?, "covered_by_rebuild");
            assert_eq!(Self::funds(client).await?, (0, 0));
        }
        // A fresh confirmation after the rebuild is independent. It can authorize
        // a fill even if an operator's earlier estimate is now too small.
        let fresh = self.ready_ocr(client).await?;
        let small = self.submit(client, "fill", BATCH - 1).await?;
        assert!(self.tick().await?, "honour a later independent reservation");
        let statuses = client.query_one(
            "SELECT a.status, b.status FROM series_insight_requests a, series_insight_requests b
             WHERE a.id=$1 AND b.id=$2", &[&fresh, &small],
        ).await?;
        assert_eq!(statuses.try_get::<_, String>(0)?, "attached");
        assert_eq!(statuses.try_get::<_, String>(1)?, "reconfirm");
        assert_eq!(Self::funds(client).await?, (BATCH, 0));
        let Next::Deliver(lease) = store::scan(client, ONE).await? else {
            return Err("missing independent lease".into());
        };
        store::cancel(client, &lease, "count_failed").await?;
        Ok(())
    }

    async fn ready_ocr(&self, client: &Client) -> TestResult<Uuid> {
        let request: Uuid = client.query_one(
            "INSERT INTO series_analysis_job_requests
               (id,legacy_id,game_title_id,legacy_game_title_id,input_revision,algorithm_version,
                artifact_schema_version,validation_contract_id,trigger,status)
             SELECT pg_temp.fixture_uuid('series_analysis_job_requests', k.id), k.id, s.game_title_id,
                g.legacy_id,s.input_revision,s.algorithm_version,s.artifact_schema_version,
                s.validation_contract_id,'match_mutation','pending'
             FROM series_analysis_title_states s JOIN game_titles g ON g.id=s.game_title_id
             CROSS JOIN (SELECT gen_random_uuid()::text AS id) k
             WHERE s.game_title_id=$1 RETURNING id", &[&self.title],
        ).await?.try_get(0)?;
        let reservation: Uuid = client
            .query_one(
                "INSERT INTO series_insight_requests(id,game_title_id,requested_by,operation,
                idempotency_key_hash,request_hash,input_revision,analysis_request_id)
             SELECT gen_random_uuid(),r.game_title_id,c.changed_by,'ocr',gen_random_uuid()::text,
                'fixture',r.input_revision,r.id FROM series_analysis_job_requests r
             JOIN series_insight_controls c USING (game_title_id) WHERE r.id=$1 RETURNING id",
                &[&request],
            )
            .await?
            .try_get(0)?;
        client
            .execute(
                "UPDATE series_insight_requests SET status='ready',artifact_id=$2 WHERE id=$1",
                &[&reservation, &self.artifact],
            )
            .await?;
        // The simulated publication also consumes the analysis request. Otherwise a
        // later real publication schedules a spurious follow-up for this fixture.
        client
            .execute(
                "UPDATE series_analysis_job_requests SET status='fulfilled',fulfilled_at=now() WHERE id=$1",
                &[&request],
            )
            .await?;
        Ok(reservation)
    }
}

async fn expire_materialization() {
    time::advance(Duration::from_secs(91)).await;
    time::resume();
}
