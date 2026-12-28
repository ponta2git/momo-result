//! Reconcile the published comparison groups, examples and cards without re-scoring candidates.

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;
use serde_json::Value;

use super::{EvidenceReference, PayloadError, array, required_string, required_u64};
use crate::{
    compute::{review_classification, review_metrics},
    stats::PairCounts,
};

const REVENUE_RANK: &str = "playbook.driver.revenueRankScore";

fn ensure(valid: bool) -> Result<(), PayloadError> {
    valid.then_some(()).ok_or(PayloadError::InvalidSchema)
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a Value, PayloadError> {
    value.get(key).ok_or(PayloadError::InvalidSchema)
}

fn number(value: &Value, key: &str) -> Result<f64, PayloadError> {
    field(value, key)?
        .as_f64()
        .ok_or(PayloadError::InvalidSchema)
}

fn difference(metric: &str, positive: f64, negative: f64) -> Result<f64, PayloadError> {
    if metric == REVENUE_RANK {
        ensure((1.0..=4.0).contains(&positive) && (1.0..=4.0).contains(&negative))?;
    }
    Ok(match metric {
        REVENUE_RANK | "playbook.driver.minusStationAvoidance" => negative - positive,
        _ => positive - negative,
    })
}

struct GroupCounts {
    count: u64,
    ginji: u64,
    accident: u64,
}

fn group_counts(group: &Value, category: &str) -> Result<GroupCounts, PayloadError> {
    let count = required_u64(group.get("count"))?;
    let ginji = required_u64(group.get("ginjiOnly"))?;
    let minus = required_u64(group.get("minusOnly"))?;
    let both = required_u64(group.get("both"))?;
    // The schema bounds every count to one million.
    ensure(count > 0 && ginji + minus + both <= count)?;
    match category {
        "ginji" => ensure(ginji + both == count)?,
        "accident" => ensure(ginji + minus + both == count)?,
        _ => {}
    }
    Ok(GroupCounts {
        count,
        ginji: ginji + both,
        accident: ginji + minus + both,
    })
}

fn counts(metric: &Value, key: &str) -> Result<PairCounts, PayloadError> {
    let counts = PairCounts::deserialize(field(metric, key)?)?;
    ensure(counts.favorable + counts.tied + counts.unfavorable == counts.total)?;
    Ok(counts)
}

fn validate_effect(value: &Value, effect: Option<f64>) -> Result<(), PayloadError> {
    ensure(effect.map_or_else(
        || value.is_null(),
        |delta| {
            value
                .as_f64()
                .is_some_and(|v| (v - delta).abs() <= f64::EPSILON)
        },
    ))
}

/// Each mixed event needs a match from both groups. All other events need just one.
fn validate_event_totals(
    comparison: &Value,
    positive: u64,
    negative: u64,
    pairs: u64,
    mixed: u64,
) -> Result<(), PayloadError> {
    let events = required_u64(comparison.get("eventCount"))?;
    let smaller = positive.min(negative);
    ensure(mixed <= smaller.min(events) && mixed + events <= positive + negative)?;
    if comparison.get("eventSupport").and_then(Value::as_str) == Some("consistent") {
        // After excluding any one event, each group must still be represented.
        ensure(events + mixed >= 4)?;
    }
    let minimum = match events - mixed {
        0 => positive + negative - mixed, // x*y >= x+y-1 for each mixed event
        1 => smaller, // all matches of at least one group must be in mixed events
        _ => mixed,
    };
    // Extra matches yield the most pairs when concentrated in one mixed event,
    // with both groups as evenly represented as the smaller group allows.
    let extra = positive + negative - events - mixed;
    let left = (extra / 2).min(smaller - mixed);
    let maximum = mixed + extra + left * (extra - left);
    ensure((minimum..=maximum).contains(&pairs))
}

/// Each comparable event casts one vote, even if it yielded many pairs.
fn validate_pair_counts(
    metric: &Value,
    comparison: &Value,
    positive: u64,
    negative: u64,
) -> Result<(f64, (u64, u64)), PayloadError> {
    let all = counts(metric, "pairs")?;
    let within = counts(metric, "withinEventPairs")?;
    let votes = counts(metric, "eventDirections")?;
    let events = required_u64(comparison.get("eventCount"))?;
    ensure(
        all.total == positive * negative
            && within.favorable <= all.favorable
            && within.tied <= all.tied
            && within.unfavorable <= all.unfavorable
            && (within.total == all.total) == (events == 1),
    )?;
    let effect = all.delta().ok_or(PayloadError::InvalidSchema)?;
    validate_effect(field(metric, "effectEstimate")?, Some(effect))?;
    validate_effect(field(metric, "withinEventEffect")?, within.delta())?;
    // A tied event without a tied pair must contain at least one pair in each direction.
    let balanced = votes.tied.saturating_sub(within.tied);
    ensure(
        (votes.total == 0) == (within.total == 0)
            && votes.total <= within.total
            && votes.favorable + balanced <= within.favorable
            && votes.unfavorable + balanced <= within.unfavorable,
    )?;
    // If all non-tied events agree, each contributes at least one net pair in that direction.
    if votes.unfavorable == 0 {
        ensure(within.favorable >= within.unfavorable + votes.favorable)?;
    }
    if votes.favorable == 0 {
        ensure(within.unfavorable >= within.favorable + votes.unfavorable)?;
    }
    if required_string(metric.get("decision"))? == "selected" {
        ensure(
            comparison
                .pointer("/examples/counter")
                .is_some_and(Value::is_object)
                == (all.unfavorable > 0),
        )?;
    }
    Ok((effect, (within.total, votes.total)))
}

struct Driver {
    id: &'static str,
    difference: f64,
    effect: f64,
}

fn selected_driver(
    comparison: &Value,
    category: &str,
    status: &str,
    positive: u64,
    negative: u64,
) -> Result<Option<Driver>, PayloadError> {
    let metrics = array(comparison.get("metrics"))?;
    let mut checked = 0;
    let mut selected: Option<Driver> = None;
    let mut runner_up = 0.0_f64;
    let mut event_totals = None;
    // The fixed priority comes from the driver definitions, not the order on the wire.
    // The same groups give each metric the same denominator, so equal pair margins
    // yield identical deltas even if a serialized estimate is off by a final digit.
    for (id, minimum) in review_metrics(
        category,
        usize::try_from(positive)?,
        usize::try_from(negative)?,
    ) {
        let metric = metrics
            .iter()
            .find(|item| item.get("metricId").and_then(Value::as_str) == Some(id))
            .ok_or(PayloadError::InvalidSchema)?;
        checked += 1;
        let (effect, totals) = validate_pair_counts(metric, comparison, positive, negative)?;
        ensure(
            event_totals
                .replace(totals)
                .is_none_or(|previous| previous == totals),
        )?;
        ensure((minimum - number(metric, "minimumEffect")?).abs() < f64::EPSILON)?;
        let difference = difference(
            id,
            number(metric, "positiveMean")?,
            number(metric, "negativeMean")?,
        )?;
        let decision = required_string(metric.get("decision"))?;
        if status == "weak_symptom" {
            ensure(decision == "weak_symptom")?;
        } else if difference <= 0.0 {
            ensure(decision == "non_positive")?;
        } else if effect < minimum {
            ensure(decision == "below_threshold")?;
        } else if decision == "weaker" {
            runner_up = runner_up.max(effect);
        } else if decision == "tie_break" {
            ensure(
                selected
                    .as_ref()
                    .is_some_and(|winner| winner.effect.total_cmp(&effect).is_eq()),
            )?;
        } else {
            ensure(decision == "selected" && selected.is_none())?;
            selected = Some(Driver {
                id,
                difference,
                effect,
            });
        }
    }
    ensure(checked == metrics.len())?;
    let (pairs, mixed) = event_totals.ok_or(PayloadError::InvalidSchema)?;
    validate_event_totals(comparison, positive, negative, pairs, mixed)?;
    ensure(
        runner_up <= 0.0
            || selected
                .as_ref()
                .is_some_and(|winner| winner.effect > runner_up),
    )?;
    let accepted = !matches!(status, "weak_symptom" | "no_driver");
    ensure(
        selected.is_some() == accepted
            && field(comparison, "classification")?.is_string() == accepted
            && field(comparison, "eventSupport")?.is_string() == accepted
            && field(comparison, "examples")?.is_object() == accepted,
    )?;
    Ok(selected)
}

fn validate_pair<'a>(
    pair: &'a Value,
    member_id: &str,
    driver: &'a str,
    positive_rank: u64,
    supporting: bool,
    observed: &mut BTreeMap<(&'a str, &'a str), f64>,
    evidence: &mut Vec<EvidenceReference>,
) -> Result<(), PayloadError> {
    let positive = field(pair, "positive")?;
    let negative = field(pair, "negative")?;
    let delta = difference(
        driver,
        number(positive, "value")?,
        number(negative, "value")?,
    )?;
    ensure(if supporting { delta > 0.0 } else { delta < 0.0 })?;
    ensure(
        positive.get("matchId") != negative.get("matchId")
            && positive.get("matchIndex") != negative.get("matchIndex"),
    )?;
    // Match counts are integers. A tie can produce a half-rank for property revenue.
    let step = if driver == REVENUE_RANK { 0.5 } else { 1.0 };
    for (row, good) in [(positive, true), (negative, false)] {
        let rank = required_u64(row.get("rank"))?;
        let value = number(row, "value")?;
        ensure((rank <= positive_rank) == good && value % step == 0.0)?;
        let key = (required_string(row.get("matchId"))?, driver);
        if let Some(previous) = observed.insert(key, value) {
            ensure((previous - value).abs() < f64::EPSILON)?;
        }
        let revenue_rank = (driver == REVENUE_RANK).then_some(value);
        evidence.push(EvidenceReference::from_row(
            row,
            member_id,
            rank,
            revenue_rank,
        )?);
    }
    Ok(())
}

