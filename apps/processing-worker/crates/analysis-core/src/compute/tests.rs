#![expect(
    clippy::expect_used,
    reason = "a missing required field or resource invalidates the calculation fixture"
)]

use std::collections::BTreeSet;

use proptest::{array::uniform4, prop_assert, prop_assert_eq, proptest};
use serde_json::json;

use super::*;
use crate::model::IncidentCounts;

fn item_ids(node: &Value) -> BTreeSet<String> {
    let mut result = BTreeSet::new();
    match node {
        Value::Array(values) => {
            for child in values {
                result.extend(item_ids(child));
            }
        }
        Value::Object(object) => {
            if let Some(item_id) = object.get("itemId").and_then(Value::as_str) {
                result.insert(String::from(item_id));
            }
            for child in object.values() {
                result.extend(item_ids(child));
            }
        }
        Value::Bool(_) | Value::Null | Value::Number(_) | Value::String(_) => {}
    }
    result
}

fn row(match_index: i32, player: i32) -> PlayerMatchInput {
    PlayerMatchInput {
        match_id: format!("match-{match_index}"),
        match_revision: 0,
        played_at: format!("2026-01-{match_index:02}T00:00:00.000000Z"),
        held_event_id: format!("event-{match_index}"),
        match_no_in_event: match_index,
        season_master_id: String::from("season-1"),
        map_master_id: String::from("map-1"),
        owner_member_id: String::from("member-1"),
        member_id: format!("member-{player}"),
        play_order: player,
        rank: player,
        total_assets_man_yen: player * 100,
        revenue_man_yen: player * 10,
        incidents: IncidentCounts::default(),
    }
}

fn assets_histogram(values: [i32; 4]) -> Value {
    let indexed_values = (1..=4)
        .zip(values)
        .map(|(player, assets)| (1, player, assets))
        .collect::<Vec<_>>();
    assets_histogram_for_rows(&indexed_values)
}

fn assets_histogram_for_rows(values: &[(i32, i32, i32)]) -> Value {
    let owned_rows = values
        .iter()
        .map(|(match_index, player, assets)| {
            let mut value = row(*match_index, *player);
            value.total_assets_man_yen = *assets;
            value
        })
        .collect::<Vec<_>>();
    let rows = owned_rows.iter().collect::<Vec<_>>();
    let players = (1..=4)
        .map(|player| format!("member-{player}"))
        .collect::<Vec<_>>();
    trends::asset_histogram(&rows, &players, |entry| entry.total_assets_man_yen)
}

fn histogram_counts_for(histogram: &Value, member_id: &str) -> Vec<u64> {
    let series = array(histogram, "/series")
        .iter()
        .find(|series| field(series, "/memberId") == member_id)
        .expect("series for player");
    let counts = array(series, "/counts");
    assert_eq!(
        counts.len(),
        array(histogram, "/bins").len(),
        "one count per bin"
    );
    counts
        .iter()
        .map(|count| count.as_u64().expect("unsigned count"))
        .collect()
}

fn assert_ordered_bins(bins: &[Value]) {
    for [left, right] in bins.array_windows() {
        let end = field(left, "/upperExclusive")
            .as_i64()
            .expect("upper bound");
        let start = field(right, "/lowerInclusive")
            .as_i64()
            .expect("lower bound");
        assert!(end <= start, "overlapping bins: {left}, {right}");
    }
}

#[test]
fn recent_rank_window_keeps_the_latest_twenty_matches_in_order() {
    let owned_rows = (1..=24)
        .flat_map(|match_index| [row(match_index, 1), row(match_index, 3)])
        .collect::<Vec<_>>();
    let rows = owned_rows.iter().collect::<Vec<_>>();
    let players = vec![String::from("member-1"), String::from("member-3")];
    let grouped_rows = player_matches_by_member(&rows, &players);

    let recent = metrics::recent_ranks(&players, &grouped_rows);
    let entry = recent.first().expect("recent rank entry");
    assert_eq!(entry.get("windowSize").and_then(Value::as_u64), Some(20));
    assert_eq!(entry.get("targetCount").and_then(Value::as_u64), Some(20));
    assert_eq!(
        entry.get("usedFallback").and_then(Value::as_bool),
        Some(false)
    );
    let match_ids = array(entry, "/rows")
        .iter()
        .map(|value| field(value, "/matchId").as_str().expect("string match ID"))
        .collect::<Vec<_>>();
    let expected = (5..=24)
        .map(|index| format!("match-{index}"))
        .collect::<Vec<_>>();
    assert_eq!(match_ids, expected);
    assert_eq!(field(entry, "/winStreak"), 20);
    assert_eq!(field(entry, "/podiumStreak"), 20);
    assert_eq!(field(entry, "/lowerHalfStreak"), 0);
    let lower = recent.get(1).expect("lower half entry");
    assert_eq!(field(lower, "/lowerHalfStreak"), 20);
    assert_eq!(field(lower, "/podiumStreak"), 0);
}

