//! A transient lock conflict after a paid answer must not discard known usage.
use super::*;

pub(super) async fn verify(context: &Context<'_>, client: &mut Client) -> TestResult {
    let (held, spent) = Context::funds(client).await?;
    assert_eq!(held, 0);
    context.submit(client, "rebuild", BATCH).await?;
    context.tick().await?;
    let Next::Deliver(lease) = store::scan(client).await? else {
        return Err("missing lease for settlement".into());
    };
    let labels = recovery::labels(client, &lease).await?;
    assert!(
        store::begin(client, &lease, &labels).await?,
        "authorized once"
    );
    let receipt = Receipt::Rejected {
        charge: ACTUAL,
        code: "reading_invalid",
        field: None,
    };
    let pid: i32 = client
        .query_one("SELECT pg_backend_pid()", &[])
        .await?
        .try_get(0)?;
    let mut peer = postgres::connect(context.database).await?;
    let gate = peer.transaction().await?;
    gate.query_one("SELECT pg_advisory_xact_lock(19790514, 2)", &[])
        .await?;
    let hold_for_one_timeout = async {
        // Release on the second transaction, independent of CI scheduling delays.
        let mut first = None;
        loop {
            if let Some(row) = gate
                .query_opt(
                    "SELECT virtualtransaction FROM pg_locks WHERE pid=$1
                 AND locktype='advisory' AND classid=19790514 AND objid=2 AND NOT granted",
                    &[&pid],
                )
                .await?
            {
                let current: String = row.try_get(0)?;
                if first.as_ref().is_some_and(|id| *id != current) {
                    break;
                }
                first = Some(current);
            }
            time::sleep(Duration::from_millis(5)).await;
        }
        gate.commit().await?;
        TestResult::Ok(())
    };
    let (result, released) = time::timeout(Duration::from_secs(4), async {
        tokio::join!(
            store::finish(client, &lease, &labels, &receipt),
            hold_for_one_timeout
        )
    })
    .await?;
    result?;
    released?;
    assert!(
        !store::begin(client, &lease, &labels).await?,
        "never resend"
    );
    store::finish(client, &lease, &labels, &receipt).await?;
    assert_eq!(Context::funds(client).await?, (BATCH - ONE, spent + ACTUAL));
    let n: i64 = client.query_one(
        "SELECT count(*) FROM series_insight_events WHERE attempt_id=$1 AND code='reading_invalid'",
        &[&lease.attempt],
    ).await?.try_get(0)?;
    assert_eq!(n, 1);
    let Next::Deliver(next) = store::scan(client).await? else {
        return Err("expected the remaining unsent targets".into());
    };
    store::cancel(client, &next, "count_failed").await?;
    assert_eq!(Context::funds(client).await?, (0, spent + ACTUAL));
    Ok(())
}