struct Selection<'a> {
    category: &'a str,
    status: &'a str,
    classification: &'a str,
    driver: Driver,
    symptom: f64,
    count: u64,
    support: u64,
    shared: Option<u64>,
    ginji: u64,
    accident: u64,
}

impl Selection<'_> {
    // For these conditions the published group summaries determine the exact intersection.
    fn known_overlap(&self, other: &Self) -> Option<u64> {
        match (self.category, other.category) {
            ("ginji", _) => Some(other.ginji),
            ("accident", _) => Some(other.accident),
            ("destination", "destinationPositive") | ("destinationPositive", "destination") => {
                Some(0)
            }
            _ => None,
        }
    }
}

fn validate_target(
    item: &Value,
    category: &str,
    count: u64,
    match_count: u64,
) -> Result<(), PayloadError> {
    let order = field(item, "playOrder")?;
    if category == "playOrder" {
        // A determined order requires another order with at least three matches.
        ensure(order.is_u64() && count >= 3 && count + 3 <= match_count)
    } else {
        // The first match in the scope has no previous finish.
        let maximum = match_count.saturating_sub(u64::from(category == "recovery"));
        ensure(order.is_null() && count <= maximum)
    }
}

fn condition_category(item: &Value) -> Result<&str, PayloadError> {
    let category = required_string(item.get("category"))?;
    let split = required_string(item.get("split"))?;
    ensure((split == "win") == (category == "revenue"))?;
    Ok(category)
}