#[track_caller]
#[expect(clippy::panic, reason = "report which required JSON field is missing")]
fn field<'a>(value: &'a Value, pointer: &str) -> &'a Value {
    value
        .pointer(pointer)
        .unwrap_or_else(|| panic!("missing field: {pointer}"))
}

#[track_caller]
fn array<'a>(value: &'a Value, pointer: &str) -> &'a [Value] {
    field(value, pointer)
        .as_array()
        .expect("expected JSON array")
}

#[track_caller]
fn overall_aggregate(resources: &[ComputedResource]) -> &ComputedResource {
    resources
        .iter()
        .find(|resource| {
            resource.scope == ScopeRef::Overall && resource.kind == ComputedResourceKind::Aggregate
        })
        .expect("overall aggregate")
}

#[track_caller]
fn match_context<'a>(
    resources: &'a [ComputedResource],
    scope: &ScopeRef,
    match_id: &str,
) -> &'a ComputedResource {
    resources.iter().find(|resource| {
        resource.scope == *scope
            && matches!(&resource.kind, ComputedResourceKind::MatchContext { match_id: id } if id == match_id)
    }).expect("match context in the selected scope")
}

fn overall_drilldown<'a>(
    resources: &'a [ComputedResource],
    member_id: &str,
    metric: DrilldownMetric,
) -> Option<&'a Value> {
    resources.iter().find_map(|resource| {
        (resource.scope == ScopeRef::Overall
            && resource.kind
                == ComputedResourceKind::Drilldown {
                    member_id: String::from(member_id),
                    metric,
                })
        .then_some(&resource.payload)
    })
}

#[test]
fn empty_title_still_produces_overall_aggregate_and_review() {
    let input = AnalysisInput {
        game_title_id: String::from("title-empty"),
        input_revision: 0,
        player_matches: Vec::new(),
    };
    let resources = compute_all(&input);
    assert_eq!(
        input.normalized().resource_count(),
        u64::try_from(resources.len()).ok()
    );
    match resources.as_slice() {
        [achievements, aggregate, outlook, review] => {
            assert_eq!(achievements.kind, ComputedResourceKind::Achievements);
            assert_eq!(achievements.item_count, 0);
            assert_eq!(outlook.kind, ComputedResourceKind::OutlookSummary);
            assert_eq!(outlook.item_count, 0);
            assert_eq!(aggregate.scope, ScopeRef::Overall);
            assert_eq!(aggregate.kind, ComputedResourceKind::Aggregate);
            assert_eq!(aggregate.item_count, 0);
            assert_eq!(aggregate.source_match_revision, None);
            assert_eq!(
                aggregate.payload.pointer("/scope/matchCount"),
                Some(&json!(0))
            );
            assert_eq!(review.scope, ScopeRef::Overall);
            assert_eq!(review.kind, ComputedResourceKind::Review);
            assert_eq!(review.item_count, 0);
            assert_eq!(review.source_match_revision, None);
        }
        _ => assert_eq!(
            resources.len(),
            4,
            "empty title includes lifetime achievements and the no-target outlook summary"
        ),
    }
}

#[test]
fn every_match_context_is_generated_for_each_real_scope() {
    let input = AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches: (1..=4).map(|player| row(1, player)).collect(),
    };
    let resources = compute_all(&input);
    let contexts = resources
        .iter()
        .filter_map(|resource| match &resource.kind {
            ComputedResourceKind::MatchContext { match_id } => Some((
                resource.scope.clone(),
                match_id.clone(),
                resource.item_count,
                resource.source_match_revision,
            )),
            ComputedResourceKind::Achievements
            | ComputedResourceKind::Aggregate
            | ComputedResourceKind::Review
            | ComputedResourceKind::Drilldown { .. }
            | ComputedResourceKind::OutlookSummary
            | ComputedResourceKind::OutlookReference { .. } => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        contexts,
        vec![
            (ScopeRef::Overall, String::from("match-1"), 4, Some(0)),
            (
                ScopeRef::Season {
                    season_master_id: String::from("season-1"),
                },
                String::from("match-1"),
                4,
                Some(0),
            ),
            (
                ScopeRef::Map {
                    map_master_id: String::from("map-1"),
                },
                String::from("match-1"),
                4,
                Some(0),
            ),
            (
                ScopeRef::SeasonMap {
                    season_master_id: String::from("season-1"),
                    map_master_id: String::from("map-1"),
                },
                String::from("match-1"),
                4,
                Some(0),
            ),
        ]
    );
}

