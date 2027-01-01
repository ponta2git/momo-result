//! Publish the same validated four-player artifact used by the analysis control tests.

use crate::{
    notifications::NotificationSink,
    series_analysis::control::{PublicationResult, integration_tests as analysis},
};
use tempfile::TempDir;
use tokio_postgres::{Client, Transaction};
use uuid::Uuid;

pub(crate) use analysis::cleanup_database as cleanup;
pub(crate) type TestResult<T = ()> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub(crate) async fn publish(client: &mut Client, database_url: &str) -> TestResult<(Uuid, Uuid)> {
    publish_fixture(client, database_url, true).await
}

/// Append a new, unedited game in the original scope and advance the title once.
pub(in crate::insights) async fn append_match(
    tx: &Transaction<'_>,
    title: Uuid,
    id: &str,
    number: i32,
) -> TestResult<i64> {
    tx.execute(
        "WITH added AS (
           INSERT INTO matches (id,legacy_id,held_event_id,legacy_held_event_id,match_no_in_event,
              game_title_id,layout_family,season_master_id,owner_member_id,map_master_id,played_at,
              created_by_account_id,created_by_member_id)
           SELECT pg_temp.fixture_uuid('matches',$2),$2,held_event_id,legacy_held_event_id,$3,
              game_title_id,layout_family,season_master_id,owner_member_id,map_master_id,
              played_at + ($3::int - 1) * interval '1 day',created_by_account_id,created_by_member_id
           FROM matches WHERE game_title_id=$1 AND match_no_in_event=1 RETURNING id
         )
         INSERT INTO match_players (match_id,member_id,play_order,rank,total_assets_man_yen,revenue_man_yen)
         SELECT added.id,p.member_id,p.play_order,p.rank,p.total_assets_man_yen,p.revenue_man_yen
         FROM added CROSS JOIN matches m JOIN match_players p ON p.match_id=m.id
         WHERE m.game_title_id=$1 AND m.match_no_in_event=1",
        &[&title, &id, &number],
    ).await?;
    Ok(tx
        .query_one(
            "UPDATE series_analysis_title_states SET input_revision = input_revision + 1
         WHERE game_title_id = $1 RETURNING input_revision",
            &[&title],
        )
        .await?
        .try_get(0)?)
}

pub(super) async fn publish_fixture(
    client: &mut Client,
    database_url: &str,
    matches: bool,
) -> TestResult<(Uuid, Uuid)> {
    if std::env::var("ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED").as_deref() != Ok("true") {
        return Err("explicit isolated fixture is required".into());
    }
    cleanup(client).await?;
    analysis::prepare_owned_attempt(client).await?;
    if !matches {
        client
            .execute(
                "DELETE FROM matches WHERE game_title_id = pg_temp.fixture_uuid('game_titles', $1)",
                &[&analysis::TITLE_ID],
            )
            .await?;
    }
    client
        .execute(
            "UPDATE map_masters SET name = '東日本'
             WHERE game_title_id = pg_temp.fixture_uuid('game_titles', $1)",
            &[&analysis::TITLE_ID],
        )
        .await?;
    let directory = TempDir::new()?;
    let config = analysis::notifications::config(
        database_url,
        NotificationSink::default(),
        directory.path(),
    )?;
    let claim = analysis::claim(analysis::OLD_ATTEMPT_ID, 1, analysis::OLD_FENCE)?;
    let result = analysis::notifications::publish(client, &config, &claim).await?;
    drop(config);
    if result != PublicationResult::Published {
        return Err("fresh publication required".into());
    }
    let row = client
        .query_one(
            "SELECT game_title_id, current_artifact_id FROM series_analysis_title_states
             WHERE game_title_id = pg_temp.fixture_uuid('game_titles', $1)",
            &[&analysis::TITLE_ID],
        )
        .await?;
    Ok((row.try_get(0)?, row.try_get(1)?))
}