fn validate_uncompared(
    item: &Value,
    category: &str,
    match_count: u64,
) -> Result<Option<[u64; 2]>, PayloadError> {
    let reason = required_string(item.get("reason"))?;
    if matches!(reason, "insufficient_orders" | "tied_orders") {
        // Without a unique target order the two group counts are undefined.
        ensure(
            category == "playOrder"
                && field(item, "playOrder")?.is_null()
                && field(item, "positiveCount")?.is_null()
                && field(item, "negativeCount")?.is_null()
                && (reason != "tied_orders" || match_count >= 6),
        )?;
        return Ok(None);
    }
    let positive = required_u64(item.get("positiveCount"))?;
    let negative = required_u64(item.get("negativeCount"))?;
    let count = positive + negative;
    validate_target(item, category, count, match_count)?;
    ensure(match count {
        0 => reason == "no_matches",
        1 | 2 => reason == "too_few",
        _ => reason == "one_sided" && (positive == 0 || negative == 0),
    })?;
    Ok(Some([positive, negative]))
}

fn validate_condition_counts(
    groups: &BTreeMap<&str, Option<[u64; 2]>>,
    ginji_in_accident: Option<[u64; 2]>,
    match_count: u64,
) -> Result<(), PayloadError> {
    // The portable schema restricts both arrays to the same eight categories.
    ensure(groups.len() == 8)?;
    let counts = |category: &str| {
        groups
            .get(category)
            .copied()
            .flatten()
            .ok_or(PayloadError::InvalidSchema)
    };
    // Matches with and without destination visits partition each finish group.
    let [positive, negative] = counts("destination")?;
    let [visited_positive, visited_negative] = counts("destinationPositive")?;
    let podium = positive + visited_positive;
    let lower = negative + visited_negative;
    ensure(podium + lower == match_count)?;
    for (&category, &outcome) in groups {
        if let Some([good, bad]) = outcome {
            // Revenue uses wins vs. all other ranks, including second place.
            ensure(good <= podium && (category == "revenue" || bad <= lower))?;
        }
    }
    // Only the last finish has no following match. The first lower finish
    // cannot itself follow another lower finish.
    let [recovered, stayed_lower] = counts("recovery")?;
    let preceding_lower = lower.saturating_sub(1);
    ensure(
        (preceding_lower..=lower).contains(&(recovered + stayed_lower))
            && stayed_lower <= preceding_lower,
    )?;
    // Ties at the quartile can add matches.
    let [low_positive, low_negative] = counts("assets")?;
    ensure(low_positive + low_negative >= match_count.div_ceil(4))?;
    let [ginji_positive, ginji_negative] = counts("ginji")?;
    let [accident_positive, accident_negative] = counts("accident")?;
    ensure(ginji_positive <= accident_positive && ginji_negative <= accident_negative)?;
    ensure(ginji_in_accident.is_none_or(|reported| reported == [ginji_positive, ginji_negative]))
}

