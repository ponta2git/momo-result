#![expect(
    clippy::panic_in_result_fn,
    reason = "the isolated test asserts the entire published scope and identity mapping"
)]

use super::{
    fixture::{self, TestResult},
    *,
};
use serde_json::Value;

#[tokio::test]
#[ignore = "requires explicitly isolated ANALYSIS_CONTROL_SMOKE_DATABASE_URL"]
async fn real_postgres_rebuilds_the_same_insight_for_each_published_target() -> TestResult {
    let inspect = |input: Input| {
        let prepared = input.prepared;
        (
            prepared.binding().to_owned(),
            prepared.request().input.clone(),
        )
    };
    let url = std::env::var("ANALYSIS_CONTROL_SMOKE_DATABASE_URL")?;
    let mut client = crate::identity::fixtures::connect(&url).await?;
    let (title, artifact) = fixture::publish(&mut client, &url).await?;
    let expected = client
        .query(
            "SELECT a.scope_key, m.id, m.display_name, a.map_master_id IS NOT NULL
         FROM series_analysis_scope_aggregate_artifacts a
         JOIN series_analysis_artifact_identities i ON i.legacy_id = a.artifact_id
         JOIN matches g ON g.game_title_id = i.game_title_id
         JOIN match_players p ON p.match_id = g.id
         JOIN members m ON m.id = p.member_id
         WHERE i.id = $1 AND a.item_count > 0",
            &[&artifact],
        )
        .await?;
    let estimates = prepare(&mut client, artifact, None, inspect).await?;
    assert_eq!(estimates.len(), 16);
    assert_eq!(expected.len(), estimates.len());
    let mut bindings = BTreeSet::new();
    for row in expected {
        let scope: String = row.try_get(0)?;
        let member: Uuid = row.try_get(1)?;
        let name: String = row.try_get(2)?;
        let map = if row.try_get(3)? {
            "東日本"
        } else {
            "東西合計"
        };
        let single = prepare(&mut client, artifact, Some((&scope, member)), inspect).await?;
        let [entry] = single.as_slice() else {
            return Err("expected exactly one target".into());
        };
        let (key, player, (binding, input)) = entry;
        assert_eq!(key, &scope);
        assert_eq!(*player, member);
        assert!(
            estimates.contains(entry),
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
    let (scope, player, _) = estimates.first().ok_or("missing prepared target")?;
    for target in [("missing", *player), (scope.as_str(), Uuid::nil())] {
        assert!(matches!(
            prepare(&mut client, artifact, Some(target), inspect).await,
            Err(MaterialError::Invalid)
        ));
    }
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

async fn verify_map(
    client: &mut Client,
    title: Uuid,
    artifact: Uuid,
    estimates: &[(String, Uuid, (String, Value))],
) -> TestResult {
    let (key, member, (binding, _)) = estimates
        .iter()
        .find(|(key, _, _)| key.starts_with("map:"))
        .ok_or("missing map scope")?;
    let map_player = Some((key.as_str(), *member));
    client
        .execute(
            "UPDATE map_masters SET name = '西日本編' WHERE game_title_id = $1",
            &[&title],
        )
        .await?;
    let west = prepare(client, artifact, map_player, |input| input.prepared).await?;
    let (_, _, prepared) = west.first().ok_or("missing western target")?;
    assert_ne!(
        binding,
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
        prepare(client, artifact, map_player, std::convert::identity).await,
        Err(MaterialError::Invalid)
    ));

    Ok(())
}
