#![expect(
    clippy::panic_in_result_fn,
    reason = "the isolated test asserts the entire published scope and identity mapping"
)]

use super::{
    fixture::{self, TestResult},
    *,
};
use serde_json::Value;

type Estimate = (String, Uuid, (String, Value));

fn inspect(input: Input) -> (String, Value) {
    let prepared = input.prepared;
    (
        prepared.binding().to_owned(),
        prepared.request().input.clone(),
    )
}

#[tokio::test]
#[ignore = "requires explicitly isolated ANALYSIS_CONTROL_SMOKE_DATABASE_URL"]
async fn real_postgres_rebuilds_the_same_insight_for_each_published_target() -> TestResult {
    let url = std::env::var("ANALYSIS_CONTROL_SMOKE_DATABASE_URL")?;
    let mut client = crate::identity::fixtures::connect(&url).await?;
    let (title, artifact) = fixture::publish(&mut client, &url).await?;
    let estimates = prepare(&mut client, artifact, None, inspect).await?;
    verify_statement_timeout(&mut client).await?;
    // A matching title revision alone must never authorize a join to
    // another version of an individual match.
    let changed = client.transaction().await?;
    changed
        .execute(
            "UPDATE matches SET analysis_revision=analysis_revision+1 WHERE game_title_id=$1",
            &[&title],
        )
        .await?;
    let (published, _) = publication(&changed, artifact, Phase::Admission).await?;
    assert!(matches!(
        scope::prepare(&changed, published, "overall", None, inspect).await,
        Err(MaterialError::Invalid)
    ));
    changed.rollback().await?;
    verify_dispatch(&mut client, title, artifact, &estimates).await?;
    verify_additions(&mut client, title, artifact).await?;
    verify_map(&mut client, title, artifact, &estimates).await?;

    // A new request can supersede an artifact even before its pointer is replaced.
    let tx = client.transaction().await?;
    assert!(
        current(&tx, artifact).await?,
        "published fixture is current"
    );
    tx.execute(
        "UPDATE series_analysis_title_states SET input_revision = input_revision + 1 WHERE game_title_id = $1",
        &[&title],
    ).await?;
    assert!(
        !current(&tx, artifact).await?,
        "stale artifact passed dispatch check"
    );
    tx.commit().await?;
    let stale = prepare(&mut client, artifact, None, inspect).await;
    assert!(
        matches!(stale, Err(ref e) if !e.is_transient()),
        "revision mismatch must reject"
    );

    let (_, empty) = fixture::publish_fixture(&mut client, &url, false).await?;
    assert!(
        prepare(&mut client, empty, None, inspect).await?.is_empty(),
        "no matches, no inputs"
    );
    fixture::cleanup(&client).await
}

async fn verify_statement_timeout(client: &mut Client) -> TestResult {
    let tx = client.transaction().await?;
    tx.batch_execute("SET LOCAL statement_timeout='50ms'")
        .await?;
    let error = tx
        .query_one("SELECT pg_sleep(1)", &[])
        .await
        .err()
        .ok_or("timeout expected")?;
    assert_eq!(
        error.code(),
        Some(&tokio_postgres::error::SqlState::QUERY_CANCELED)
    );
    let failure = MaterialError::from(error);
    assert!(matches!(failure, MaterialError::Deadline));
    assert!(
        !failure.is_transient(),
        "do not reprice a slow publication forever"
    );
    tx.rollback().await?;
    Ok(())
}