fn validate_comparison<'a>(
    comparison: &'a Value,
    category: &'a str,
    positive: &GroupCounts,
    negative: &GroupCounts,
    match_count: u64,
) -> Result<Option<Selection<'a>>, PayloadError> {
    let status = required_string(comparison.get("status"))?;
    let shared = field(comparison, "sharedWithRepresentative")?.as_u64();
    ensure(shared.is_some() == (status == "related"))?;
    let win = category == "revenue";
    let symptom = number(comparison, "symptomDifference")?;
    ensure(!win || symptom.abs() <= 1.0)?;
    let count = positive.count + negative.count;
    let events = required_u64(comparison.get("eventCount"))?;
    validate_target(comparison, category, count, match_count)?;
    ensure(count >= 3 && (1..=count).contains(&events))?;
    let Some(driver) =
        selected_driver(comparison, category, status, positive.count, negative.count)?
    else {
        return Ok(None);
    };
    let support = positive.count.min(negative.count);
    let event_support = required_string(comparison.get("eventSupport"))?;
    let consistent = event_support == "consistent";
    ensure((event_support == "small_group") == (support == 1) && (!consistent || events >= 2))?;
    let classification =
        review_classification(usize::try_from(count)?, consistent, driver.effect, symptom);
    ensure(required_string(comparison.get("classification"))? == classification)?;
    Ok(Some(Selection {
        category,
        status,
        classification,
        driver,
        symptom,
        count,
        support,
        shared,
        ginji: positive.ginji + negative.ginji,
        accident: positive.accident + negative.accident,
    }))
}

fn validate_coverage(
    card: &Value,
    representative: &Selection<'_>,
    selections: &mut BTreeMap<&str, Selection<'_>>,
    match_count: u64,
) -> Result<(), PayloadError> {
    let coverage = field(card, "conditionCoverage")?;
    let distinct = required_u64(coverage.get("distinctMatchCount"))?;
    let overlap = required_u64(coverage.get("overlappingMatchCount"))?;
    ensure((representative.count..=match_count).contains(&distinct) && overlap <= distinct)?;

    // Separate the intersections with the representative from the remaining related matches.
    let outside = distinct - representative.count;
    let mut most_shared = 0_u64;
    let mut total_shared = 0_u64;
    let mut outside_counts = Vec::new();
    for related in array(card.get("relatedCategories"))? {
        let other = selections
            .remove(required_string(Some(related))?)
            .ok_or(PayloadError::InvalidSchema)?;
        let shared = other.shared.ok_or(PayloadError::InvalidSchema)?;
        ensure(
            other.driver.id == representative.driver.id
                && representative
                    .known_overlap(&other)
                    .is_none_or(|n| n == shared)
                && other
                    .known_overlap(representative)
                    .is_none_or(|n| n == shared)
                && shared <= representative.count.min(other.count).min(overlap)
                && other.count - shared <= outside,
        )?;
        most_shared = most_shared.max(shared);
        total_shared += shared;
        outside_counts.push(other.count - shared);
    }
    // A match covered by three conditions contributes two extra memberships but only one overlap.
    let extra = outside_counts
        .iter()
        .sum::<u64>()
        .checked_sub(outside)
        .ok_or(PayloadError::InvalidSchema)?;
    // Even spreading those extras as widely as possible, each related condition can cover any
    // repeated match only once. The remaining overlaps must fit inside the representative.
    let repeated = outside.min(extra).min(overlap - most_shared);
    let capacity = outside_counts
        .iter()
        .map(|count| repeated.min(*count))
        .sum::<u64>();
    ensure(
        overlap - repeated <= total_shared.min(representative.count)
            && repeated + extra <= capacity,
    )
}

