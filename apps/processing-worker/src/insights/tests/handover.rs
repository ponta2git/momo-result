//! Distinguish another live worker version from a batch left behind after migration.

use super::*;

async fn configure(client: &Client, title: Uuid, key: &str) -> TestResult {
    client
        .execute(
            "UPDATE series_insight_controls SET config_key=$2 WHERE game_title_id=$1",
            &[&title, &key],
        )
        .await?;
    Ok(())
}

async fn old_lease(client: &Client, batch: Uuid) -> TestResult<Lease> {
    let row = client
        .query_one(
            "UPDATE series_insight_attempts SET status='leased', lease_id=gen_random_uuid(),
                 lease_until=clock_timestamp()+interval '2 minutes'
             WHERE id=(SELECT id FROM series_insight_attempts WHERE batch_id=$1 LIMIT 1)
             RETURNING id,lease_id,artifact_id,scope_key,member_id,binding,max_micros",
            &[&batch],
        )
        .await?;
    Ok(Lease {
        batch,
        attempt: row.try_get(0)?,
        token: row.try_get(1)?,
        artifact: row.try_get(2)?,
        scope: row.try_get(3)?,
        member: row.try_get(4)?,
        binding: row.try_get(5)?,
        maximum: row.try_get(6)?,
        siblings: Vec::new(),
    })
}

pub(super) async fn verify(context: &Context<'_>, client: &mut Client) -> TestResult {
    let mut replacement = postgres::connect(context.database).await?;
    let (_, spent) = Context::funds(client).await?;
    for sent in [false, true] {
        configure(client, context.title, "review-insight-v11").await?;
        let batch = context.reserve_pair(client, 0).await?;
        let lease = old_lease(client, batch).await?;
        let original = recovery::labels(client, &lease).await?;
        if sent {
            client
                .execute(
                    "UPDATE series_insight_attempts SET status='sending' WHERE id=$1",
                    &[&lease.attempt],
                )
                .await?;
        }
        assert!(
            matches!(store::scan(&mut replacement, ONE).await?, Next::Idle),
            "another version still owns the title"
        );
        assert_eq!(Context::funds(client).await?, (2 * ONE, spent));

        configure(client, context.title, momo_analysis_core::insight::VERSION).await?;
        assert!(
            matches!(
                store::scan(&mut replacement, ONE).await?,
                Next::Idle | Next::Progress
            ),
            "a replacement cannot dispatch old material"
        );
        assert_eq!(
            Context::funds(client).await?,
            (i64::from(sent) * ONE, spent)
        );
        if sent {
            // A successful old response may settle once, but must never replace the reading.
            let receipt = Receipt::Accepted {
                charge: ACTUAL,
                reading: json!({"answer":{}, "citations":[]}),
            };
            store::finish(client, &lease, &original, &receipt).await?;
            store::finish(client, &lease, &original, &receipt).await?;
        } else {
            assert!(
                !store::begin(client, &lease, &original).await?,
                "a retired lease cannot send"
            );
        }
        assert_eq!(
            Context::funds(client).await?,
            (0, spent + i64::from(sent) * ACTUAL)
        );
        let closed = client
            .query_one(
                "SELECT b.status, count(*) FILTER (WHERE a.status='cancelled'),
                        count(r.attempt_id)
                 FROM series_insight_batches b
                 JOIN series_insight_attempts a ON a.batch_id=b.id
                 LEFT JOIN series_insight_readings r ON r.attempt_id=a.id
                 WHERE b.id=$1 AND b.finished_at IS NOT NULL GROUP BY b.status",
                &[&batch],
            )
            .await?;
        assert_eq!(
            closed.try_get::<_, String>(0)?,
            if sent { "failed" } else { "cancelled" }
        );
        assert_eq!(closed.try_get::<_, i64>(1)?, 2 - i64::from(sent));
        assert_eq!(closed.try_get::<_, i64>(2)?, 0);
    }
    let previous = "review-insight-v11";
    for (owner, already_recovered) in [
        (previous, false),
        (previous, true),
        (momo_analysis_core::insight::VERSION, true),
    ] {
        expired_send(context, client, &mut replacement, owner, already_recovered).await?;
    }
    Ok(())
}

/// An unrelated worker may discover a lost response before the owning version runs again.
async fn expired_send(
    context: &Context<'_>,
    client: &mut Client,
    peer: &mut Client,
    owner: &str,
    already_recovered: bool,
) -> TestResult {
    let (_, spent) = Context::funds(client).await?;
    configure(client, context.title, owner).await?;
    let batch = context.reserve_pair(client, 0).await?;
    let lease = old_lease(client, batch).await?;
    client.execute(
        "UPDATE series_insight_attempts SET status='sending',lease_until=clock_timestamp()+interval '50 milliseconds'
         WHERE id=$1", &[&lease.attempt]
    ).await?;
    if already_recovered {
        // A previous build recovered the charge but did not close this batch.
        client.execute(
            "UPDATE series_insight_attempts SET status='unknown',failure_code='dispatch_expired',
              lease_id=NULL,lease_until=NULL WHERE id=$1", &[&lease.attempt],
        ).await?;
    } else {
        time::sleep(Duration::from_millis(75)).await;
        store::scan(peer, ONE).await?;
        assert_eq!(Context::funds(client).await?, (ONE, spent));
    }
    client.execute(
        "INSERT INTO series_insight_settlements(attempt_id,action,basis,amount_micros,decided_by,reason_code)
         SELECT $1,'resolve','usage',$2,id,'provider_usage' FROM momo_login_accounts WHERE legacy_id='account_ponta'",
        &[&lease.attempt,&ACTUAL]
    ).await?;
    if already_recovered {
        assert!(matches!(
            store::scan(peer, ONE).await?,
            Next::Idle | Next::Progress
        ));
    }
    assert_eq!(Context::funds(client).await?, (0, spent + ACTUAL));
    let status: String = client
        .query_one(
            "SELECT status FROM series_insight_batches WHERE id=$1 AND finished_at IS NOT NULL",
            &[&batch],
        )
        .await?
        .try_get(0)?;
    assert_eq!(status, "failed");
    Ok(())
}
