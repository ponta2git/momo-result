//! Pick observed examples close to each group's median, including a strict reversal if one exists.

use serde_json::{Value, json};

use super::{CompetitionRanks, Driver, PlayerMatchInput, driver_value, natural_value};

#[derive(Clone, Copy)]
struct Observation<'a> {
    row: &'a PlayerMatchInput,
    index: usize,
    score: f64,
    distance: f64,
}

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
) -> Option<Vec<Observation<'a>>> {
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
    items.sort_unstable_by(|left, right| left.score.total_cmp(&right.score));
    let median = f64::midpoint(
        items.get(items.len().checked_sub(1)? / 2)?.score,
        items.get(items.len() / 2)?.score,
    );
    for item in &mut items {
        item.distance = (item.score - median).abs();
    }
    Some(items)
}

/// Sweep the two sorted groups once. For each higher value, only the closest eligible
/// lower value can improve the pair. Equal scores are evidence for neither direction.
fn closest_pair<'a>(
    higher: &[Observation<'a>],
    lower: &[Observation<'a>],
) -> Option<(Observation<'a>, Observation<'a>)> {
    let mut remaining = lower.iter().copied().peekable();
    let mut closest = None::<Observation<'_>>;
    higher
        .iter()
        .copied()
        .filter_map(|high| {
            while let Some(low) = remaining.next_if(|low| low.score < high.score) {
                if closest.is_none_or(|old| {
                    low.distance
                        .total_cmp(&old.distance)
                        .then_with(|| old.index.cmp(&low.index))
                        .is_lt()
                }) {
                    closest = Some(low);
                }
            }
            closest.map(|low| (high, low))
        })
        .min_by(|(a, b), (c, d)| {
            (a.distance + b.distance)
                .total_cmp(&(c.distance + d.distance))
                .then_with(|| c.index.min(d.index).cmp(&a.index.min(b.index)))
                .then_with(|| c.index.max(d.index).cmp(&a.index.max(b.index)))
        })
}

fn pair_json(driver: Driver, positive: Observation<'_>, negative: Observation<'_>) -> Value {
    let example = |item: Observation<'_>| {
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