async fn verify_dispatch(
    client: &mut Client,
    title: Uuid,
    artifact: Uuid,
    estimates: &[Estimate],
) -> TestResult {
    let expected = client
        .query(
            "SELECT a.scope_key, m.id, m.display_name, a.map_master_id IS NOT NULL
         FROM series_analysis_scope_aggregate_artifacts a
         JOIN series_analysis_artifact_identities i ON i.legacy_id = a.artifact_id
         JOIN matches g ON g.game_title_id = i.game_title_id
         JOIN match_players p ON p.match_id = g.id
         JOIN members m ON m.id = p.member_id
         WHERE i.id = $1 AND a.item_count > 0 ORDER BY a.scope_key, m.id",
            &[&artifact],
        )
        .await?;
    assert_eq!(estimates.len(), 16);
    assert_eq!(expected.len(), estimates.len());
    let mut bindings = BTreeSet::new();
    let mut pending = Pending::default();
    for (index, row) in expected.into_iter().enumerate() {
        let scope: String = row.try_get(0)?;
        let member: Uuid = row.try_get(1)?;
        let name: String = row.try_get(2)?;
        let map = if row.try_get(3)? {
            "東日本"
        } else {
            "東西合計"
        };
        let mut others = estimates
            .iter()
            .filter(|(k, id, _)| k == &scope && *id != member)
            .map(|(_, id, _)| *id)
            .collect::<Vec<_>>();
        // Repeated members in a batched dispatch still get exactly one input.
        others.push(member);
        let item = pending
            .take(client, title, artifact, &scope, member, &others)
            .await?;
        let entry = (scope, member, inspect(item));
        let (_, _, (binding, input)) = &entry;
        assert_eq!(pending.players.len(), 3 - index % 4);
        assert!(
            estimates.contains(&entry),
            "the prepared input or binding changed"
        );
        assert!(
            bindings.insert(binding.clone()),
            "binding reused across targets"
        );
        assert_eq!(
            input.pointer("/scope/subject").and_then(Value::as_str),
            Some(name.as_str())
        );
        assert_eq!(
            input.pointer("/scope/map").and_then(Value::as_str),
            Some(map)
        );
    }
    let (scope, player, (original, _)) = estimates.first().ok_or("missing prepared target")?;
    for target in [("missing", *player), (scope.as_str(), Uuid::nil())] {
        assert!(matches!(
            pending
                .take(client, title, artifact, target.0, target.1, &[])
                .await,
            Err(MaterialError::Invalid)
        ));
    }
    let single = pending
        .take(client, title, artifact, scope, *player, &[])
        .await?;
    assert_eq!(single.prepared.binding(), original);
    assert!(
        pending.players.is_empty(),
        "do not prepare other players for a single fill"
    );
    Ok(())
}

// An already booked batch may use its publication until a newer one replaces it,
// but only if the outstanding changes are demonstrably new matches.
async fn verify_additions(client: &mut Client, title: Uuid, artifact: Uuid) -> TestResult {
    let tx = client.transaction().await?;
    tx.execute(
        "UPDATE series_analysis_title_states SET input_revision = input_revision + 1 WHERE game_title_id = $1",
        &[&title],
    ).await?;
    tx.execute(
        "WITH added AS (
           INSERT INTO matches (id,legacy_id,held_event_id,legacy_held_event_id,match_no_in_event,
              game_title_id,layout_family,season_master_id,owner_member_id,map_master_id,played_at,
              created_by_account_id,created_by_member_id)
           SELECT pg_temp.fixture_uuid('matches','insight-added'),'insight-added',
              held_event_id,legacy_held_event_id,match_no_in_event+1,game_title_id,layout_family,
              season_master_id,owner_member_id,map_master_id,played_at,created_by_account_id,created_by_member_id
           FROM matches WHERE game_title_id=$1 RETURNING id
         )
         INSERT INTO match_players (match_id,member_id,play_order,rank,total_assets_man_yen,revenue_man_yen)
         SELECT added.id,p.member_id,p.play_order,p.rank,p.total_assets_man_yen,p.revenue_man_yen
         FROM added CROSS JOIN matches m JOIN match_players p ON p.match_id=m.id WHERE m.game_title_id=$1",
        &[&title],
    ).await?;
    assert!(!dispatchable(&tx, artifact).await?, "missing history");
    tx.execute(
        "INSERT INTO series_analysis_job_requests
           (id,legacy_id,game_title_id,legacy_game_title_id,input_revision,algorithm_version,
            artifact_schema_version,validation_contract_id,trigger,status)
         SELECT pg_temp.fixture_uuid('series_analysis_job_requests','insight-appended'),'insight-appended',
            s.game_title_id,g.legacy_id,s.input_revision,s.algorithm_version,s.artifact_schema_version,
            s.validation_contract_id,'match_mutation','pending'
         FROM series_analysis_title_states s JOIN game_titles g ON g.id=s.game_title_id WHERE s.game_title_id=$1",
        &[&title],
    ).await?;
    assert!(!current(&tx, artifact).await?, "do not start a new batch");
    assert!(
        dispatchable(&tx, artifact).await?,
        "only a new match, still published"
    );
    tx.execute(
        "UPDATE matches SET analysis_revision=1 WHERE legacy_id='insight-added'",
        &[],
    )
    .await?;
    assert!(!dispatchable(&tx, artifact).await?, "could be a transfer");
    tx.execute("UPDATE matches SET analysis_revision=CASE WHEN legacy_id='insight-added' THEN 0 ELSE analysis_revision+1 END WHERE game_title_id=$1", &[&title]).await?;
    assert!(!dispatchable(&tx, artifact).await?, "old result revised");
    tx.execute(
        "DELETE FROM matches WHERE game_title_id=$1 AND legacy_id<>'insight-added'",
        &[&title],
    )
    .await?;
    assert!(!dispatchable(&tx, artifact).await?, "old result missing");
    tx.rollback().await?;
    Ok(())
}

