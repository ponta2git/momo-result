use super::*;

const MATCH_PREFIX: &str = "analysis-notification-limit-match-";

#[tokio::test]
#[expect(
    clippy::significant_drop_tightening,
    reason = "finish consumes the harness and asynchronously drains and cleans its resources"
)]
#[ignore = "requires explicitly isolated ANALYSIS_CONTROL_SMOKE_DATABASE_URL"]
async fn real_postgres_maximum_standard_notification_passes_discord_rendering() -> SmokeResult {
    let mut harness = Harness::start().await?;
    let names = harness
        .client
        .query(
            r"
            SELECT members.legacy_id AS id, display_name
            FROM members
            ORDER BY members.legacy_id
            ",
            &[],
        )
        .await?
        .into_iter()
        .map(|row| Ok((row.try_get::<_, String>(0)?, row.try_get::<_, String>(1)?)))
        .collect::<Result<Vec<_>, tokio_postgres::Error>>()?;
    let result = maximum_snapshot(&mut harness).await;
    for (id, name) in names {
        harness
            .client
            .execute(
                r"
                    UPDATE members
                    SET display_name = $2
                    WHERE members.legacy_id = $1
                    ",
                &[&id, &name],
            )
            .await?;
    }
    harness.finish().await?;
    result
}

async fn maximum_snapshot(harness: &mut Harness) -> SmokeResult {
    seed_matches(&harness.client, 50, 16).await?;
    for (table, id, index) in [("game_titles", TITLE_ID, 0), ("map_masters", MAP_ID, 1)] {
        harness
            .client
            .execute(
                &format!("UPDATE {table} SET name=$2 WHERE legacy_id=$1"),
                &[&id, &boundary_text(256, index)?],
            )
            .await?;
    }
    let seasons = harness
        .client
        .query(
            r"
                SELECT season_masters.legacy_id AS id
                FROM season_masters
                WHERE (SELECT fixture_parent.legacy_id
                       FROM game_titles AS fixture_parent
                       WHERE fixture_parent.id = season_masters.game_title_id) = $1
                ORDER BY season_masters.legacy_id
                ",
            &[&TITLE_ID],
        )
        .await?;
    for (index, season) in seasons.into_iter().enumerate() {
        harness
            .client
            .execute(
                r"
                    UPDATE season_masters
                    SET name = $2
                    WHERE season_masters.legacy_id = $1
                    ",
                &[
                    &season.try_get::<_, String>(0)?,
                    &boundary_text(256, index)?,
                ],
            )
            .await?;
    }
    for (index, id) in MEMBER_IDS.into_iter().enumerate() {
        harness
            .client
            .execute(
                r"
                    UPDATE members
                    SET display_name = $2
                    WHERE members.legacy_id = $1
                    ",
                &[&id, &boundary_text(32, index)?],
            )
            .await?;
    }
    harness.client.execute(
        r"
            UPDATE matches
            SET note_body = $2, note_version = 1,
                note_updated_by_account_id = pg_temp.fixture_uuid('momo_login_accounts', 'account_ponta'),
                note_updated_at = clock_timestamp()
            WHERE (SELECT fixture_parent.legacy_id
                   FROM game_titles AS fixture_parent
                   WHERE fixture_parent.id = matches.game_title_id) = $1
            ",
        &[&TITLE_ID, &boundary_text(150, 0)?],
    ).await?;
    let first = claim(OLD_ATTEMPT_ID, 1, OLD_FENCE)?;
    harness.publish(&first, &["match_mutation"]).await?;
    assert_business_success(&harness.client, &first).await?;
    let ids: Vec<_> = std::iter::once(MATCH_ID.to_owned())
        .chain((1..50).map(|index| format!("{MATCH_PREFIX}{index}")))
        .collect();
    let expected: Vec<_> = ids.iter().map(String::as_str).collect();
    let payload = harness.expect_matches(&first, &expected).await?;
    assert_boundary_fields(&payload)?;
    assert_eq!(
        payload
            .pointer("/data/seasons")
            .and_then(Value::as_array)
            .map(Vec::len),
        Some(16)
    );
    let body = serde_json::to_string(&payload)?;
    let jsonb_bytes: i32 = harness
        .client
        .query_one("SELECT octet_length($1::text::jsonb::text)", &[&body])
        .await?
        .try_get(0)?;
    assert!(
        body.len() <= 512 * 1024 && jsonb_bytes <= 256 * 1024,
        "the complete producer envelope must fit HTTP and canonical JSONB admission"
    );
    assert!(
        usize::try_from(jsonb_bytes)? > body.len(),
        "the consumer byte oracle includes JSONB formatting, not only compact serialization"
    );
    let rendered = momo_notifications::render::plan(
        &payload,
        "https://results.example.com",
        momo_notifications::render::RenderMode::New,
    )?;
    assert!(
        (2..=momo_notifications::render::NEW_PART_LIMIT).contains(&rendered.part_count()),
        "maximum producer fixture must span several permitted Discord messages"
    );
    let mut joined = String::new();
    for no in 0..rendered.part_count() {
        let content = rendered.content(no).ok_or("missing planned part")?;
        assert!(
            content.encode_utf16().count() <= 2_000,
            "Discord content limit"
        );
        joined.push_str(&content);
    }
    for id in expected {
        assert!(
            joined.contains(&format!("/matches/{id}>")),
            "missing match link: {id}"
        );
    }
    Ok(())
}

