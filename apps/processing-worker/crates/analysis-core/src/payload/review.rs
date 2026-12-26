//! Reconcile the published comparison groups, examples and cards without re-scoring candidates.

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;
use serde_json::Value;

use super::{
    EvidenceReference, PayloadError, array, collect_unique_ids, required_string, required_u64,
};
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

fn validate_effect(value: &Value, pairs: PairCounts) -> Result<(), PayloadError> {
    ensure(pairs.delta().map_or_else(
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
) -> Result<(u64, u64), PayloadError> {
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
    validate_effect(field(metric, "effectEstimate")?, all)?;
    validate_effect(field(metric, "withinEventEffect")?, within)?;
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
    Ok((within.total, votes.total))
}

struct Driver<'a> {
    id: &'a str,
    difference: f64,
    effect: f64,
}

fn selected_driver<'a>(
    comparison: &'a Value,
    category: &str,
    status: &str,
    positive: u64,
    negative: u64,
) -> Result<Option<Driver<'a>>, PayloadError> {
    let mut expected = review_metrics(
        category,
        usize::try_from(positive)?,
        usize::try_from(negative)?,
    )
    .collect::<BTreeMap<_, _>>();
    let mut selected = None;
    let mut runner_up = 0.0_f64;
    let mut event_totals = None;
    for metric in array(comparison.get("metrics"))? {
        let totals = validate_pair_counts(metric, comparison, positive, negative)?;
        ensure(
            event_totals
                .replace(totals)
                .is_none_or(|previous| previous == totals),
        )?;
        let id = required_string(metric.get("metricId"))?;
        let minimum = expected.remove(id).ok_or(PayloadError::InvalidSchema)?;
        ensure((minimum - number(metric, "minimumEffect")?).abs() < f64::EPSILON)?;
        let difference = difference(
            id,
            number(metric, "positiveMean")?,
            number(metric, "negativeMean")?,
        )?;
        let effect = number(metric, "effectEstimate")?;
        let decision = required_string(metric.get("decision"))?;
        if status == "weak_symptom" {
            ensure(decision == "weak_symptom")?;
        } else if difference <= 0.0 {
            ensure(decision == "non_positive")?;
        } else if effect < minimum {
            ensure(decision == "below_threshold")?;
        } else if decision == "weaker" {
            runner_up = runner_up.max(effect);
        } else {
            ensure(decision == "selected" && selected.is_none())?;
            selected = Some(Driver {
                id,
                difference,
                effect,
            });
        }
    }
    ensure(expected.is_empty())?;
    let (pairs, mixed) = event_totals.ok_or(PayloadError::InvalidSchema)?;
    validate_event_totals(comparison, positive, negative, pairs, mixed)?;
    ensure(selected.as_ref().map_or(0.0, |driver| driver.effect) >= runner_up)?;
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
    driver: Driver<'a>,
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

fn validate_comparison<'a>(
    comparison: &'a Value,
    category: &'a str,
    match_count: u64,
) -> Result<Option<Selection<'a>>, PayloadError> {
    let status = required_string(comparison.get("status"))?;
    let shared = field(comparison, "sharedWithRepresentative")?.as_u64();
    ensure(shared.is_some() == (status == "related"))?;
    let win = category == "revenue";
    let symptom = number(comparison, "symptomDifference")?;
    ensure((required_string(comparison.get("split"))? == "win") == win)?;
    ensure(!win || symptom.abs() <= 1.0)?;
    ensure(field(comparison, "playOrder")?.is_u64() == (category == "playOrder"))?;
    let positive = group_counts(field(comparison, "positive")?, category)?;
    let negative = group_counts(field(comparison, "negative")?, category)?;
    let count = positive.count + negative.count;
    let events = required_u64(comparison.get("eventCount"))?;
    ensure((3..=match_count).contains(&count) && (1..=count).contains(&events))?;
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
    collect_unique_ids(comparisons, "category")?;
    let mut selections = BTreeMap::new();
    let mut observed = BTreeMap::new();
    for comparison in comparisons {
        let category = required_string(comparison.get("category"))?;
        let Some(selection) = validate_comparison(comparison, category, match_count)? else {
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