async fn verify_map(
    client: &mut Client,
    title: Uuid,
    artifact: Uuid,
    estimates: &[Estimate],
) -> TestResult {
    let (key, member, (binding, _)) = estimates
        .iter()
        .find(|(key, _, _)| key.starts_with("map:"))
        .ok_or("missing map scope")?;
    let mut pending = Pending::default();
    let others = estimates
        .iter()
        .filter(|(k, id, _)| k == key && id != member)
        .map(|(_, id, _)| *id)
        .collect::<Vec<_>>();
    let cold = pending
        .take(client, title, artifact, key, *member, &others)
        .await?;
    assert_eq!(binding, cold.prepared.binding());
    let other = *others.first().ok_or("second map player")?;
    let combined = Pending::default()
        .take(client, title, artifact, "overall", *member, &[])
        .await?;
    client
        .execute(
            "UPDATE map_masters SET name = '西日本編' WHERE game_title_id = $1",
            &[&title],
        )
        .await?;
    // An unsent sibling uses the same immutable inputs but fails its live label fence.
    let sibling = pending
        .take(client, title, artifact, key, other, &[])
        .await?;
    let tx = client.transaction().await?;
    assert!(
        !sibling.labels.matches(&tx, key).await?,
        "do not send cached labels after a rename"
    );
    assert!(
        !combined.labels.matches(&tx, "overall").await?,
        "combined scope still uses the map axes"
    );
    tx.commit().await?;
    // A different batch must build fresh inputs even with the same artifact and scope.
    let third = pending.players.first().ok_or("third map player")?.1;
    let (_, _, (east_binding, _)) = estimates
        .iter()
        .find(|(k, id, _)| k == key && *id == third)
        .ok_or("third binding")?;
    let prepared = pending
        .take(client, Uuid::nil(), artifact, key, third, &[other])
        .await?
        .prepared;
    assert_ne!(
        east_binding,
        prepared.binding(),
        "map change must invalidate a stale estimate"
    );
    assert_eq!(
        prepared
            .request()
            .input
            .pointer("/scope/map")
            .and_then(Value::as_str),
        Some("西日本")
    );
    client
        .execute(
            "UPDATE map_masters SET name = '未分類' WHERE game_title_id = $1",
            &[&title],
        )
        .await?;
    assert!(matches!(
        pending.take(client, title, artifact, key, other, &[]).await,
        Err(MaterialError::Invalid)
    ));

    Ok(())
}
