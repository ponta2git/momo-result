use std::collections::BTreeMap;

use serde_json::{Value, json};

use crate::{
    competition_rank::{CompetitionRanks, Standing, standing_for},
    model::PlayerMatchInput,
    stats::{average, quality_status, rate},
};

pub(super) fn highlights(
    players: &[String],
    player_matches_by_member: &BTreeMap<String, Vec<&PlayerMatchInput>>,
) -> Vec<Value> {
    let metrics = [
        ("rank.average", false),
        ("assets.average", true),
        ("revenue.average", true),
        ("podium.rate", true),
    ];
    metrics
        .into_iter()
        .filter_map(|(metric_id, larger_is_better)| {
            let values = players.iter().filter_map(|member_id| {
                let rows = player_matches_by_member.get(member_id).map_or(&[][..], Vec::as_slice);
                let value = match metric_id {
                    "rank.average" => average(rows.iter().map(|row| f64::from(row.rank))),
                    "assets.average" => average(rows.iter().map(|row| f64::from(row.total_assets_man_yen))),
                    "revenue.average" => average(rows.iter().map(|row| f64::from(row.revenue_man_yen))),
                    _ => rate(rows.iter().filter(|row| row.rank <= 2).count(), rows.len()),
                };
                value.map(|value| (member_id, value, rows.len()))
            }).collect::<Vec<_>>();
            if values.is_empty() { return None; }
            let best = if larger_is_better { values.iter().map(|value| value.1).fold(f64::NEG_INFINITY, f64::max) } else { values.iter().map(|value| value.1).fold(f64::INFINITY, f64::min) };
            Some(json!({
                "highlightId": format!("highlight:{metric_id}"),
                "metricId": metric_id,
                "leaderMemberIds": values.iter().filter(|value| (value.1 - best).abs() < 1e-12).map(|value| value.0).collect::<Vec<_>>(),
                "value": best,
                "targetCount": values.iter().map(|value| value.2).min().unwrap_or(0),
                "qualityStatus": quality_status(values.iter().map(|value| value.2).min().unwrap_or(0)),
            }))
        })
        .collect()
}

pub(super) fn data_quality(
    players: &[String],
    player_matches_by_member: &BTreeMap<String, Vec<&PlayerMatchInput>>,
    revenue_ranks: &CompetitionRanks<'_>,
    destination_ranks: &CompetitionRanks<'_>,
) -> Vec<Value> {
    let metric_ids = [
        "rank.average",
        "rank.distribution",
        "assets.average",
        "revenue.average",
        "podium.rate",
        "ginji.encounterRate",
        "destination.conversionDelta",
        "revenueOutcome.topWinRate",
    ];
    players
        .iter()
        .flat_map(|member_id| {
            let rows = player_matches_by_member
                .get(member_id)
                .map_or(&[][..], Vec::as_slice);
            let mut revenue_ties = false;
            let mut top_count = 0;
            let mut top_ties = false;
            for standing in rows
                .iter()
                .filter_map(|row| standing_for(revenue_ranks, row))
            {
                revenue_ties |= standing.is_tied();
                if standing.is_top() {
                    top_count += 1;
                    top_ties |= standing.is_tied();
                }
            }
            let destination_ties = rows
                .iter()
                .any(|row| standing_for(destination_ranks, row).is_some_and(Standing::is_tied));
            metric_ids.into_iter().map(move |metric_id| {
                let (target_count, has_ties) = match metric_id {
                    "revenueOutcome.topWinRate" => (top_count, top_ties),
                    "revenue.average" => (rows.len(), revenue_ties),
                    "destination.conversionDelta" => (rows.len(), destination_ties),
                    _ => (rows.len(), false),
                };
                json!({
                    "metricId": metric_id,
                    "memberId": member_id,
                    "denominator": rows.len(),
                    "targetCount": target_count,
                    "qualityStatus": quality_status(target_count),
                    "hasTies": has_ties,
                })
            })
        })
        .collect()
}

pub(super) fn quality_summary(items: &[Value]) -> Value {
    let count = |status: &str| {
        items
            .iter()
            .filter(|item| item.get("qualityStatus").and_then(Value::as_str) == Some(status))
            .count()
    };
    json!({ "okCount": count("ok"), "referenceCount": count("reference"), "noTargetCount": count("no_target") })
}