#[test]
fn match_context_focus_is_complete_unique_and_within_the_aggregate() {
    let input = AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches: (1..=2)
            .flat_map(|match_index| (1..=4).map(move |player| row(match_index, player)))
            .collect(),
    };
    let resources = compute_all(&input);
    let aggregate_ids = item_ids(&overall_aggregate(&resources).payload);
    let context = match_context(&resources, &ScopeRef::Overall, "match-2");
    let focused = array(&context.payload, "/match/focusedItemIds");
    let focused_ids = focused
        .iter()
        .map(|id| id.as_str().expect("string focus ID"))
        .collect::<BTreeSet<_>>();

    assert_eq!(
        focused.len(),
        focused_ids.len(),
        "focused IDs must be unique"
    );
    let player_count = 4;
    let focused_items_per_player = 12;
    let match_summary_items = 1;
    assert_eq!(
        focused.len(),
        player_count * focused_items_per_player + match_summary_items,
        "the complete focus set must cover every player category and the match summary"
    );
    assert!(
        crate::payload::validate_computed(context).is_ok(),
        "the complete focus set must pass staging validation"
    );
    assert!(
        focused_ids
            .iter()
            .all(|item_id| aggregate_ids.contains(*item_id))
    );
    assert!(focused_ids.contains("strategy-point:match-2:member-1"));
    assert!(focused_ids.contains("revenue-rank:member-1:4:1"));
    assert!(focused_ids.contains("momentum:member-1:1:1"));
    assert!(focused_ids.contains("card-shop:member-1:no_destination_without_shop"));
    assert!(focused_ids.contains("trend:rank_cumulative_average:member-1:match-2"));
    assert!(focused_ids.contains("match:match-2"));
}

fn tied_rows(tied: i32) -> Vec<ComputedResource> {
    compute_all(&AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches: (1..=4)
            .map(|player| {
                let mut p = row(1, player);
                if player <= tied {
                    p.revenue_man_yen = 100;
                    p.incidents.destination = 2;
                }
                p
            })
            .collect(),
    })
}

#[test]
fn digest_counts_each_game_with_a_non_winning_revenue_leader_once() {
    const FLAG: &str = "revenue_top_no_win";
    // Without overrides, the fourth-place player alone has the highest revenue.
    for (tied, expected) in [
        (0, vec!["member-4"]),
        (1, vec![]),
        (2, vec!["member-2"]),
        (4, vec!["member-2", "member-3", "member-4"]),
    ] {
        let resources = tied_rows(tied);
        let context = &match_context(&resources, &ScopeRef::Overall, "match-1").payload;
        let players = array(context, "/match/features")
            .iter()
            .find(|feature| field(feature, "/featureCode") == FLAG)
            .map(|feature| field(feature, "/memberIds"));
        let flagged = !expected.is_empty();
        assert_eq!(players.cloned(), flagged.then(|| json!(expected)));
        let digest = field(&overall_aggregate(&resources).payload, "/matchDigest");
        assert_eq!(
            array(digest, "/recent/0/flags").contains(&json!(FLAG)),
            flagged,
            "tied={tied}"
        );
        assert_eq!(
            field(digest, "/flagCounts").get(FLAG).cloned(),
            flagged.then(|| json!(1))
        );
    }
}

#[test]
fn top_counts_include_all_equal_maxima_even_when_the_average_rank_is_an_integer() {
    for tied in [3, 4] {
        let resources = tied_rows(tied);
        let payload = &overall_aggregate(&resources).payload;
        for player in 1..=4 {
            let id = format!("member-{player}");
            let top = player <= tied;
            let metric = array(payload, "/metricsByPlayer")
                .iter()
                .find(|m| field(m, "/memberId") == &id)
                .expect("metric");
            let quality = |name: &str| {
                array(payload, "/dataQuality/items")
                    .iter()
                    .find(|q| field(q, "/memberId") == &id && field(q, "/metricId") == name)
                    .expect("quality")
            };
            let revenue = quality("revenueOutcome.topWinRate");
            let count = field(metric, "/nonRevenue/highRevenueTopCount");
            assert_eq!(count, &json!(u8::from(top)));
            assert_eq!(field(revenue, "/targetCount"), count);
            assert_eq!(field(revenue, "/hasTies"), &json!(top));
            assert_eq!(
                field(quality("destination.conversionDelta"), "/hasTies"),
                &json!(top)
            );
        }
    }
}

#[test]
fn revenue_matrix_focus_uses_the_same_bucket_without_rounding_the_evidence() {
    for (tied, average, bucket) in [(2, 1.5, 2), (3, 2.0, 2), (4, 2.5, 3)] {
        let resources = tied_rows(tied);
        let context = &match_context(&resources, &ScopeRef::Overall, "match-1").payload;
        assert_eq!(
            field(context, "/match/players/0/revenueRank").as_f64(),
            Some(average)
        );
        let id = format!("revenue-rank:member-1:{bucket}:1");
        let cells = array(
            &overall_aggregate(&resources).payload,
            "/revenueRankConversion/0/cells",
        );
        let cell = cells
            .iter()
            .find(|v| field(v, "/itemId") == &id)
            .expect("bucket");
        assert_eq!(field(cell, "/count"), 1);
        assert_eq!(field(cell, "/rate").as_f64(), Some(1.0));
        assert_eq!(field(cell, "/hasRevenueTie"), true);
        assert!(
            array(context, "/match/focusedItemIds").contains(&json!(id)),
            "the selected game must highlight its own cell"
        );
        assert_eq!(
            cells
                .iter()
                .filter(|v| field(v, "/hasRevenueTie") == true)
                .count(),
            1
        );
    }
}

