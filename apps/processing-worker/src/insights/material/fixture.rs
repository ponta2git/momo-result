//! Publish the same validated four-player artifact used by the analysis control tests.

use crate::{
    notifications::NotificationSink,
    series_analysis::control::{PublicationResult, integration_tests as analysis},
};
use tempfile::TempDir;
use tokio_postgres::Client;
use uuid::Uuid;

pub(crate) use analysis::cleanup_database as cleanup;
pub(crate) type TestResult<T = ()> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub(crate) async fn publish(client: &mut Client, database_url: &str) -> TestResult<(Uuid, Uuid)> {
    publish_fixture(client, database_url, true).await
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
