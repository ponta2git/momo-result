use serde_json::{Value, json};

use crate::{
    competition_rank::calculate_by_match as competition_ranks_by_match,
    contract::{AGGREGATE_SCHEMA_VERSION, ScopeRef},
    expected_rank_gap::ExpectedRankGap,
    model::{PlayerMatchInput, PlayerMatchesByMember},
    outcome_model::OutcomeModelAnalysis,
    radar::RadarAggregate,
};

use super::{
    grouping::MatchGroup,
    metrics::{
        leader_summary, play_order_comparison, player_metrics, rank_distribution, recent_ranks,
        revenue_rank_conversion, strategy_scatter,
    },
    panels::{
        asset_style_profiles, card_shop_destination, head_to_head, momentum_switch,
        performance_profiles,
    },
    presentation::{member_ref_json, object, scope_summary_json},
    quality::{data_quality, highlights, quality_summary},
    signals::rank_spread_signal,
    trends::{asset_histogram, match_digest, match_no_in_event, revenue_histogram, trends},
};

#[expect(
    clippy::too_many_arguments,
    reason = "one scoped calculation passes its existing analyses and immutable radar result to the payload owner"
)]
pub(super) fn aggregate(
    game_title_id: &str,
    scope: &ScopeRef,
    rows: &[&PlayerMatchInput],
    players: &[String],
    player_matches_by_member: &PlayerMatchesByMember<'_>,
    groups: &[MatchGroup<'_>],
    outcome_model: &OutcomeModelAnalysis,
    expected_rank_gap: &ExpectedRankGap<'_>,
    player_radar: &RadarAggregate,
) -> Value {
    let revenue_ranks = competition_ranks_by_match(rows, |row| row.revenue_man_yen);
    let asset_ranks = competition_ranks_by_match(rows, |row| row.total_assets_man_yen);
    let destination_ranks = competition_ranks_by_match(rows, |row| row.incidents.destination);
    let metrics = player_metrics(
        players,
        player_matches_by_member,
        rows,
        &revenue_ranks,
        &destination_ranks,
    );
    let rank_distribution = rank_distribution(players, player_matches_by_member);
    let recent_ranks = recent_ranks(players, player_matches_by_member);
    let trends = trends(players, player_matches_by_member);
    let head_to_head = head_to_head(players, groups);
    let momentum = momentum_switch(players, player_matches_by_member);
    let performance = performance_profiles(players, player_matches_by_member);
    let asset_styles = asset_style_profiles(players, player_matches_by_member, rows);
    let match_digest = match_digest(groups);
    let quality_items = data_quality(
        players,
        player_matches_by_member,
        &revenue_ranks,
        &destination_ranks,
    );
    let quality_summary = quality_summary(&quality_items);
    let (leader_member_ids, rank_spread) = leader_summary(players, player_matches_by_member);

    object([
        ("schemaVersion", AGGREGATE_SCHEMA_VERSION.into()),
        ("playerRadar", json!(player_radar)),
        ("scope", scope_summary_json(scope, groups.len())),
        (
            "players",
            players
                .iter()
                .map(|member_id| member_ref_json(member_id))
                .collect::<Vec<_>>()
                .into(),
        ),
        (
            "summary",
            json!({
                "leaderMemberIds": leader_member_ids,
                "averageRankSpread": rank_spread,
                "rankSpreadSignal": rank_spread_signal(rank_spread, groups.len()),
                "totalGinjiCount": rows.iter().map(|row| i64::from(row.incidents.suri_no_ginji)).sum::<i64>(),
                "quality": quality_summary,
            }),
        ),
        ("metricsByPlayer", metrics.into()),
        ("rankDistribution", rank_distribution.into()),
        ("recentRanks", recent_ranks.into()),
        (
            "strategyScatter",
            strategy_scatter(groups, &revenue_ranks, &asset_ranks),
        ),
        (
            "playOrderComparison",
            play_order_comparison(players, player_matches_by_member).into(),
        ),
        (
            "ownerComparison",
            super::owner::build(rows, players).unwrap_or(Value::Null),
        ),
        (
            "revenueRankConversion",
            revenue_rank_conversion(players, player_matches_by_member, &revenue_ranks).into(),
        ),
        ("trends", trends.into()),
        (
            "histograms",
            json!({
                "assets": asset_histogram(rows, players, |row| row.total_assets_man_yen),
                "revenue": revenue_histogram(rows, players, |row| row.revenue_man_yen),
            }),
        ),
        ("headToHead", head_to_head),
        ("momentumSwitch", momentum.into()),
        ("performanceProfiles", performance),
        ("assetStyleProfiles", asset_styles),
        (
            "cardShopDestination",
            card_shop_destination(players, player_matches_by_member).into(),
        ),
        ("matchDigest", match_digest),
        ("matchNoInEvent", match_no_in_event(players, rows)),
        ("rankAnalysis", outcome_model.aggregate_json()),
        ("expectedRankGap", expected_rank_gap.aggregate_json()),
        (
            "highlights",
            highlights(players, player_matches_by_member).into(),
        ),
        (
            "dataQuality",
            object([
                ("items", quality_items.into()),
                ("summary", quality_summary),
            ]),
        ),
        ("source", json!({ "gameTitleId": game_title_id })),
    ])
}