fn gap_feature_input(winner_gaps: &[i32]) -> AnalysisInput {
    let player_matches = (1_i32..)
        .zip(winner_gaps)
        .flat_map(|(match_index, winner_gap)| {
            (1..=4).map(move |player| {
                let mut value = row(match_index, player);
                if match_index > 2 {
                    value.season_master_id = String::from("season-2");
                }
                value.total_assets_man_yen = match player {
                    1 => 10_000 + winner_gap,
                    2 => 10_000,
                    3 => 5_000,
                    _ => 0,
                };
                value
            })
        })
        .collect();
    AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches,
    }
}

fn is_gap(code: &str) -> bool {
    matches!(code, "close_finish" | "asset_blowout")
}

fn gap_features<'a>(
    resources: &'a [ComputedResource],
    scope: &ScopeRef,
    match_id: &str,
) -> Vec<&'a str> {
    let context = match_context(resources, scope, match_id);
    array(&context.payload, "/match/features")
        .iter()
        .map(|feature| {
            field(feature, "/featureCode")
                .as_str()
                .expect("feature code")
        })
        .filter(|code| is_gap(code))
        .collect()
}

#[test]
fn match_context_gap_features_use_title_wide_quartiles_in_every_scope() {
    // First-to-second gaps 100..8,000 put P25 at 1,525; first-to-last gaps 10,100..18,000 put
    // P75 at 15,000. Season 2 alone has two matches, so it still needs the title-wide cut points.
    let resources = compute_all(&gap_feature_input(&[100, 2_000, 4_000, 8_000]));
    let season = |id: &str| ScopeRef::Season {
        season_master_id: String::from(id),
    };

    for scope in [ScopeRef::Overall, season("season-1")] {
        assert_eq!(
            gap_features(&resources, &scope, "match-1"),
            ["close_finish"]
        );
        assert!(gap_features(&resources, &scope, "match-2").is_empty());
    }
    for scope in [ScopeRef::Overall, season("season-2")] {
        assert!(gap_features(&resources, &scope, "match-3").is_empty());
        assert_eq!(
            gap_features(&resources, &scope, "match-4"),
            ["asset_blowout"]
        );
    }

    let aggregate = overall_aggregate(&resources);
    let overall_flags = array(&aggregate.payload, "/matchDigest/recent")
        .iter()
        .map(|row| {
            array(row, "/flags")
                .iter()
                .map(|flag| flag.as_str().expect("string flag"))
                .filter(|code| is_gap(code))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let overall_features = (1..=4)
        .map(|index| gap_features(&resources, &ScopeRef::Overall, &format!("match-{index}")))
        .collect::<Vec<_>>();
    assert_eq!(overall_flags, overall_features);
}

#[test]
fn match_context_gap_features_need_three_title_matches() {
    let resources = compute_all(&gap_feature_input(&[0, 200_000]));

    for match_id in ["match-1", "match-2"] {
        assert!(gap_features(&resources, &ScopeRef::Overall, match_id).is_empty());
    }
}

#[test]
fn match_context_players_are_presented_in_result_order() {
    let input = AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches: (1..=4)
            .map(|player| {
                let mut value = row(1, player);
                value.rank = 5 - player;
                value
            })
            .collect(),
    };
    let resources = compute_all(&input);
    let context = match_context(&resources, &ScopeRef::Overall, "match-1");
    let ranks = array(&context.payload, "/match/players")
        .iter()
        .map(|player| field(player, "/rank").as_i64().expect("integer rank"))
        .collect::<Vec<_>>();
    assert_eq!(ranks, vec![1, 2, 3, 4]);
}

#[test]
fn event_history_preserves_chronology_instead_of_identifier_order() {
    let mut first = row(1, 1);
    first.held_event_id = String::from("event-z");
    let mut second = row(2, 1);
    second.held_event_id = String::from("event-a");
    let rows = [&first, &second];

    let history = drilldown::rank_history_payload(&rows);
    let events = array(&history, "/eventRows");

    assert_eq!(
        events
            .iter()
            .filter_map(|event| event.get("heldEventId").and_then(Value::as_str))
            .collect::<Vec<_>>(),
        vec!["event-z", "event-a"]
    );
    assert_eq!(
        events.first().and_then(|event| event.get("eventRankDelta")),
        Some(&json!(null))
    );
    assert_eq!(
        events
            .get(1)
            .and_then(|event| event.get("cumulativeAverageDelta")),
        Some(&json!(0.0))
    );
}

#[test]
fn event_history_uses_match_order_across_interleaved_events() {
    let opening = row(1, 1);
    let mut intervening = row(2, 1);
    intervening.match_no_in_event = 1;
    intervening.rank = 2;
    let mut closing = row(3, 1);
    closing.held_event_id.clone_from(&opening.held_event_id);
    closing.match_no_in_event = 2;
    closing.rank = 4;

    let history = &drilldown::rank_history_payload(&[&opening, &intervening, &closing]);
    let first = field(history, "/eventRows/0");
    let latest = field(history, "/eventRows/1");
    assert_eq!(field(first, "/ranks"), &json!([1, 4]));
    assert_eq!(field(first, "/eventRankDelta"), 3);
    assert!(
        field(first, "/cumulativeAverageBefore").is_null(),
        "no previous match at opening"
    );
    assert_eq!(
        field(first, "/cumulativeAverageAfter"),
        field(history, "/matchRows/2/cumulativeAverageRank")
    );
    assert_eq!(
        field(latest, "/cumulativeAverageBefore"),
        field(history, "/matchRows/0/cumulativeAverageRank")
    );
    assert_eq!(
        field(latest, "/cumulativeAverageAfter"),
        field(history, "/matchRows/1/cumulativeAverageRank")
    );
    assert_eq!(field(latest, "/eventAverageRankDelta"), -0.5);
    assert_eq!(field(latest, "/cumulativeAverageDelta"), 0.5);
    assert_eq!(field(latest, "/changeDirection"), "declined");
    assert_eq!(
        field(history, "/summary/latestHeldEventAverageRankDelta"),
        0.5
    );
}

#[test]
fn play_order_drilldown_compares_member_against_whole_scope_baseline() {
    let mut rows = (1..=2)
        .flat_map(|match_index| {
            (1..=4).map(move |player| {
                let mut value = row(match_index, player);
                if match_index == 2 {
                    value.play_order = match player {
                        1 => 2,
                        2 => 1,
                        _ => player,
                    };
                    value.rank = player % 4 + 1;
                }
                value
            })
        })
        .collect::<Vec<_>>();
    rows.sort_by(|left, right| left.played_at.cmp(&right.played_at));
    let resources = compute_all(&AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches: rows,
    });
    let drilldown = overall_drilldown(
        &resources,
        "member-1",
        DrilldownMetric::PlayOrderRankHistory,
    );

    assert_eq!(
        drilldown.and_then(|payload| payload.pointer("/payload/rows/0/baselineRankAverage")),
        Some(&json!(2.0))
    );
    assert_eq!(
        drilldown.and_then(|payload| payload.pointer("/payload/rows/0/baselineDelta")),
        Some(&json!(-1.0))
    );
    assert_eq!(
        drilldown.and_then(|payload| payload.pointer("/payload/summary/bestPlayOrder")),
        Some(&json!(null))
    );
}