fn validate_card<'a>(
    card: &Value,
    status: &str,
    selections: &mut BTreeMap<&str, Selection<'a>>,
    match_count: u64,
) -> Result<&'a str, PayloadError> {
    let category = required_string(card.get("category"))?;
    let selection = selections
        .remove(category)
        .ok_or(PayloadError::InvalidSchema)?;
    let driver = &selection.driver;
    let [symptom, metric] = array(card.get("evidence"))?.as_slice() else {
        return Err(PayloadError::InvalidSchema);
    };
    // Card evidence is rounded to six decimal places; comparison values keep full precision.
    ensure(
        selection.status == status
            && selection.classification == required_string(card.get("classification"))?
            && selection.count == required_u64(card.get("targetCount"))?
            && selection.support == required_u64(card.get("supportCount"))?
            && symptom.get("targetCount") == card.get("targetCount")
            && (selection.symptom - number(symptom, "value")?).abs() <= 1e-6
            && metric.get("targetCount") == card.get("targetCount")
            && metric.get("denominator") == card.get("targetCount")
            && metric.get("supportCount") == card.get("supportCount")
            && driver.id == required_string(metric.get("metricId"))?
            && (driver.effect - number(metric, "effectEstimate")?).abs() <= 1e-6
            && (driver.difference - number(metric, "value")?).abs() <= 1e-6,
    )?;
    validate_coverage(card, &selection, selections, match_count)?;
    Ok(driver.id)
}

