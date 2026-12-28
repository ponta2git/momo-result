use super::*;

pub(super) async fn labels(client: &mut Client, lease: &Lease) -> TestResult<material::Labels> {
    Ok(material::Pending::default()
        .take(
            client,
            lease.batch,
            lease.artifact,
            &lease.scope,
            lease.member,
            &lease.siblings,
        )
        .await?
        .labels)
}

#[expect(
    clippy::multiple_inherent_impl,
    reason = "separate the recovery scenarios from the HTTP fixture"
)]
impl Context<'_> {
    pub(super) async fn verify_recovery(&self, client: &mut Client) -> TestResult {
        // A process disappeared with a pre-send lease. The replacement can be charged exactly once.
        let expired:Uuid=client.query_one(
            "UPDATE series_insight_attempts SET status='leased',lease_id=gen_random_uuid(),
               lease_until=clock_timestamp()-interval '1 second'
             WHERE id=(SELECT id FROM series_insight_attempts WHERE artifact_id=$1 AND status='queued'
               ORDER BY scope_key,member_id LIMIT 1) RETURNING id",&[&self.artifact]
        ).await?.try_get(0)?;
        let Next::Deliver(lease) = store::scan(client, ONE).await? else {
            return Err("lease not reclaimed".into());
        };
        assert_eq!(lease.attempt, expired);
        let mut peer = postgres::connect(self.database).await?;
        assert!(
            matches!(store::scan(&mut peer, ONE).await?, Next::Idle),
            "second worker must not send"
        );
        let original = labels(client, &lease).await?;
        // Simulate a crash after the send fence using a short DB-clock lease.
        client.execute(
            "UPDATE series_insight_attempts SET status='sending',lease_until=clock_timestamp()+interval '50 milliseconds'
             WHERE id=$1 AND lease_id=$2",&[&lease.attempt,&lease.token]
        ).await?;
        time::sleep(Duration::from_millis(75)).await;
        store::scan(&mut peer, ONE).await?;
        store::finish(
            client,
            &lease,
            &original,
            &Receipt::Rejected {
                charge: ACTUAL,
                code: "late",
                field: None,
            },
        )
        .await?;
        assert_eq!(Self::funds(client).await?, (ONE, 17 * ACTUAL));
        let blocked = self.submit(client, "rebuild", BATCH).await?;
        assert!(!self.tick().await?, "no replay after a crash");
        let stopped = client
            .query_one(
                "SELECT reason_code FROM series_insight_requests WHERE id=$1",
                &[&blocked],
            )
            .await?;
        assert_eq!(stopped.try_get::<_, String>(0)?, "unresolved_charge");
        client.execute(
            "INSERT INTO series_insight_settlements(attempt_id,action,basis,amount_micros,decided_by,reason_code)
             SELECT $1,'resolve','usage',$2,id,'provider_usage' FROM momo_login_accounts WHERE legacy_id='account_ponta'",
            &[&lease.attempt,&ACTUAL]
        ).await?;
        assert!(!self.tick().await?, "settlement must not queue work");
        assert_eq!(Self::funds(client).await?, (0, 18 * ACTUAL));

        self.rollover(client, false).await?;
        self.rollover(client, true).await?;
        self.revoke(client).await?;
        self.unknown(client).await?;
        self.check_map_fences(client).await
    }

    async fn check_map_fences(&self, client: &mut Client) -> TestResult {
        for after_send in [false, true] {
            self.submit(client, "rebuild", BATCH).await?;
            self.tick().await?;
            let Next::Deliver(lease) = store::scan(client, ONE).await? else {
                return Err("missing lease for map change".into());
            };
            assert!(
                lease.scope.starts_with("map:"),
                "first target must be a map"
            );
            let original = labels(client, &lease).await?;
            // Renaming alone does not advance the analysis revision.
            client
                .execute(
                    "UPDATE map_masters SET name = '東日本編' WHERE game_title_id=$1",
                    &[&self.title],
                )
                .await?;
            assert!(
                store::before_count(client, &lease, &original).await?,
                "same region"
            );
            if after_send {
                assert!(
                    store::begin(client, &lease, &original).await?,
                    "send authorized"
                );
            }
            client
                .execute(
                    "UPDATE map_masters SET name = '西日本編' WHERE game_title_id=$1",
                    &[&self.title],
                )
                .await?;
            if after_send {
                store::finish(
                    client,
                    &lease,
                    &original,
                    &Receipt::Accepted {
                        charge: ACTUAL,
                        reading: json!({"answer":{}, "citations":[]}),
                    },
                )
                .await?;
                let saved = client
                    .query_opt(
                        "SELECT 1 FROM series_insight_readings WHERE attempt_id=$1",
                        &[&lease.attempt],
                    )
                    .await?;
                assert!(saved.is_none(), "old map must not publish");
            } else {
                assert!(
                    !store::begin(client, &lease, &original).await?,
                    "changed map cannot send"
                );
            }
            assert_eq!(
                Self::funds(client).await?,
                (0, (20 + i64::from(after_send)) * ACTUAL)
            );
            client
                .execute(
                    "UPDATE map_masters SET name = '東日本' WHERE game_title_id=$1",
                    &[&self.title],
                )
                .await?;
        }
        Ok(())
    }

    pub(super) async fn reserve_pair(
        &self,
        client: &mut Client,
        months_ago: i32,
    ) -> TestResult<Uuid> {
        let request = self.submit(client, "rebuild", BATCH).await?;
        let tx = client.transaction().await?;
        tx.execute(
            "INSERT INTO series_insight_budgets(month)
             VALUES((date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')-make_interval(months => $1))::date)
             ON CONFLICT DO NOTHING",
            &[&months_ago],
        )
        .await?;
        let batch:Uuid=tx.query_one(
            "INSERT INTO series_insight_batches(id,game_title_id,artifact_id,config_key,mode,status,
                target_count,required_micros)
             SELECT gen_random_uuid(),game_title_id,$2,config_key,'rebuild','preparing',2,$3
             FROM series_insight_controls WHERE game_title_id=$1 RETURNING id",
            &[&self.title,&self.artifact,&(2*ONE)]
        ).await?.try_get(0)?;
        tx.execute(
            "UPDATE series_insight_requests SET batch_id=$1,status='attached' WHERE id=$2",
            &[&batch, &request],
        )
        .await?;
        tx.execute(
            "INSERT INTO series_insight_attempts(id,batch_id,game_title_id,artifact_id,scope_key,
                member_id,binding,month,max_micros)
             SELECT gen_random_uuid(),$1,game_title_id,artifact_id,scope_key,member_id,'synthetic',
                (date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')-make_interval(months => $4))::date,$3
             FROM series_insight_readings WHERE artifact_id=$2 LIMIT 2",
            &[&batch, &self.artifact, &ONE, &months_ago],
        )
        .await?;
        tx.execute(
            "UPDATE series_insight_batches SET status='running' WHERE id=$1",
            &[&batch],
        )
        .await?;
        tx.commit().await?;
        Ok(batch)
    }

    async fn rollover(&self, client: &mut Client, short: bool) -> TestResult {
        let batch = self.reserve_pair(client, 1).await?;
        let spent = 18 * ACTUAL;
        Self::limit(client, spent + 2 * ONE - i64::from(short)).await?;
        let next = store::scan(client, ONE).await?;
        if short {
            assert!(
                matches!(next, Next::Progress),
                "shortfall stops the whole remainder"
            );
            let stopped = client
                .query_one(
                    "SELECT status,available_micros FROM series_insight_batches WHERE id=$1",
                    &[&batch],
                )
                .await?;
            assert_eq!(stopped.try_get::<_, String>(0)?, "insufficient");
            assert_eq!(stopped.try_get::<_, i64>(1)?, 2 * ONE - 1);
        } else {
            let Next::Deliver(lease) = next else {
                return Err("no lease after rollover".into());
            };
            assert_eq!(Self::funds(client).await?, (2 * ONE, spent));
            store::cancel(client, &lease, "count_failed").await?;
        }
        let old=client.query_one(
            "SELECT reserved_micros FROM series_insight_budgets
             WHERE month=(date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')-interval '1 month')::date",&[]
        ).await?;
        assert_eq!(old.try_get::<_, i64>(0)?, 0);
        assert_eq!(Self::funds(client).await?, (0, spent));
        Self::limit(client, 20_000_000).await
    }

    async fn revoke(&self, client: &mut Client) -> TestResult {
        self.submit(client, "rebuild", BATCH).await?;
        self.tick().await?;
        let Next::Deliver(lease) = store::scan(client, ONE).await? else {
            return Err("no lease for pause".into());
        };
        let original = labels(client, &lease).await?;
        client
            .execute(
                "UPDATE series_insight_controls SET enabled=false WHERE game_title_id=$1",
                &[&self.title],
            )
            .await?;
        assert!(
            !store::begin(client, &lease, &original).await?,
            "pause is binding up to the fence"
        );
        assert_eq!(Self::funds(client).await?, (0, 18 * ACTUAL));
        client
            .execute(
                "UPDATE series_insight_controls SET enabled=true WHERE game_title_id=$1",
                &[&self.title],
            )
            .await?;
        self.submit(client, "rebuild", BATCH).await?;
        self.tick().await?;
        let Next::Deliver(active) = store::scan(client, ONE).await? else {
            return Err("no lease for race".into());
        };
        let active_labels = labels(client, &active).await?;
        assert!(
            store::begin(client, &active, &active_labels).await?,
            "first fence"
        );
        assert!(
            !store::begin(client, &active, &active_labels).await?,
            "repeated fence must fail"
        );
        client
            .execute(
                "UPDATE series_insight_controls SET enabled=false WHERE game_title_id=$1",
                &[&self.title],
            )
            .await?;
        store::finish(
            client,
            &active,
            &active_labels,
            &Receipt::Accepted {
                charge: ACTUAL,
                reading: json!({"answer":{},"citations":[]}),
            },
        )
        .await?;
        assert_eq!(Self::funds(client).await?, (0, 19 * ACTUAL));
        let count = client
            .query_one(
                "SELECT count(*) FROM series_insight_readings WHERE attempt_id=$1",
                &[&active.attempt],
            )
            .await?;
        assert_eq!(count.try_get::<_, i64>(0)?, 0);
        client
            .execute(
                "UPDATE series_insight_controls SET enabled=true WHERE game_title_id=$1",
                &[&self.title],
            )
            .await?;
        Ok(())
    }

    async fn unknown(&self, client: &Client) -> TestResult {
        self.submit(client, "rebuild", BATCH).await?;
        self.tick().await?;
        let waiting = self.submit(client, "rebuild", BATCH).await?;
        let disconnect = async {
            exchange(
                &self.listener,
                "/input_tokens",
                &http(r#"{"input_tokens":7000}"#),
            )
            .await?;
            exchange(&self.listener, "", "").await?;
            TestResult::Ok(())
        };
        let (worker, server) = time::timeout(Duration::from_secs(15), async {
            tokio::join!(self.tick(), disconnect)
        })
        .await?;
        worker?;
        server?;
        assert_eq!(Self::funds(client).await?, (ONE, 19 * ACTUAL));
        // The operator resolves the bill before a single subsequent worker scan.
        // Earlier requests must never become implicit retries, even for rebuilds.
        client.execute(
            "INSERT INTO series_insight_settlements(attempt_id,action,basis,amount_micros,decided_by,reason_code)
             SELECT i.id,'resolve','usage',$2,a.id,'provider_usage'
             FROM series_insight_attempts i CROSS JOIN momo_login_accounts a
             WHERE i.artifact_id=$1 AND i.status='unknown' AND a.legacy_id='account_ponta'",
            &[&self.artifact,&ACTUAL]
        ).await?;
        assert!(
            !self.tick().await?,
            "settlement cannot reactivate waiting work"
        );
        let stopped = client
            .query_one(
                "SELECT reason_code FROM series_insight_requests WHERE id=$1 AND status='failed'",
                &[&waiting],
            )
            .await?;
        assert_eq!(stopped.try_get::<_, String>(0)?, "unresolved_charge");
        assert_eq!(Self::funds(client).await?, (0, 20 * ACTUAL));
        self.submit(client, "fill", 0).await?;
        assert!(self.tick().await?, "allow a new request after resolution");
        assert!(!self.tick().await?, "prior answers were preserved");
        assert!(
            time::timeout(Duration::from_millis(50), self.listener.accept())
                .await
                .is_err(),
            "no duplicate"
        );
        Ok(())
    }
}