proptest! {
    #![proptest_config(crate::property_config())]

    #[test]
    fn asset_bins_count_each_player_once_in_the_advertised_interval(
        values in uniform4(i32::MIN..=i32::MAX),
    ) {
        let histogram = assets_histogram(values);
        let bins = array(&histogram, "/bins");
        assert_ordered_bins(bins);
        for (player, assets) in (1..=4).zip(values) {
            let counts = histogram_counts_for(&histogram, &format!("member-{player}"));
            prop_assert_eq!(counts.iter().sum::<u64>(), 1);
            let bin = bins.iter().zip(counts).find(|(_, count)| *count == 1)
                .map(|(bin, _)| bin).expect("one occupied bin");
            let lower = field(bin, "/lowerInclusive").as_i64().expect("lower bound");
            let upper = field(bin, "/upperExclusive");
            prop_assert!(lower <= i64::from(assets));
            prop_assert!(upper.is_null() || i64::from(assets) < upper.as_i64().expect("upper bound"));
        }
    }

    #[test]
    fn revenue_histogram_partitions_each_players_history(
        games in proptest::collection::vec(
            uniform4(proptest::prop_oneof![-2..=2, i32::MIN..=i32::MAX]), 1..=12
        ),
    ) {
        let owned = revenue_rows(&games);
        let rows = owned.iter().collect::<Vec<_>>();
        let players = ordered_member_ids(&rows);
        let histogram = trends::revenue_histogram(&rows, &players, |entry| entry.revenue_man_yen);
        let bins = array(&histogram, "/bins");
        prop_assert!(bins.len() <= 7);
        assert_ordered_bins(bins);
        let mut total = 0;
        for player in players {
            let counts = histogram_counts_for(&histogram, &player);
            let player_total = counts.iter().sum::<u64>();
            prop_assert_eq!(player_total, u64::try_from(games.len()).expect("game count"));
            total += player_total;
            for (bin, count) in bins.iter().zip(counts) {
                let lower = field(bin, "/lowerInclusive").as_i64().expect("lower bound");
                let upper = field(bin, "/upperExclusive").as_i64();
                let expected = rows.iter().filter(|row| {
                    let revenue = i64::from(row.revenue_man_yen);
                    row.member_id == player && lower <= revenue && upper.is_none_or(|end| revenue < end)
                }).count();
                prop_assert_eq!(count, u64::try_from(expected).expect("bin count"));
            }
        }
        prop_assert_eq!(total, u64::try_from(rows.len()).expect("player-match count"));
    }
}