// Every field that seeded this limit case must reach its exact Unicode-scalar budget.
// A producer that silently truncates fields would otherwise produce a smaller valid message.
fn assert_boundary_fields(value: &Value) -> SmokeResult {
    match value {
        Value::Object(fields) => {
            for (key, child) in fields {
                let points = match key.as_str() {
                    "gameTitleName" | "seasonName" | "mapName" => Some(256),
                    "displayName" | "ownerName" => Some(32),
                    "note" => Some(150),
                    _ => None,
                };
                if let Some(points) = points {
                    assert_eq!(
                        child
                            .as_str()
                            .ok_or("missing boundary text")?
                            .chars()
                            .count(),
                        points,
                        "producer boundary field {key}"
                    );
                } else {
                    assert_boundary_fields(child)?;
                }
            }
        }
        Value::Array(values) => {
            for child in values {
                assert_boundary_fields(child)?;
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
    Ok(())
}

#[tokio::test]
#[expect(
    clippy::significant_drop_tightening,
    reason = "finish consumes the harness and asynchronously drains and cleans its resources"
)]
#[ignore = "requires explicitly isolated ANALYSIS_CONTROL_SMOKE_DATABASE_URL"]
async fn real_postgres_notification_limits_preserve_success_and_baseline() -> SmokeResult {
    for (matches, seasons, label) in [(51, 16, "over-matches"), (17, 17, "over-seasons")] {
        let mut harness = Harness::start().await?;
        seed_matches(&harness.client, matches, seasons).await?;
        let first = claim(OLD_ATTEMPT_ID, 1, OLD_FENCE)?;
        harness.publish(&first, &["match_mutation"]).await?;
        assert_business_success(&harness.client, &first).await?;

        // A skipped whole notification still consumes its baseline. The next small edit
        // must read all 17+ historical scopes/matches but notify only the one changed row.
        edit_match(&harness.client, MATCH_ID).await?;
        let changed = next_revision(&harness.client, &first, label).await?;
        harness.publish(&changed, &["match_mutation"]).await?;
        assert_business_success(&harness.client, &changed).await?;
        let payload = harness.expect_matches(&changed, &[MATCH_ID]).await?;
        assert_eq!(
            payload
                .pointer("/data/seasons")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(1)
        );
        for (pointer, count) in [
            ("/data/overall", matches),
            ("/data/seasons/0/ranks", (matches - 1) / seasons + 1),
        ] {
            let ranks = payload
                .pointer(pointer)
                .and_then(Value::as_array)
                .ok_or("rank samples")?;
            assert_eq!(ranks.len(), 4);
            for rank in ranks {
                assert_eq!(rank.pointer("/before/matchCount"), Some(&json!(count)));
                assert_eq!(rank.pointer("/after/matchCount"), Some(&json!(count)));
            }
        }
        harness.finish().await?;
    }
    Ok(())
}

pub(super) async fn assert_business_success(client: &Client, claim: &ClaimedJob) -> SmokeResult {
    let row = client
        .query_one(
            r"
                SELECT j.status, a.status, a.outcome
                FROM series_analysis_jobs AS j INNER JOIN series_analysis_job_attempts AS a ON a.legacy_id = $2
                WHERE j.legacy_id = $1
                ",
            &[&claim.job_id, &claim.attempt_id],
        )
        .await?;
    assert_eq!(row.try_get::<_, String>(0)?, "succeeded");
    assert_eq!(row.try_get::<_, String>(1)?, "terminal");
    assert_eq!(row.try_get::<_, String>(2)?, "succeeded");
    assert_baseline(client, &artifact_id_for_attempt(&claim.attempt_id)).await
}

pub(super) async fn seed_matches(
    client: &Client,
    match_count: i32,
    season_count: i32,
) -> SmokeResult {
    client
        .execute(
            r"
                INSERT INTO season_masters (id, legacy_id, game_title_id, name, display_order)
                SELECT pg_temp.fixture_uuid('season_masters', 'analysis-notification-limit-season-' || n),
                       'analysis-notification-limit-season-' || n, pg_temp.fixture_uuid('game_titles', $1), 'Limit season ' || n,
                       10000 + n
                FROM generate_series(1, CAST($2 AS integer) - 1) AS n
                ",
            &[&TITLE_ID, &season_count],
        )
        .await?;
    client.execute(
        r"
            INSERT INTO matches (id, legacy_id, held_event_id, legacy_held_event_id, match_no_in_event, game_title_id,
                                 layout_family, season_master_id, owner_member_id, map_master_id, played_at, created_by_account_id,
                                 created_by_member_id, analysis_revision)
            SELECT pg_temp.fixture_uuid('matches', 'analysis-notification-limit-match-' || n),
                   'analysis-notification-limit-match-' || n, pg_temp.fixture_uuid('held_events', m.legacy_held_event_id),
                   m.legacy_held_event_id, n + 1, m.game_title_id, m.layout_family, pg_temp.fixture_uuid('season_masters', CASE
                                          WHEN n % CAST($3 AS integer) = 0
                                            THEN (SELECT fixture_parent.legacy_id
                                                  FROM season_masters AS fixture_parent
                                                  WHERE fixture_parent.id = m.season_master_id)
                                          ELSE 'analysis-notification-limit-season-' || n % CAST($3 AS integer)
                                        END), m.owner_member_id, m.map_master_id, m.played_at + n * CAST('1 day' AS interval), m.created_by_account_id,
                   m.created_by_member_id, 1
            FROM matches AS m CROSS JOIN generate_series(1, CAST($2 AS integer) - 1) AS n
            WHERE m.legacy_id = $1
            ",
        &[&MATCH_ID, &match_count, &season_count],
    ).await?;
    client.execute(
        r"
            INSERT INTO match_players (match_id, member_id, play_order, rank, total_assets_man_yen, revenue_man_yen)
            SELECT pg_temp.fixture_uuid('matches', m.legacy_id), p.member_id, p.play_order, p.rank, p.total_assets_man_yen,
                   p.revenue_man_yen
            FROM matches AS m CROSS JOIN match_players AS p
            WHERE (SELECT fixture_parent.legacy_id
                   FROM game_titles AS fixture_parent
                   WHERE fixture_parent.id = m.game_title_id) = $1
              AND m.legacy_id <> $2
              AND (SELECT fixture_parent.legacy_id
                   FROM matches AS fixture_parent
                   WHERE fixture_parent.id = p.match_id) = $2
            ",
        &[&TITLE_ID, &MATCH_ID],
    ).await?;
    Ok(())
}

fn boundary_text(points: usize, index: usize) -> SmokeResult<String> {
    let last = char::from_u32(0x1f600 + u32::try_from(index)?).ok_or("fixture Unicode point")?;
    // Every point renders to two UTF-16 units: astral Unicode or escaped Markdown.
    // The trailing slash also distinguishes JSON string escaping from SQL JSONB spacing.
    Ok(format!("{}{last}\\", "😀*".repeat((points - 2) / 2)))
}
