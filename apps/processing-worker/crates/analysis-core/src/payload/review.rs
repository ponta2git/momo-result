//! Reconcile the published comparison groups, examples and cards without re-scoring candidates.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::{
    EvidenceReference, PayloadError, array, collect_unique_ids, required_string, required_u64,
};
use crate::compute::{review_classification, review_metrics};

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

fn group_count(group: &Value, category: &str) -> Result<u64, PayloadError> {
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
    Ok(count)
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
    for metric in array(comparison.get("metrics"))? {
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
    status: &'a str,
    classification: &'a str,
    driver: Driver<'a>,
    symptom: f64,
    count: u64,
    support: u64,
}

fn validate_comparison<'a>(
    comparison: &'a Value,
    category: &str,
    match_count: u64,
) -> Result<Option<Selection<'a>>, PayloadError> {
    let status = required_string(comparison.get("status"))?;
    let win = category == "revenue";
    let symptom = number(comparison, "symptomDifference")?;
    ensure((required_string(comparison.get("split"))? == "win") == win)?;
    ensure(!win || symptom.abs() <= 1.0)?;
    ensure(field(comparison, "playOrder")?.is_u64() == (category == "playOrder"))?;
    let positive = group_count(field(comparison, "positive")?, category)?;
    let negative = group_count(field(comparison, "negative")?, category)?;
    let count = positive + negative;
    let events = required_u64(comparison.get("eventCount"))?;
    ensure((3..=match_count).contains(&count) && (1..=count).contains(&events))?;
    let Some(driver) = selected_driver(comparison, category, status, positive, negative)? else {
        return Ok(None);
    };
    let support = positive.min(negative);
    let event_support = required_string(comparison.get("eventSupport"))?;
    let consistent = event_support == "consistent";
    ensure((event_support == "small_group") == (support == 1) && (!consistent || events >= 2))?;
    let classification =
        review_classification(usize::try_from(count)?, consistent, driver.effect, symptom);
    ensure(required_string(comparison.get("classification"))? == classification)?;
    Ok(Some(Selection {
        status,
        classification,
        driver,
        symptom,
        count,
        support,
    }))
}

fn validate_card<'a>(
    card: &Value,
    status: &str,
    selections: &mut BTreeMap<&str, Selection<'a>>,
) -> Result<&'a str, PayloadError> {
    let category = required_string(card.get("category"))?;
    let selection = selections
        .remove(category)
        .ok_or(PayloadError::InvalidSchema)?;
    let driver = selection.driver;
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
    for related in array(card.get("relatedCategories"))? {
        let other = selections
            .remove(required_string(Some(related))?)
            .ok_or(PayloadError::InvalidSchema)?;
        ensure(other.status == "related" && other.driver.id == driver.id)?;
    }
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
        ensure(actions.insert(validate_card(card, status, &mut selections)?))?;
    }
    // Removing each card and related category above enforces exactly one reference per selection.
    ensure(selections.into_iter().all(|(category, selection)| {
        (selection.status == "limit"
            && actions.len() == 3
            && !actions.contains(selection.driver.id))
            || (selection.status == "common" && common.contains(category))
    }))
}