#[test]
fn asset_histogram_separates_mixed_values_within_the_seven_bin_contract() {
    let histogram = assets_histogram_for_rows(&[
        (1, 1, -5),
        (2, 1, 5),
        (1, 2, 0),
        (2, 2, -2),
        (1, 3, 1),
        (2, 3, 50),
        (1, 4, -1),
        (2, 4, 100),
    ]);
    let bins = array(&histogram, "/bins");
    assert_eq!(bins.len(), 7);
    assert!(
        bins.iter().take(2).all(|bin| {
            bin.get("lowerInclusive")
                .and_then(Value::as_i64)
                .is_some_and(|lower| lower <= 0)
                && bin
                    .get("upperExclusive")
                    .and_then(Value::as_i64)
                    .is_some_and(|upper| upper <= 1)
        }),
        "the first two bins must stay on the nonpositive side"
    );
    assert!(
        bins.iter().skip(2).all(|bin| {
            bin.get("lowerInclusive")
                .and_then(Value::as_i64)
                .is_some_and(|lower| lower >= 1)
        }),
        "the final five bins must stay on the positive side"
    );
    assert_ordered_bins(bins);
    for (player, expected_nonpositive_count) in (1..=4).zip([1_u64, 2, 0, 1]) {
        let counts = histogram_counts_for(&histogram, &format!("member-{player}"));
        assert_eq!(counts.iter().sum::<u64>(), 2);
        let nonpositive_count = counts.iter().take(2).sum::<u64>();
        assert_eq!(nonpositive_count, expected_nonpositive_count);
    }
}

#[test]
fn asset_histogram_uses_up_to_six_bins_for_nonpositive_values_only() {
    let histogram = assets_histogram([-60, -40, -20, 0]);
    let bins = array(&histogram, "/bins");
    assert_eq!(bins.len(), 6);
    assert!(
        bins.iter().all(|bin| {
            bin.get("lowerInclusive")
                .and_then(Value::as_i64)
                .is_some_and(|lower| lower <= 0)
                && bin
                    .get("upperExclusive")
                    .and_then(Value::as_i64)
                    .is_some_and(|upper| upper <= 1)
        }),
        "nonpositive-only bins must not include positive values"
    );
    for player in 1..=4 {
        let counts = histogram_counts_for(&histogram, &format!("member-{player}"));
        assert_eq!(counts.iter().sum::<u64>(), 1);
    }
}

#[test]
fn asset_histogram_uses_positive_bins_only_when_all_values_are_positive() {
    let histogram = assets_histogram([1, 10, 20, 30]);
    let bins = array(&histogram, "/bins");
    assert_eq!(bins.len(), 6);
    assert!(
        bins.iter().all(|bin| {
            bin.get("lowerInclusive")
                .and_then(Value::as_i64)
                .is_some_and(|lower| lower >= 1)
        }),
        "positive-only input must not create a nonpositive bin"
    );
    for player in 1..=4 {
        let counts = histogram_counts_for(&histogram, &format!("member-{player}"));
        assert_eq!(counts.iter().sum::<u64>(), 1);
    }
}

#[test]
fn all_zero_asset_histogram_uses_one_meaningful_bin() {
    assert_only_zero_bin(&assets_histogram([0; 4]));
}

#[test]
fn nonpositive_values_do_not_change_positive_asset_bin_boundaries() {
    let first = assets_histogram([-5, 0, 10, 100]);
    let second = assets_histogram([-500_000, -20_000, 10, 100]);
    let positive_bins = |histogram: &Value| {
        let bins = array(histogram, "/bins")
            .iter()
            .filter(|bin| field(bin, "/lowerInclusive").as_i64().expect("lower bound") >= 1)
            .cloned()
            .collect::<Vec<_>>();
        assert!(!bins.is_empty(), "fixture includes positive assets");
        bins
    };
    assert_eq!(positive_bins(&first), positive_bins(&second));
}

#[test]
fn asset_style_preserves_gaps_larger_than_i32() {
    let player_matches = (1..=4)
        .zip([i32::MAX, i32::MIN + 2, i32::MIN + 1, i32::MIN])
        .map(|(player, assets)| {
            let mut entry = row(1, player);
            entry.total_assets_man_yen = assets;
            entry
        })
        .collect();
    let resources = compute_all(&AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches,
    });
    let aggregate = overall_aggregate(&resources);
    crate::payload::validate_computed(aggregate).expect("valid aggregate with full-range gaps");
    let styles = field(&aggregate.payload, "/assetStyleProfiles");
    assert_eq!(field(styles, "/blowoutWinThreshold"), 4_294_967_293_i64);
    assert_eq!(field(styles, "/nearMissSecondThreshold"), 4_294_967_293_i64);
    assert_eq!(field(styles, "/heavyLossThreshold"), 4_294_967_295_i64);
    for (index, metric, gap) in [
        (0, "winMedianMargin", 4_294_967_293.0),
        (1, "secondMedianGap", 4_294_967_293.0),
        (2, "lowerHalfMedianGap", 4_294_967_294.0),
        (3, "lowerHalfMedianGap", 4_294_967_295.0),
    ] {
        assert_eq!(
            field(styles, &format!("/entries/{index}/metrics/{metric}")),
            gap
        );
    }
}

fn revenue_rows(games: &[[i32; 4]]) -> Vec<PlayerMatchInput> {
    (1..)
        .zip(games)
        .flat_map(|(game, values)| {
            (1..=4).zip(values).map(move |(player, revenue)| {
                let mut value = row(game, player);
                value.revenue_man_yen = *revenue;
                value
            })
        })
        .collect()
}

