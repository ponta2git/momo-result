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
        configure(client, context.title, "review-insight-v6").await?;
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
            store::finish(
                client,
                &lease,
                &original,
                &Receipt::Rejected {
                    charge: ACTUAL,
                    code: "incomplete",
                    field: None,
                },
            )
            .await?;
        }
        assert_eq!(
            Context::funds(client).await?,
            (0, spent + i64::from(sent) * ACTUAL)
        );
        let closed = client
            .query_one(
                "SELECT status FROM series_insight_batches WHERE id=$1",
                &[&batch],
            )
            .await?;
        assert_eq!(
            closed.try_get::<_, String>(0)?,
            if sent { "failed" } else { "cancelled" }
        );
    }
    Ok(())
}