pub(super) fn validate_playbook(
    playbook: &Value,
    member_id: &str,
    match_count: u64,
    topics: &[Value],
    evidence: &mut Vec<EvidenceReference>,
) -> Result<(), PayloadError> {
    let comparisons = array(playbook.get("comparisons"))?;
    let uncompared = array(playbook.get("uncompared"))?;
    let mut groups = BTreeMap::new();
    let mut ginji_in_accident = None;
    for item in uncompared {
        let category = condition_category(item)?;
        let outcome = validate_uncompared(item, category, match_count)?;
        ensure(groups.insert(category, outcome).is_none())?;
    }
    let mut selections = BTreeMap::new();
    let mut observed = BTreeMap::new();
    for comparison in comparisons {
        let category = condition_category(comparison)?;
        let positive = group_counts(field(comparison, "positive")?, category)?;
        let negative = group_counts(field(comparison, "negative")?, category)?;
        let outcome = Some([positive.count, negative.count]);
        ensure(groups.insert(category, outcome).is_none())?;
        if category == "accident" {
            ginji_in_accident = Some([positive.ginji, negative.ginji]);
        }
        let Some(selection) =
            validate_comparison(comparison, category, &positive, &negative, match_count)?
        else {
            continue;
        };
        let examples = field(comparison, "examples")?;
        for (name, supporting) in [("supporting", true), ("counter", false)] {
            if let Some(pair) = examples.get(name).filter(|pair| !pair.is_null()) {
                validate_pair(
                    pair,
                    member_id,
                    selection.driver.id,
                    if category == "revenue" { 1 } else { 2 },
                    supporting,
                    &mut observed,
                    evidence,
                )?;
            }
        }
        selections.insert(category, selection);
    }
    validate_condition_counts(&groups, ginji_in_accident, match_count)?;
    let mut common = BTreeSet::new();
    for topic in topics {
        if array(topic.get("playerIds"))?
            .iter()
            .any(|id| id.as_str() == Some(member_id))
        {
            let category = required_string(topic.get("category"))?;
            ensure(selections.contains_key(category) && common.insert(category))?;
        }
    }
    let primary = playbook.get("primaryCard").filter(|card| !card.is_null());
    let secondary = array(playbook.get("secondaryCards"))?;
    ensure(primary.is_some() || secondary.is_empty())?;
    let mut actions = BTreeSet::new();
    for (index, card) in primary.into_iter().chain(secondary).enumerate() {
        let status = if index == 0 { "primary" } else { "secondary" };
        ensure(actions.insert(validate_card(card, status, &mut selections, match_count)?))?;
    }
    // Removing each card and related category above enforces exactly one reference per selection.
    ensure(selections.into_iter().all(|(category, selection)| {
        (selection.status == "limit"
            && actions.len() == 3
            && !actions.contains(selection.driver.id))
            || (selection.status == "common" && common.contains(category))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn one_sided_conditions_still_constrain_ginji_and_low_assets() {
        let accepted = |ginji, assets, recovery| {
            let groups = BTreeMap::from([
                ("destination", Some([5, 0])),
                ("destinationPositive", Some([0, 4])),
                ("revenue", Some([0, 5])),
                ("playOrder", None),
                ("recovery", Some(recovery)),
                ("accident", Some([3, 0])),
                ("ginji", Some(ginji)),
                ("assets", Some([0, assets])),
            ]);
            validate_condition_counts(&groups, None, 9).is_ok()
        };
        // The last match was a lower finish, so only three matches follow lower finishes.
        assert!(accepted([3, 0], 3, [3, 0]));
        assert!(!accepted([0, 3], 3, [3, 0]));
        assert!(!accepted([3, 0], 2, [3, 0]));
        // Four consecutive lower finishes make three lower-to-lower transitions.
        assert!(accepted([3, 0], 3, [0, 3]));
        assert!(!accepted([3, 0], 3, [0, 4]));
    }

    #[test]
    fn an_unresolved_order_has_no_group_counts_and_a_tie_requires_two_orders() {
        let unresolved = json!({
            "reason": "tied_orders", "playOrder": null,
            "positiveCount": null, "negativeCount": null
        });
        assert!(validate_uncompared(&unresolved, "playOrder", 5).is_err());
        assert!(validate_uncompared(&unresolved, "playOrder", 6).is_ok());
        assert!(validate_uncompared(&unresolved, "ginji", 6).is_err());
        let determined = json!({
            "reason": "one_sided", "playOrder": 2,
            "positiveCount": 0, "negativeCount": 3
        });
        assert!(validate_uncompared(&determined, "playOrder", 5).is_err());
        assert!(validate_uncompared(&determined, "playOrder", 6).is_ok());
    }

    #[test]
    fn fixed_priority_breaks_exact_ties_even_in_reverse_wire_order() {
        let accepted = |rank: &str, visits: &str, tied_pairs: u32| {
            let metric = |id: &str, decision: &str, positive: f64, negative: f64, tied: u32| {
                let counts = json!({"total":400,"favorable":400-tied,"tied":tied,"unfavorable":0});
                let effect = f64::from(400 - tied) / 400.0;
                json!({
                    "metricId":id, "decision":decision, "minimumEffect":0.3,
                    "positiveMean":positive, "negativeMean":negative,
                    "effectEstimate":effect, "withinEventEffect":effect,
                    "pairs":counts, "withinEventPairs":counts,
                    "eventDirections":{"total":1,"favorable":1,"tied":0,"unfavorable":0}
                })
            };
            let comparison = json!({
                "eventCount":1, "eventSupport":"event_dependent", "classification":"verify",
                "examples":{"counter":null},
                "metrics":[
                    metric("playbook.driver.destinationCount", visits, 2.0 - f64::from(tied_pairs) / 20.0, 0.05, tied_pairs),
                    metric(REVENUE_RANK, rank, 1.0, 2.0, 0)
                ]
            });
            selected_driver(&comparison, "accident", "primary", 20, 20).is_ok()
        };
        assert!(accepted("selected", "tie_break", 0));
        assert!(!accepted("tie_break", "selected", 0));
        assert!(!accepted("selected", "weaker", 0));
        // 399 / 400 rounds to the same displayed value as 400 / 400.
        assert!(accepted("selected", "weaker", 1));
        assert!(!accepted("selected", "tie_break", 1));
    }
}