fn revenue_histogram(values: [i32; 4]) -> Value {
    let resources = compute_all(&AnalysisInput {
        game_title_id: String::from("title-1"),
        input_revision: 1,
        player_matches: revenue_rows(&[values]),
    });
    let aggregate = overall_aggregate(&resources);
    crate::payload::validate_computed(aggregate).expect("publishable revenue histogram");
    field(&aggregate.payload, "/histograms/revenue").clone()
}

#[test]
fn revenue_histogram_keeps_values_below_the_fifth_percentile() {
    let histogram = revenue_histogram([100, 200, 300, 400]);
    let bins = array(&histogram, "/bins");
    assert_ordered_bins(bins);
    let counts = histogram_counts_for(&histogram, "member-1");
    assert_eq!(counts.first(), Some(&1), "the lowest revenue is included");
    assert_eq!(
        field(bins.first().expect("first bin"), "/lowerInclusive"),
        100
    );
}

#[test]
fn revenue_histogram_uses_one_bin_for_tied_extreme_values() {
    for revenue in [i32::MIN, i32::MAX] {
        let histogram = revenue_histogram([revenue; 4]);
        for player in 1..=4 {
            assert_eq!(
                histogram_counts_for(&histogram, &format!("member-{player}")),
                [1]
            );
        }
    }
}

#[test]
fn revenue_histogram_isolates_zero_from_positive_and_negative_values() {
    for values in [
        [-5, 0, 1, 5],
        [-100, 0, 80, 100],
        [i32::MIN, 0, 1, i32::MAX],
        [-1, 0, -1, 0],
        [0, 1, 2, 1],
    ] {
        assert_isolated_revenue_zero(&revenue_histogram(values), values);
    }
}

fn assert_isolated_revenue_zero(histogram: &Value, values: [i32; 4]) {
    let bins = array(histogram, "/bins");
    assert!(bins.len() <= 7, "histogram must stay within the bin limit");
    assert_ordered_bins(bins);
    let (zero_index, zero) = bins
        .iter()
        .enumerate()
        .find(|(_, bin)| field(bin, "/lowerInclusive") == 0 && field(bin, "/upperExclusive") == 1)
        .expect("a dedicated zero bin");
    assert_eq!(field(zero, "/index"), zero_index);
    assert_eq!(array(histogram, "/series").len(), 4);
    for (player, revenue) in (1..=4).zip(values) {
        let counts = histogram_counts_for(histogram, &format!("member-{player}"));
        assert_eq!(counts.iter().sum::<u64>(), 1);
        assert_eq!(
            counts.get(zero_index),
            Some(&u64::from(revenue == 0)),
            "only zero revenue belongs in the dedicated bin"
        );
    }
}

#[test]
fn all_zero_revenue_produces_only_the_dedicated_bin() {
    assert_only_zero_bin(&revenue_histogram([0; 4]));
}

fn assert_only_zero_bin(histogram: &Value) {
    assert_eq!(
        field(histogram, "/bins"),
        &json!([{
            "index": 0,
            "lowerInclusive": 0,
            "upperExclusive": 1,
            "label": "0〜0",
        }])
    );
    assert_eq!(array(histogram, "/series").len(), 4);
    for player in 1..=4 {
        assert_eq!(
            histogram_counts_for(histogram, &format!("member-{player}")),
            [1]
        );
    }
}

fn owner_example_input() -> AnalysisInput {
    AnalysisInput {
        game_title_id: String::from("title-owner"),
        input_revision: 1,
        player_matches: [[1, 2, 3, 4], [3, 1, 4, 2], [4, 3, 2, 1]]
            .into_iter()
            .zip(1..=3)
            .flat_map(|(ranks, index)| {
                ranks.into_iter().zip(1..=4).map(move |(rank, player)| {
                    let mut value = row(index, player);
                    value.rank = rank;
                    value.owner_member_id =
                        String::from(if index == 3 { "member-2" } else { "member-1" });
                    value.total_assets_man_yen = if index == 1 { -100 } else { 300 };
                    value.revenue_man_yen = if index == 1 { 0 } else { 20 };
                    value.incidents.destination = if index == 2 { 2 } else { 0 };
                    value.incidents.suri_no_ginji = if index == 2 { 3 } else { 0 };
                    value
                })
            })
            .collect(),
    }
}

