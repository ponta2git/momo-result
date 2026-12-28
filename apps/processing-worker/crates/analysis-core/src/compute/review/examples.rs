//! Pick observed examples close to each group's median, including a strict reversal if one exists.

use serde_json::{Value, json};

use super::{CompetitionRanks, Driver, PlayerMatchInput, driver_value, natural_value};

use crate::compute::examples::{Observation, closest_pair, sort_by_score};

pub(super) fn pairs(
    driver: Driver,
    positive: &[&PlayerMatchInput],
    negative: &[&PlayerMatchInput],
    baseline: &[&PlayerMatchInput],
    ranks: &CompetitionRanks<'_>,
) -> Option<Value> {
    let good = observations(positive, baseline, driver, ranks)?;
    let other = observations(negative, baseline, driver, ranks)?;
    let (positive_example, negative_example) = closest_pair(&good, &other)?;
    let counter = closest_pair(&other, &good)
        .map(|(lower_result, better_result)| pair_json(driver, better_result, lower_result));
    Some(json!({
        "supporting": pair_json(driver, positive_example, negative_example),
        "counter": counter,
    }))
}

fn observations<'a>(
    group: &[&'a PlayerMatchInput],
    baseline: &[&PlayerMatchInput],
    driver: Driver,
    ranks: &CompetitionRanks<'_>,
) -> Option<Vec<Observation<&'a PlayerMatchInput>>> {
    // The outcome split preserves scope order. Resolve one-based scope indices in a single pass.
    let mut matches = baseline.iter().enumerate();
    let mut items = Vec::with_capacity(group.len());
    for &row in group {
        let (position, _) = matches.find(|(_, item)| item.match_id == row.match_id)?;
        items.push(Observation {
            row,
            index: position.checked_add(1)?,
            score: driver_value(driver, row, ranks)?,
            distance: 0.0,
        });
    }
    sort_by_score(&mut items)?;
    Some(items)
}

fn pair_json(
    driver: Driver,
    positive: Observation<&PlayerMatchInput>,
    negative: Observation<&PlayerMatchInput>,
) -> Value {
    let example = |item: Observation<&PlayerMatchInput>| {
        json!({
            "matchId": item.row.match_id,
            "matchIndex": item.index,
            "playedAt": item.row.played_at,
            "rank": item.row.rank,
            "value": natural_value(driver, item.score),
        })
    };
    json!({ "positive": example(positive), "negative": example(negative) })
}
