//! A new analysis need not have an accompanying paid reading.

use std::time::SystemTime;

use tempfile::TempDir;

use super::*;
use crate::{
    notifications::NotificationSink,
    series_analysis::control::{PublicationResult, cleanup_history, integration_tests as analysis},
};

pub(super) async fn verify(context: &Context<'_>, client: &mut Client) -> TestResult {
    let funds = Context::funds(client).await?;
    // Withdrawing an accepted radar change advances the fence twice but leaves both
    // the inputs and the applied basis intact. Move past the protected previous slot.
    advance_twice(context, client, Change::WithdrawRadar).await?;
    assert_eq!(remaining(client, context.artifact).await?, 16);
    let replacement = advance_twice(context, client, Change::AddMatches(2)).await?;
    // The oldest publication still supplies the readings, but the two intervening
    // publications have lost their pointer protection and have no readings of their own.
    let [_, _, _, _, pruned] = cleanup_history(client, after_retention(), 1).await?;
    assert_eq!(
        pruned, 1,
        "a retained source must not exhaust the deletion limit"
    );
    assert_eq!(remaining(client, context.artifact).await?, 16);
    assert_eq!(Context::funds(client).await?, funds);

    // A partial success may replace only its own target. Even one outstanding member
    // still needs the original publication for the API's source revision checks.
    Context::limit(client, 20_000_000).await?;
    context.submit(client, "fill", BATCH).await?;
    assert!(context.tick().await?, "admit the new generation");
    let mut pending = material::Pending::default();
    let hold = json!({"ref":"H5","presentation":"single"});
    for _ in 0..15 {
        context.generate(&hold, &mut pending).await?;
    }
    assert_eq!(remaining(client, context.artifact).await?, 16);
    context.generate(&hold, &mut pending).await?;
    assert_eq!(remaining(client, context.artifact).await?, 0);

    advance_twice(context, client, Change::AddMatches(4)).await?;
    assert_eq!(remaining(client, replacement).await?, 16);
    client.execute(
        "UPDATE series_insight_controls SET config_key='different-setting' WHERE game_title_id=$1",
        &[&context.title],
    ).await?;
    assert_eq!(remaining(client, replacement).await?, 0);
    assert_eq!(Context::funds(client).await?, (0, funds.1 + 16 * ACTUAL));
    Ok(())
}

enum Change {
    WithdrawRadar,
    AddMatches(i32),
}

async fn advance_twice(
    context: &Context<'_>,
    client: &mut Client,
    change: Change,
) -> TestResult<Uuid> {
    let directory = TempDir::new()?;
    let config = analysis::notifications::config(
        context.database,
        NotificationSink::default(),
        directory.path(),
    )?;
    let mut claim = analysis::claim(analysis::OLD_ATTEMPT_ID, 1, analysis::OLD_FENCE)?;
    for step in 0..2 {
        let label = match change {
            Change::WithdrawRadar => {
                client.execute(
                    "UPDATE series_radar_title_states SET generation=generation+2 WHERE game_title_id=$1",
                    &[&context.title],
                ).await?;
                format!("insight-withdrawal-{step}")
            }
            Change::AddMatches(first) => {
                let number = first + step;
                let label = format!("insight-addition-{number}");
                let tx = client.transaction().await?;
                claim.input_revision =
                    fixture::append_match(&tx, context.title, &label, number).await?;
                tx.commit().await?;
                label
            }
        };
        claim = analysis::notifications::next_job(client, &claim, &label).await?;
        assert_eq!(
            analysis::notifications::publish(client, &config, &claim).await?,
            PublicationResult::Published
        );
        assert!(!context.tick().await?, "no implicit generation");
    }
    drop(config);
    Ok(client
        .query_one(
            "SELECT current_artifact_id FROM series_analysis_title_states WHERE game_title_id=$1",
            &[&context.title],
        )
        .await?
        .try_get(0)?)
}

fn after_retention() -> SystemTime {
    SystemTime::now() + Duration::from_hours(46 * 24)
}

async fn remaining(client: &mut Client, artifact: Uuid) -> TestResult<i64> {
    cleanup_history(client, after_retention(), 500).await?;
    Ok(client
        .query_one(
            "SELECT count(*) FROM series_insight_readings WHERE artifact_id=$1",
            &[&artifact],
        )
        .await?
        .try_get(0)?)
}