#[test]
fn owner_comparison_matches_the_hand_calculated_example_and_correction() {
    let mut input = owner_example_input();
    let initial = compute_all(&input);
    let before = overall_aggregate(&initial);
    crate::payload::validate_computed(before).expect("valid initial aggregate");
    let comparison = field(&before.payload, "/ownerComparison");
    assert_eq!(field(comparison, "/recordedOwnerCount"), 2);
    assert_eq!(
        field(comparison, "/owners"),
        &json!([
            {"memberId":"member-1","targetCount":2,"qualityStatus":"reference"},
            {"memberId":"member-2","targetCount":1,"qualityStatus":"reference"},
            {"memberId":"member-3","targetCount":0,"qualityStatus":"no_target"},
            {"memberId":"member-4","targetCount":0,"qualityStatus":"no_target"}
        ])
    );
    for (index, (a, b)) in [(2.0, 4.0), (1.5, 3.0), (3.5, 2.0), (3.0, 1.0)]
        .into_iter()
        .enumerate()
    {
        assert_eq!(
            field(comparison, &format!("/rows/{index}/cells/0/rank/average")),
            a
        );
        assert_eq!(
            field(comparison, &format!("/rows/{index}/cells/1/rank/average")),
            b
        );
        assert!(field(comparison, &format!("/rows/{index}/cells/2/rank/average")).is_null());
    }
    let first = field(comparison, "/rows/0/cells/0");
    assert_eq!(field(first, "/assets/average"), 100.0);
    assert_eq!(field(first, "/revenue/average"), 10.0);
    assert_eq!(
        field(first, "/destination"),
        &json!({"count":2,"average":1.0})
    );
    assert_eq!(
        field(first, "/ginji"),
        &json!({"count":3,"average":1.5,"encounterMatches":1,"encounterRate":0.5})
    );
    assert_eq!(field(comparison, "/rows/0/cells/1/ginji/average"), 0.0);
    assert_eq!(
        field(comparison, "/rows/0/cells/2/ginji/average"),
        &Value::Null
    );
    for value in &mut input.player_matches {
        if value.match_id == "match-2" {
            value.owner_member_id = String::from("member-2");
        }
    }
    let corrected = compute_all(&input);
    let after = overall_aggregate(&corrected);
    crate::payload::validate_computed(after).expect("valid corrected aggregate");
    assert_eq!(
        field(&after.payload, "/metricsByPlayer"),
        field(&before.payload, "/metricsByPlayer")
    );
    assert_eq!(
        field(
            &after.payload,
            "/ownerComparison/rows/0/cells/0/rank/average"
        ),
        1.0
    );
    assert_eq!(
        field(
            &after.payload,
            "/ownerComparison/rows/0/cells/1/rank/average"
        ),
        3.5
    );
    input.player_matches.reverse();
    assert_eq!(
        overall_aggregate(&compute_all(&input)).payload,
        after.payload
    );
}

#[test]
fn owner_quality_uses_its_own_zero_one_two_three_match_denominator() {
    let input = AnalysisInput {
        game_title_id: String::from("title-owner"),
        input_revision: 1,
        player_matches: (1..=6)
            .flat_map(|index| {
                (1..=4).map(move |player| {
                    let mut value = row(index, player);
                    value.owner_member_id = format!(
                        "member-{}",
                        if index <= 3 {
                            1
                        } else if index <= 5 {
                            2
                        } else {
                            3
                        }
                    );
                    value
                })
            })
            .collect(),
    };
    let resources = compute_all(&input);
    let aggregates = resources
        .iter()
        .filter(|r| r.kind == ComputedResourceKind::Aggregate)
        .collect::<Vec<_>>();
    assert_eq!(
        aggregates.len(),
        4,
        "overall, season, map, and season-map scopes"
    );
    for aggregate in aggregates {
        crate::payload::validate_computed(aggregate).expect("valid owner aggregate");
        let statuses = array(&aggregate.payload, "/ownerComparison/owners")
            .iter()
            .map(|owner| {
                field(owner, "/qualityStatus")
                    .as_str()
                    .expect("quality status")
            })
            .collect::<Vec<_>>();
        assert_eq!(statuses, ["ok", "reference", "reference", "no_target"]);
    }
}

#[test]
#[expect(
    clippy::panic,
    reason = "a missing mutation target invalidates the semantic test fixture"
)]
fn owner_semantic_validator_rejects_inconsistent_counts_references_and_ratios() {
    let resources = compute_all(&owner_example_input());
    let original = overall_aggregate(&resources);
    crate::payload::validate_computed(original).expect("valid aggregate before mutation");
    for (path, value) in [
        ("/recordedOwnerCount", json!(1)),
        ("/owners/0/targetCount", json!(3)),
        ("/owners/0/qualityStatus", json!("ok")),
        ("/owners/0/memberId", json!("member-2")),
        ("/rows/0/memberId", json!("member-2")),
        ("/rows/0/cells/0/ownerMemberId", json!("member-2")),
        ("/rows/0/cells/0/rank/distribution/0/count", json!(2)),
        ("/rows/0/cells/0/rank/average", json!(1.99)),
        ("/rows/0/cells/0/ginji/average", json!(3.0)),
        ("/rows/0/cells/0/ginji/encounterMatches", json!(2)),
        ("/rows/0/cells/0/ginji/encounterRate", json!(0.49)),
        ("/rows/0/cells/0/destination/average", json!(0.5)),
        ("/rows/0/cells/2/assets/average", json!(0.0)),
        ("/rows/0/cells/2/destination/count", json!(1)),
    ] {
        let mut resource = original.clone();
        *resource
            .payload
            .pointer_mut(&format!("/ownerComparison{path}"))
            .unwrap_or_else(|| panic!("missing mutation path: {path}")) = value;
        assert!(
            crate::payload::validate_computed(&resource).is_err(),
            "accepted invalid owner value at {path}"
        );
    }
}
