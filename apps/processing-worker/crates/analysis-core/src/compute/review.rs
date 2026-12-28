//! Builds a scope review by selecting and presenting actionable player-analysis candidates.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use crate::{
    competition_rank::{
        CompetitionRanks, calculate_by_match as competition_ranks_by_match,
        rank_for as competition_rank_for,
    },
    contract::{REVIEW_SCHEMA_VERSION, ScopeRef},
    model::{PlayerMatchInput, PlayerMatchesByMember},
    numeric::count_as_f64,
    stats::{
        PairCounts, average, cliffs_delta, pair_counts, percentile_i32, quality_status, rate, round,
    },
};

mod examples;
mod presentation;
mod statistics;
mod template;

#[cfg(test)]
use presentation::candidate_json;
pub(crate) use presentation::conditional_quality_status;
use presentation::{common_topic_json, playbook_json};
use template::action_connection;

const PRIOR_WEIGHT: f64 = 8.0;
const MINIMUM_CONDITIONAL_COUNT: usize = 3;
const EARLY_CONDITIONAL_COUNT: usize = 5;
const PRIMARY_CONDITIONAL_COUNT: usize = 8;
const PRIMARY_DRIVER_EFFECT: f64 = 0.30;
const REFERENCE_DRIVER_EFFECT: f64 = 0.50;
const MINIMUM_SHRUNK_SYMPTOM: f64 = 0.02;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Category {
    Revenue,
    Destination,
    Assets,
    PlayOrder,
    Ginji,
    Recovery,
    DestinationPositive,
    Accident,
}

const CATEGORIES: [Category; 8] = [
    Category::Revenue,
    Category::Destination,
    Category::Assets,
    Category::PlayOrder,
    Category::Ginji,
    Category::Recovery,
    Category::DestinationPositive,
    Category::Accident,
];

pub(crate) fn review_metrics(
    category: &str,
    positive: usize,
    negative: usize,
) -> impl Iterator<Item = (&'static str, f64)> {
    CATEGORIES
        .into_iter()
        .find(|item| item.code() == category)
        .into_iter()
        .flat_map(move |item| {
            drivers(item).iter().map(move |driver| {
                (
                    driver.metric_id(),
                    minimum_effect(item, *driver, positive, negative),
                )
            })
        })
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum Driver {
    RevenueRank,
    Destination,
    MinusStationAvoidance,
    CardShop,
}

#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum OutcomeSplit {
    Win,
    Podium,
}

#[derive(Default)]
struct PlayerAssessments {
    compared: Vec<Assessment>,
    uncompared: Vec<Uncompared>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum UncomparedReason {
    NoMatches,
    TooFew,
    OneSided,
    InsufficientOrders,
    TiedOrders,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Uncompared {
    category: &'static str,
    split: OutcomeSplit,
    play_order: Option<i32>,
    positive_count: Option<usize>,
    negative_count: Option<usize>,
    reason: UncomparedReason,
}

struct Assessment {
    category: Category,
    play_order: Option<i32>,
    raw_symptom: f64,
    candidate: Option<Candidate>,
    weak_symptom: bool,
    positive: Value,
    negative: Value,
    event_count: usize,
    metrics: Vec<DriverContrast>,
    examples: Option<Value>,
}

#[derive(Clone, Copy, Debug)]
struct DriverContrast {
    pairs: PairCounts,
    within_event: statistics::WithinEvent,
    positive_mean: f64,
    negative_mean: f64,
    minimum_effect: f64,
    driver: Driver,
    effect: f64,
    mean_difference: f64,
    positive_count: usize,
    negative_count: usize,
}

#[derive(Clone, Debug)]
struct Candidate {
    matched: Vec<bool>,
    member_id: String,
    category: Category,
    play_order: Option<i32>,
    raw_symptom: f64,
    shrunk_symptom: f64,
    contrast: DriverContrast,
    confidence_high: Option<f64>,
    confidence_low: Option<f64>,
    event_stability: Option<f64>,
    supported_across_events: bool,
    target_count: usize,
    baseline_count: usize,
    action_connection: f64,
    peer_distinctiveness: f64,
    commonness_penalty: f64,
    retained: bool,
    action_advice_score: f64,
}

#[derive(Clone, Debug)]
struct CommonTopic {
    category: Category,
    player_ids: Vec<String>,
    candidate_count: usize,
    supported_across_events: bool,
    strongest_score: f64,
}

pub(super) fn build(
    scope: &ScopeRef,
    rows: &[&PlayerMatchInput],
    players: &[String],
    player_matches_by_member: &PlayerMatchesByMember<'_>,
    data_quality: Option<Value>,
    groups: &[super::MatchGroup<'_>],
) -> Value {
    let revenue_ranks = competition_ranks_by_match(rows, |row| row.revenue_man_yen);
    let mut assessments = players
        .iter()
        .map(|member_id| {
            player_assessments(
                member_id,
                player_matches_by_member
                    .get(member_id)
                    .map_or(&[][..], Vec::as_slice),
                &revenue_ranks,
            )
        })
        .collect::<Vec<_>>();
    let common_topics = apply_peer_selection(
        assessments
            .iter_mut()
            .flat_map(|player| &mut player.compared)
            .filter_map(|item| item.candidate.as_mut()),
        players,
    );
    let playbook = players
        .iter()
        .zip(&assessments)
        .map(|(member_id, player)| playbook_json(member_id, &player.compared, &player.uncompared))
        .collect::<Vec<_>>();
    let match_count = rows
        .iter()
        .map(|row| row.match_id.as_str())
        .collect::<BTreeSet<_>>()
        .len();
    let mut scope_value = scope.json_value();
    if let Some(object) = scope_value.as_object_mut() {
        object.insert(String::from("matchCount"), json!(match_count));
    }

    json!({
        "schemaVersion": REVIEW_SCHEMA_VERSION,
        "scope": scope_value,
        "baseline": {
            "matchCount": match_count,
            "playerCount": players.len(),
            "qualityStatus": quality_status(match_count),
        },
        "commonPlaybookTopics": common_topics.iter().map(common_topic_json).collect::<Vec<_>>(),
        "playbookByPlayer": playbook,
        "opponentComparisons": super::opponent::build(players, groups, &revenue_ranks),
        "dataQuality": data_quality.unwrap_or_else(|| json!({
            "items": [],
            "summary": { "okCount": 0, "referenceCount": 0, "noTargetCount": 0 },
        })),
    })
}

fn player_assessments(
    member_id: &str,
    rows: &[&PlayerMatchInput],
    revenue_ranks: &CompetitionRanks<'_>,
) -> PlayerAssessments {
    let mut result = PlayerAssessments::default();
    let assets = rows
        .iter()
        .map(|row| row.total_assets_man_yen)
        .collect::<Vec<_>>();
    let low_assets = percentile_i32(&assets, 0.25);
    let orders = play_order_comparison(rows);
    for category in CATEGORIES {
        let split = outcome_split(category);
        let play_order = if category == Category::PlayOrder {
            let Some(order) = orders.worst else {
                // The target set itself is undefined. Its size is not zero.
                result.uncompared.push(Uncompared {
                    category: category.code(),
                    split,
                    play_order: None,
                    positive_count: None,
                    negative_count: None,
                    reason: if orders.worst_average.is_some() {
                        UncomparedReason::TiedOrders
                    } else {
                        UncomparedReason::InsufficientOrders
                    },
                });
                continue;
            };
            Some(order)
        } else {
            None
        };
        let target =
            rows.iter()
                .copied()
                .enumerate()
                .filter_map(|(index, row)| {
                    let relevant = match category {
                        Category::Revenue => {
                            revenue_rank_score(revenue_ranks, row).is_some_and(|score| score >= 3.5)
                        }
                        Category::Destination => row.incidents.destination == 0,
                        Category::Assets => low_assets
                            .is_some_and(|limit| f64::from(row.total_assets_man_yen) <= limit),
                        Category::PlayOrder => Some(row.play_order) == play_order,
                        Category::Ginji => row.incidents.suri_no_ginji > 0,
                        Category::Recovery => follows_lower_finish(rows, index),
                        Category::DestinationPositive => row.incidents.destination > 0,
                        Category::Accident => {
                            row.incidents.suri_no_ginji > 0 || row.incidents.minus_station > 0
                        }
                    };
                    relevant.then_some(row)
                })
                .collect::<Vec<_>>();
        let groups = outcome_groups(&target, split);
        if let Some(reason) = groups.uncompared_reason() {
            result.uncompared.push(Uncompared {
                category: category.code(),
                split,
                play_order,
                positive_count: Some(groups.positive.len()),
                negative_count: Some(groups.negative.len()),
                reason,
            });
        } else if let Some(item) =
            assess(member_id, category, &target, rows, revenue_ranks, &groups)
        {
            result.compared.push(item);
        }
    }
    result
}

const fn outcome_split(category: Category) -> OutcomeSplit {
    if matches!(category, Category::Revenue) {
        OutcomeSplit::Win
    } else {
        OutcomeSplit::Podium
    }
}

struct OutcomeGroups<'a> {
    positive: Vec<&'a PlayerMatchInput>,
    negative: Vec<&'a PlayerMatchInput>,
}

impl OutcomeGroups<'_> {
    const fn uncompared_reason(&self) -> Option<UncomparedReason> {
        match self.positive.len() + self.negative.len() {
            0 => Some(UncomparedReason::NoMatches),
            n if n < MINIMUM_CONDITIONAL_COUNT => Some(UncomparedReason::TooFew),
            _ if self.positive.is_empty() || self.negative.is_empty() => {
                Some(UncomparedReason::OneSided)
            }
            _ => None,
        }
    }
}

fn outcome_groups<'a>(rows: &[&'a PlayerMatchInput], split: OutcomeSplit) -> OutcomeGroups<'a> {
    let (positive, negative) = rows.iter().copied().partition(|row| match split {
        OutcomeSplit::Win => row.rank == 1,
        OutcomeSplit::Podium => row.rank <= 2,
    });
    OutcomeGroups { positive, negative }
}

fn group_summary(rows: &[&PlayerMatchInput]) -> Value {
    let mut ginji_only = 0_usize;
    let mut minus_only = 0_usize;
    let mut both = 0_usize;
    for row in rows {
        match (
            row.incidents.suri_no_ginji > 0,
            row.incidents.minus_station > 0,
        ) {
            (true, false) => ginji_only += 1,
            (false, true) => minus_only += 1,
            (true, true) => both += 1,
            (false, false) => {}
        }
    }
    json!({ "count": rows.len(), "ginjiOnly": ginji_only, "minusOnly": minus_only, "both": both })
}

// Each condition selects a subsequence of the same player's canonical match order.
fn condition_matches(
    target_rows: &[&PlayerMatchInput],
    baseline_rows: &[&PlayerMatchInput],
) -> Vec<bool> {
    let mut targets = target_rows.iter().peekable();
    baseline_rows
        .iter()
        .map(|row| {
            targets
                .next_if(|target| target.match_id == row.match_id)
                .is_some()
        })
        .collect()
}

fn assess(
    member_id: &str,
    category: Category,
    target_rows: &[&PlayerMatchInput],
    baseline_rows: &[&PlayerMatchInput],
    revenue_ranks: &CompetitionRanks<'_>,
    groups: &OutcomeGroups<'_>,
) -> Option<Assessment> {
    let OutcomeGroups { positive, negative } = groups;
    let target_count = target_rows.len();
    let split = outcome_split(category);
    let play_order = if category == Category::PlayOrder {
        Some(target_rows.first()?.play_order)
    } else {
        None
    };
    let raw_symptom = symptom(category, target_rows, baseline_rows)?;
    let normalized_symptom = if category == Category::Revenue {
        raw_symptom
    } else {
        raw_symptom / 3.0
    };
    let shrunk_symptom = shrink(normalized_symptom, target_count);
    let weak_symptom = shrunk_symptom.abs() < MINIMUM_SHRUNK_SYMPTOM;
    let metrics = driver_contrasts(category, positive, negative, revenue_ranks);
    let selected = strongest_driver(&metrics).filter(|_| !weak_symptom);
    let examples = selected.and_then(|contrast| {
        examples::pairs(
            contrast.driver,
            positive,
            negative,
            baseline_rows,
            revenue_ranks,
        )
    });
    let candidate = selected.and_then(|contrast| {
        let symptom_events =
            statistics::event_contrast(target_rows, baseline_rows, raw_symptom, |row| {
                Some(if category == Category::Revenue {
                    if row.rank == 1 { 1.0 } else { 0.0 }
                } else {
                    rank_score(row)
                })
            })?;
        let supported_across_events = positive.len().min(negative.len()) >= 2
            && symptom_events.consistent
            && statistics::event_contrast(positive, negative, contrast.mean_difference, |row| {
                driver_value(contrast.driver, row, revenue_ranks)
            })
            .is_some_and(|event| event.consistent);
        let interval = matches!(category, Category::Accident | Category::DestinationPositive)
            .then(|| {
                statistics::event_bootstrap_interval(
                    member_id,
                    category.code(),
                    contrast.driver.metric_id(),
                    target_rows,
                    |sampled| driver_effect(contrast.driver, sampled, split, revenue_ranks),
                )
            })
            .flatten();

        Some(Candidate {
            matched: condition_matches(target_rows, baseline_rows),
            member_id: String::from(member_id),
            category,
            play_order,
            raw_symptom,
            shrunk_symptom,
            contrast,
            confidence_high: interval.map(|value| value.high),
            confidence_low: interval.map(|value| value.low),
            event_stability: symptom_events.stability,
            supported_across_events,
            target_count,
            baseline_count: baseline_rows.len(),
            action_connection: action_connection(category),
            peer_distinctiveness: 1.0,
            commonness_penalty: 1.0,
            retained: true,
            action_advice_score: 0.0,
        })
    });
    Some(Assessment {
        category,
        play_order,
        raw_symptom,
        candidate,
        weak_symptom,
        positive: group_summary(positive),
        negative: group_summary(negative),
        event_count: target_rows
            .iter()
            .map(|row| &row.held_event_id)
            .collect::<BTreeSet<_>>()
            .len(),
        metrics,
        examples,
    })
}

fn driver_effect(
    driver: Driver,
    rows: &[&PlayerMatchInput],
    split: OutcomeSplit,
    revenue_ranks: &CompetitionRanks<'_>,
) -> Option<f64> {
    let OutcomeGroups { positive, negative } = outcome_groups(rows, split);
    if positive.is_empty() || negative.is_empty() {
        return None;
    }
    let positive_values = driver_values(driver, &positive, revenue_ranks);
    let negative_values = driver_values(driver, &negative, revenue_ranks);
    (positive_values.len() == positive.len() && negative_values.len() == negative.len())
        .then(|| cliffs_delta(&positive_values, &negative_values))
}

fn symptom(
    category: Category,
    target_rows: &[&PlayerMatchInput],
    baseline_rows: &[&PlayerMatchInput],
) -> Option<f64> {
    if category == Category::Revenue {
        let target_rate = rate(
            target_rows.iter().filter(|row| row.rank == 1).count(),
            target_rows.len(),
        )?;
        let baseline_rate = rate(
            baseline_rows.iter().filter(|row| row.rank == 1).count(),
            baseline_rows.len(),
        )?;
        Some(target_rate - baseline_rate)
    } else {
        let target_score = average(target_rows.iter().map(|row| rank_score(row)))?;
        let baseline_score = average(baseline_rows.iter().map(|row| rank_score(row)))?;
        Some(target_score - baseline_score)
    }
}

fn driver_contrasts(
    category: Category,
    positive: &[&PlayerMatchInput],
    negative: &[&PlayerMatchInput],
    revenue_ranks: &CompetitionRanks<'_>,
) -> Vec<DriverContrast> {
    drivers(category)
        .iter()
        .filter_map(|driver| {
            let positive_values = driver_values(*driver, positive, revenue_ranks);
            let negative_values = driver_values(*driver, negative, revenue_ranks);
            if positive_values.len() != positive.len() || negative_values.len() != negative.len() {
                return None;
            }
            let pairs = pair_counts(&positive_values, &negative_values)?;
            let effect = pairs.delta()?;
            let within_event = statistics::within_event_pairs(
                positive,
                negative,
                &positive_values,
                &negative_values,
            )?;
            let positive_mean = average(&positive_values)?;
            let negative_mean = average(&negative_values)?;
            Some(DriverContrast {
                pairs,
                within_event,
                positive_mean: natural_value(*driver, positive_mean),
                negative_mean: natural_value(*driver, negative_mean),
                mean_difference: positive_mean - negative_mean,
                minimum_effect: minimum_effect(category, *driver, positive.len(), negative.len()),
                driver: *driver,
                effect,
                positive_count: positive.len(),
                negative_count: negative.len(),
            })
        })
        .collect()
}

fn minimum_effect(category: Category, driver: Driver, positive: usize, negative: usize) -> f64 {
    let target_count = positive.saturating_add(negative);
    let early = target_count >= EARLY_CONDITIONAL_COUNT && positive.min(negative) >= 2;
    if target_count >= PRIMARY_CONDITIONAL_COUNT || (early && driver == early_driver(category)) {
        PRIMARY_DRIVER_EFFECT
    } else {
        REFERENCE_DRIVER_EFFECT
    }
}

fn natural_value(driver: Driver, score: f64) -> f64 {
    match driver {
        Driver::RevenueRank => 5.0 - score,
        Driver::MinusStationAvoidance => score.abs(),
        Driver::Destination | Driver::CardShop => score,
    }
}

fn rejection_reason(metric: &DriverContrast) -> Option<&'static str> {
    // Never recommend a direction contradicted by the observed mean.
    if metric.mean_difference <= 0.0 {
        Some("non_positive")
    } else if metric.effect < metric.minimum_effect {
        Some("below_threshold")
    } else {
        None
    }
}

fn strongest_driver(metrics: &[DriverContrast]) -> Option<DriverContrast> {
    metrics
        .iter()
        .copied()
        .filter(|metric| rejection_reason(metric).is_none())
        // Keep the first maximum in drivers(category) order, also used for validation.
        .reduce(|best, metric| {
            if metric.effect > best.effect {
                metric
            } else {
                best
            }
        })
}

/// Preselect a single testable action before observing small-sample contrasts.
const fn early_driver(category: Category) -> Driver {
    match category {
        Category::Revenue | Category::Ginji | Category::Accident => Driver::Destination,
        Category::Destination | Category::Recovery | Category::PlayOrder => Driver::CardShop,
        Category::Assets | Category::DestinationPositive => Driver::RevenueRank,
    }
}

const fn drivers(category: Category) -> &'static [Driver] {
    match category {
        Category::Revenue => &[
            Driver::Destination,
            Driver::MinusStationAvoidance,
            Driver::CardShop,
        ],
        Category::Destination | Category::PlayOrder | Category::Recovery => &[
            Driver::RevenueRank,
            Driver::MinusStationAvoidance,
            Driver::CardShop,
        ],
        Category::Assets | Category::Ginji | Category::DestinationPositive => &[
            Driver::RevenueRank,
            Driver::Destination,
            Driver::MinusStationAvoidance,
        ],
        // Within "Ginji or minus station", no minus stops implies a Ginji encounter.
        // Comparing these groups cannot isolate avoiding a minus station.
        Category::Accident => &[Driver::RevenueRank, Driver::Destination],
    }
}

fn driver_values(
    driver: Driver,
    rows: &[&PlayerMatchInput],
    revenue_ranks: &CompetitionRanks<'_>,
) -> Vec<f64> {
    rows.iter()
        .filter_map(|row| driver_value(driver, row, revenue_ranks))
        .collect()
}

fn driver_value(
    driver: Driver,
    row: &PlayerMatchInput,
    revenue_ranks: &CompetitionRanks<'_>,
) -> Option<f64> {
    match driver {
        Driver::RevenueRank => revenue_rank_score(revenue_ranks, row),
        Driver::Destination => Some(f64::from(row.incidents.destination)),
        Driver::MinusStationAvoidance => Some(-f64::from(row.incidents.minus_station)),
        Driver::CardShop => Some(f64::from(row.incidents.card_shop)),
    }
}

fn apply_peer_selection<'a>(
    candidates: impl IntoIterator<Item = &'a mut Candidate>,
    players: &[String],
) -> Vec<CommonTopic> {
    let player_position = players
        .iter()
        .enumerate()
        .map(|(index, member_id)| (member_id.as_str(), index))
        .collect::<BTreeMap<_, _>>();
    let mut by_category = BTreeMap::<Category, Vec<&mut Candidate>>::new();
    for candidate in candidates {
        by_category
            .entry(candidate.category)
            .or_default()
            .push(candidate);
    }
    let mut topics = Vec::new();
    for (&category, items) in &mut by_category {
        items.sort_by(|left, right| {
            right
                .supported_across_events
                .cmp(&left.supported_across_events)
                .then_with(|| candidate_strength(right).total_cmp(&candidate_strength(left)))
                .then_with(|| {
                    player_position
                        .get(left.member_id.as_str())
                        .cmp(&player_position.get(right.member_id.as_str()))
                })
        });
        if items.len() >= 3 {
            let mut player_ids = items
                .iter()
                .map(|item| item.member_id.clone())
                .collect::<Vec<_>>();
            player_ids.sort_by_key(|member_id| player_position.get(member_id.as_str()));
            topics.push(CommonTopic {
                category,
                player_ids,
                candidate_count: items.len(),
                supported_across_events: items.iter().any(|item| item.supported_across_events),
                strongest_score: items.first().map_or(0.0, |item| candidate_strength(item)),
            });
        }
    }
    topics.sort_by(|left, right| {
        right
            .candidate_count
            .cmp(&left.candidate_count)
            .then_with(|| {
                right
                    .supported_across_events
                    .cmp(&left.supported_across_events)
            })
            .then_with(|| right.strongest_score.total_cmp(&left.strongest_score))
            .then_with(|| left.category.cmp(&right.category))
    });
    topics.truncate(2);
    for (category, items) in by_category {
        let shown = topics.iter().any(|topic| topic.category == category);
        for (position, candidate) in items.into_iter().enumerate() {
            candidate.peer_distinctiveness = peer_weight(position);
            if shown {
                candidate.commonness_penalty = if position == 0 { 0.90 } else { 0.75 };
                candidate.retained = position < 2;
            }
            candidate.action_advice_score = action_advice_score(candidate);
        }
    }
    topics
}

pub(crate) fn review_classification(
    target_count: usize,
    consistent: bool,
    effect: f64,
    symptom: f64,
) -> &'static str {
    if target_count < PRIMARY_CONDITIONAL_COUNT || !consistent || effect < REFERENCE_DRIVER_EFFECT {
        "verify"
    } else if symptom < 0.0 {
        "revise"
    } else {
        "reproduce"
    }
}

fn action_advice_score(candidate: &Candidate) -> f64 {
    let Some(exposure) = count_as_f64(candidate.target_count)
        .zip(count_as_f64(candidate.baseline_count))
        .and_then(|(target, baseline)| (baseline > 0.0).then_some(target / baseline))
    else {
        return 0.0;
    };
    let reliability = if candidate.target_count >= PRIMARY_CONDITIONAL_COUNT
        && candidate.supported_across_events
    {
        1.0
    } else {
        0.6
    };
    round(
        candidate.shrunk_symptom.abs()
            * candidate.contrast.effect
            * exposure
            * reliability
            * candidate.action_connection
            * candidate.peer_distinctiveness
            * candidate.commonness_penalty,
        8,
    )
}

fn candidate_strength(candidate: &Candidate) -> f64 {
    candidate.shrunk_symptom.abs() * candidate.contrast.effect
}

const fn peer_weight(position: usize) -> f64 {
    match position {
        0 => 1.0,
        1 => 0.85,
        2 => 0.70,
        _ => 0.60,
    }
}

fn shrink(value: f64, target_count: usize) -> f64 {
    let Some(target_count) = count_as_f64(target_count) else {
        return 0.0;
    };
    value * target_count / (target_count + PRIOR_WEIGHT)
}

fn rank_score(row: &PlayerMatchInput) -> f64 {
    f64::from(5 - row.rank)
}

fn play_order_comparison(rows: &[&PlayerMatchInput]) -> super::signals::PlayOrderComparison {
    let cells = (1..=4).map(|order| {
        let ranks = rows
            .iter()
            .filter(|row| row.play_order == order)
            .map(|row| f64::from(row.rank));
        let count = ranks.clone().count();
        (order, average(ranks), count)
    });
    super::signals::compare_play_orders(cells)
}

fn follows_lower_finish(rows: &[&PlayerMatchInput], index: usize) -> bool {
    // Member rows retain the canonical event and match order used by momentum.
    index
        .checked_sub(1)
        .and_then(|previous| rows.get(previous))
        .is_some_and(|row| row.rank >= 3)
}

fn revenue_rank_score(ranks: &CompetitionRanks<'_>, row: &PlayerMatchInput) -> Option<f64> {
    competition_rank_for(ranks, row).map(|rank| 5.0 - rank)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::ScopeRef;
    use crate::model::{IncidentCounts, ordered_member_ids, player_matches_by_member};

    fn build_for_test(rows: &[&PlayerMatchInput], data_quality: Option<Value>) -> Value {
        let players = ordered_member_ids(rows);
        let player_matches_by_member = player_matches_by_member(rows, &players);
        build(
            &ScopeRef::Overall,
            rows,
            &players,
            &player_matches_by_member,
            data_quality,
            &crate::compute::group_player_matches(rows),
        )
    }

    fn row(index: i32, player: i32, rank: i32) -> PlayerMatchInput {
        PlayerMatchInput {
            match_id: format!("match-{index:02}"),
            match_revision: 1,
            played_at: format!("2026-01-{index:02}T00:00:00.000000Z"),
            held_event_id: format!("event-{index:02}"),
            match_no_in_event: index,
            season_master_id: String::from("season-1"),
            map_master_id: String::from("map-1"),
            owner_member_id: String::from("member-1"),
            member_id: format!("member-{player}"),
            play_order: player,
            rank,
            total_assets_man_yen: (5 - rank) * 100,
            revenue_man_yen: (5 - rank) * 10,
            incidents: IncidentCounts {
                destination: i32::from(rank <= 2),
                card_shop: i32::from(rank <= 2),
                ..IncidentCounts::default()
            },
        }
    }

    #[test]
    fn review_uses_the_same_order_and_extremes_as_comparison() {
        let mut first = row(1, 1, 3);
        let second = row(2, 2, 1);
        first.played_at.clone_from(&second.played_at);
        first.match_id = "z".to_owned();
        assert!(!follows_lower_finish(&[&first, &second], 0));
        assert!(follows_lower_finish(&[&first, &second], 1));
        assert_eq!(play_order_comparison(&[&first; 3]).worst, None);
        let tied = row(3, 2, 3);
        assert_eq!(
            play_order_comparison(&[&first, &first, &first, &tied, &tied, &tied]).worst,
            None
        );
    }

    #[test]
    fn conditional_confidence_boundaries_are_fixed() {
        assert_eq!(conditional_quality_status(0), "no_target");
        assert_eq!(conditional_quality_status(2), "reference");
        assert_eq!(conditional_quality_status(3), "reference");
        assert_eq!(conditional_quality_status(7), "reference");
        assert_eq!(conditional_quality_status(8), "ok");
        assert!((shrink(1.0, 8) - 0.5).abs() < 1e-12);
    }

    fn shop_candidate(good: &[i32], bad: &[i32], single_event: bool) -> Option<Candidate> {
        shop_assessment(good, bad, single_event)?.candidate
    }

    fn shop_assessment(good: &[i32], bad: &[i32], single_event: bool) -> Option<Assessment> {
        let mut owned = Vec::new();
        for (index, count) in good.iter().chain(bad).enumerate() {
            let mut game = row(
                i32::try_from(index).ok()?,
                1,
                if index < good.len() { 2 } else { 4 },
            );
            game.incidents.destination = 0;
            game.incidents.card_shop = *count;
            if single_event && index < good.len() {
                game.held_event_id = String::from("only-event-with-podium");
            }
            owned.push(game);
        }
        let target_count = owned.len();
        owned.extend((20..=25).map(|index| row(index, 1, 1)));
        let baseline = owned.iter().collect::<Vec<_>>();
        let target = baseline.get(..target_count)?;
        let ranks = competition_ranks_by_match(&baseline, |game| game.revenue_man_yen);
        assess(
            "member-1",
            Category::Destination,
            target,
            &baseline,
            &ranks,
            &outcome_groups(target, OutcomeSplit::Podium),
        )
    }

    #[test]
    fn early_card_uses_the_preselected_driver_and_matches_all_action_copy() {
        // One win and two ties per podium result give δ = 1/3 for the shop only.
        let card = shop_candidate(&[1, 1], &[0, 1, 1], false)
            .map(|candidate| candidate_json(&candidate, &[]))
            .unwrap_or_default();
        assert_eq!(card.get("classification"), Some(&json!("verify")));
        assert_eq!(card.get("supportCount"), Some(&json!(2)));
        assert_eq!(
            card.pointer("/evidence/1/metricId"),
            Some(&json!("playbook.driver.cardShopCount"))
        );
        for field in [
            "actionHypothesis",
            "triggerCondition",
            "recommendedAction",
            "avoidAction",
            "postMatchCheck",
        ] {
            assert!(
                card.get(field)
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.contains("売り場") && !s.contains("収益")),
                "mismatched {field}"
            );
        }
        assert!(shop_candidate(&[1, 1], &[0, 0, 1, 1, 1], false).is_some());
        assert!(shop_candidate(&[1], &[0, 0, 1, 1, 1], false).is_none());
        assert!(shop_candidate(&[1, 1], &[0, 1, 1, 1], false).is_none());
        assert!(shop_candidate(&[1, 1], &[0, 1], false).is_some());
    }

    #[test]
    fn incidental_driver_needs_full_effect_in_small_samples() {
        let good = [row(1, 1, 2), row(2, 1, 2)];
        let mut bad = [row(3, 1, 4), row(4, 1, 4), row(5, 1, 4)];
        for item in &mut bad {
            item.incidents.card_shop = 1;
        }
        let check = |losing_games: &[PlayerMatchInput]| {
            let positive = good.iter().collect::<Vec<_>>();
            let negative = losing_games.iter().collect::<Vec<_>>();
            strongest_driver(&driver_contrasts(
                Category::Destination,
                &positive,
                &negative,
                &BTreeMap::new(),
            ))
        };
        let [first, _, _] = &mut bad;
        first.incidents.minus_station = 1;
        assert!(check(&bad).is_none());
        let [_, second, _] = &mut bad;
        second.incidents.minus_station = 1;
        assert_eq!(
            check(&bad).map(|value| value.driver),
            Some(Driver::MinusStationAvoidance)
        );
        // With an outlier, positive δ alone can contradict the reported mean.
        assert!(shop_candidate(&[1, 1], &[0, 0, 0, 0, 0, 20], false).is_none());
    }

    #[test]
    fn a_large_difference_needs_support_on_both_sides_across_events() {
        for (good, bad, single_event, expected) in [
            (vec![1], vec![0; 7], false, "verify"),
            (vec![1; 2], vec![0; 6], true, "verify"),
            (vec![1; 2], vec![0; 6], false, "revise"),
            (vec![1; 2], vec![0, 0, 1, 1, 1, 1], false, "verify"),
        ] {
            let result =
                shop_candidate(&good, &bad, single_event).map(|value| candidate_json(&value, &[]));
            assert_eq!(
                result.as_ref().and_then(|card| card.get("classification")),
                Some(&json!(expected))
            );
        }
    }

    #[test]
    fn only_the_two_visible_common_topics_suppress_individual_cards() {
        let players = (1..=4).map(|id| format!("member-{id}")).collect::<Vec<_>>();
        let mut candidates = Vec::new();
        for category in [
            Category::Destination,
            Category::PlayOrder,
            Category::Recovery,
        ] {
            for (position, member_id) in players.iter().enumerate() {
                let Some(mut candidate) = shop_candidate(&[1, 1], &[0; 6], position == 0) else {
                    continue;
                };
                candidate.member_id.clone_from(member_id);
                candidate.category = category;
                candidates.push(candidate);
            }
        }
        // A large but event-dependent contrast cannot displace supported topics.
        for candidate in &mut candidates {
            if candidate.category == Category::Destination {
                candidate.supported_across_events = false;
                candidate.shrunk_symptom = 1.0;
            }
        }
        let topics = apply_peer_selection(&mut candidates, &players);
        assert_eq!(topics.len(), 2);
        assert!(
            topics
                .iter()
                .all(|topic| topic.category != Category::Destination)
        );
        assert!(topics.iter().all(|topic| topic.player_ids == players));
        for category in [
            Category::Destination,
            Category::PlayOrder,
            Category::Recovery,
        ] {
            let kept = candidates
                .iter()
                .filter(|value| value.category == category && value.retained)
                .collect::<Vec<_>>();
            if topics.iter().any(|topic| topic.category == category) {
                assert_eq!(kept.len(), 2);
                assert!(kept.iter().all(|value| value.supported_across_events));
            } else {
                assert_eq!(kept.len(), 4);
            }
        }
    }

    #[test]
    fn ginji_cannot_justify_or_mask_minus_station_advice() {
        let proposal = |ginji: [i32; 3], minus: [i32; 3]| {
            let mut rows = [row(1, 1, 2), row(2, 1, 3), row(3, 1, 4), row(4, 1, 1)];
            for ((game, suri_no_ginji), minus_station) in rows.iter_mut().zip(ginji).zip(minus) {
                game.incidents = IncidentCounts {
                    minus_station,
                    suri_no_ginji,
                    ..IncidentCounts::default()
                };
            }
            let baseline = rows.iter().collect::<Vec<_>>();
            let ranks = competition_ranks_by_match(&baseline, |game| game.revenue_man_yen);
            player_assessments("member-1", &baseline, &ranks)
                .compared
                .iter()
                .find(|item| item.category == Category::Destination)
                .and_then(|item| item.candidate.as_ref())
                .map(|item| candidate_json(item, &[]))
        };
        assert!(
            proposal([0, 2, 2], [0, 0, 0]).is_none(),
            "only Ginji differs"
        );
        assert!(
            proposal([0, 2, 2], [1, 0, 0]).is_none(),
            "minus stops go the other way"
        );
        let card = proposal([5, 2, 2], [0, 1, 2]).unwrap_or_default();
        assert_eq!(
            card.pointer("/evidence/1/metricId"),
            Some(&json!("playbook.driver.minusStationAvoidance"))
        );
        assert_eq!(card.pointer("/evidence/1/value"), Some(&json!(1.5)));
        assert_eq!(
            card.pointer("/evidence/1/effectEstimate"),
            Some(&json!(1.0))
        );
        assert_eq!(card.get("classification"), Some(&json!("verify")));
        for field in [
            "actionHypothesis",
            "triggerCondition",
            "recommendedAction",
            "avoidAction",
            "postMatchCheck",
        ] {
            assert!(
                card.get(field)
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.contains("マイナス駅") && !s.contains("銀次")),
                "{field}"
            );
        }
    }

    #[test]
    fn revenue_compares_minus_stops_against_all_non_wins_including_second_place() {
        let mut games = [row(1, 1, 1), row(2, 1, 2), row(3, 1, 2), row(4, 1, 4)];
        let [_, second, other_second, _] = &mut games;
        second.incidents.minus_station = 1;
        other_second.incidents.minus_station = 3;
        // Only the fourth game has another player ahead on revenue.
        let leader = row(4, 2, 1);
        let baseline = games.iter().collect::<Vec<_>>();
        let mut all = baseline.clone();
        all.push(&leader);
        let ranks = competition_ranks_by_match(&all, |game| game.revenue_man_yen);
        let card = player_assessments("member-1", &baseline, &ranks)
            .compared
            .iter()
            .find(|item| item.category == Category::Revenue)
            .and_then(|item| item.candidate.as_ref())
            .map(|item| candidate_json(item, &[]))
            .unwrap_or_default();
        assert_eq!(card.get("targetCount"), Some(&json!(3)));
        assert_eq!(card.pointer("/evidence/1/value"), Some(&json!(2.0)));
        assert_eq!(card.pointer("/evidence/1/unit"), Some(&json!("count")));
        assert!(
            card.pointer("/evidence/1/label")
                .and_then(Value::as_str)
                .is_some_and(|label| label.contains("非勝利 − 勝利"))
        );
    }

    #[test]
    fn accident_does_not_reward_substituting_ginji_for_a_minus_stop() {
        let mut good = row(1, 1, 2);
        good.incidents.suri_no_ginji = 1;
        good.incidents.destination = 0;
        let mut bad = row(2, 1, 4);
        let mut other_bad = row(3, 1, 3);
        bad.incidents.minus_station = 2;
        other_bad.incidents.minus_station = 1;
        let negative = [&bad, &other_bad];
        assert!(
            strongest_driver(&driver_contrasts(
                Category::Accident,
                &[&good],
                &negative,
                &BTreeMap::new()
            ))
            .is_none()
        );
        good.incidents.destination = 1;
        assert_eq!(
            strongest_driver(&driver_contrasts(
                Category::Accident,
                &[&good],
                &negative,
                &BTreeMap::new()
            ))
            .map(|c| c.driver),
            Some(Driver::Destination)
        );
    }

    #[test]
    fn weakest_order_and_event_support_belong_to_each_condition() {
        let games = [2, 3, 4, 1, 1, 1]
            .into_iter()
            .enumerate()
            .filter_map(|(i, rank)| {
                let mut game = row(i32::try_from(i.checked_add(1)?).ok()?, 1, rank);
                game.play_order = if i < 3 { 3 } else { 1 };
                Some(game)
            })
            .collect::<Vec<_>>();
        let baseline = games.iter().collect::<Vec<_>>();
        let ranks = competition_ranks_by_match(&baseline, |game| game.revenue_man_yen);
        let mut items = player_assessments("member-1", &baseline, &ranks).compared;
        items.retain(|item| item.category == Category::PlayOrder);
        let playbook = playbook_json("member-1", &items, &[]);
        assert_eq!(
            playbook.pointer("/comparisons/0/playOrder"),
            Some(&json!(3))
        );
        assert_eq!(
            playbook.pointer("/comparisons/0/symptomDifference"),
            Some(&json!(-1.0))
        );
        assert_eq!(
            playbook.pointer("/comparisons/0/eventSupport"),
            Some(&json!("small_group"))
        );
        assert!(
            playbook
                .pointer("/primaryCard/triggerCondition")
                .and_then(Value::as_str)
                .is_some_and(|trigger| trigger.contains("3番手"))
        );
        for (same_event, support) in [(true, "event_dependent"), (false, "consistent")] {
            let assessments = shop_assessment(&[1, 1], &[0; 6], same_event)
                .into_iter()
                .collect::<Vec<_>>();
            let compared = playbook_json("member-1", &assessments, &[]);
            assert_eq!(
                compared.pointer("/comparisons/0/playOrder"),
                Some(&Value::Null)
            );
            assert_eq!(
                compared.pointer("/comparisons/0/eventSupport"),
                Some(&json!(support))
            );
        }
    }

    #[test]
    fn ranking_reserves_slots_for_distinct_actions_without_pooling_matches() {
        let mut items = Vec::new();
        for (category, driver, priority, retained) in [
            (Category::Revenue, Driver::Destination, 0.1, true),
            (Category::Destination, Driver::CardShop, 0.5, true),
            (Category::Assets, Driver::RevenueRank, 0.6, true),
            (Category::PlayOrder, Driver::CardShop, 0.7, true),
            (Category::Ginji, Driver::RevenueRank, 0.8, false),
            (Category::Recovery, Driver::MinusStationAvoidance, 0.3, true),
        ] {
            let Some(mut item) = shop_assessment(&[2, 2], &[0; 6], false) else {
                continue;
            };
            let Some(candidate) = item.candidate.as_mut() else {
                continue;
            };
            candidate.action_advice_score = priority;
            candidate.retained = retained;
            candidate.category = category;
            candidate.contrast.driver = driver;
            item.category = category;
            items.push(item);
        }
        let playbook = playbook_json("member-1", &items, &[]);
        assert_eq!(
            playbook.pointer("/primaryCard/category"),
            Some(&json!("playOrder"))
        );
        assert_eq!(
            playbook.pointer("/primaryCard/relatedCategories"),
            Some(&json!(["destination"]))
        );
        assert_eq!(
            playbook.pointer("/primaryCard/targetCount"),
            Some(&json!(8))
        );
        assert_eq!(
            playbook.pointer("/secondaryCards/0/category"),
            Some(&json!("assets"))
        );
        assert_eq!(
            playbook.pointer("/secondaryCards/0/relatedCategories"),
            Some(&json!([]))
        );
        assert_eq!(
            playbook.pointer("/secondaryCards/1/category"),
            Some(&json!("recovery"))
        );
        let statuses = playbook
            .get("comparisons")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|item| item.get("status").and_then(Value::as_str))
            .collect::<Vec<_>>();
        assert_eq!(
            statuses,
            [
                "limit",
                "related",
                "secondary",
                "primary",
                "common",
                "secondary"
            ]
        );
    }

    #[test]
    fn coverage_deduplicates_three_conditions_and_counts_related_only_intersections() {
        let owned = (1..=12)
            .map(|i| {
                let mut game = row(
                    i,
                    1,
                    match i {
                        1 | 3 => 2,
                        2 | 4 | 5 => 4,
                        _ => 1,
                    },
                );
                game.incidents.destination = 0;
                game
            })
            .collect::<Vec<_>>();
        let baseline = owned.iter().collect::<Vec<_>>();
        let ranks = competition_ranks_by_match(&baseline, |game| game.revenue_man_yen);
        let mut items = Vec::new();
        for (category, numbers, priority) in [
            (Category::Destination, [1, 2, 3], 0.9),
            (Category::Recovery, [1, 3, 4], 0.5),
            (Category::PlayOrder, [1, 4, 5], 0.3),
        ] {
            let target = baseline
                .iter()
                .copied()
                .filter(|game| numbers.contains(&game.match_no_in_event))
                .collect::<Vec<_>>();
            let groups = outcome_groups(&target, outcome_split(category));
            if let Some(mut item) =
                assess("member-1", category, &target, &baseline, &ranks, &groups)
            {
                if let Some(candidate) = &mut item.candidate {
                    candidate.action_advice_score = priority;
                }
                items.push(item);
            }
        }
        let playbook = playbook_json("member-1", &items, &[]);
        // Match 1 is in all three, match 3 is shared with the representative and match 4
        // is shared only between the related conditions.
        assert_eq!(
            playbook.pointer("/primaryCard/conditionCoverage"),
            Some(&json!({"distinctMatchCount": 5, "overlappingMatchCount": 3}))
        );
        for (index, shared) in [Value::Null, json!(2), json!(1)].iter().enumerate() {
            assert_eq!(
                playbook.pointer(&format!("/comparisons/{index}/sharedWithRepresentative")),
                Some(shared)
            );
        }
    }

    #[test]
    fn comparisons_keep_weak_and_rejected_signals_separate_from_actions() {
        let rows = [row(1, 1, 2), row(2, 1, 3), row(3, 1, 4)];
        let baseline = rows.iter().collect::<Vec<_>>();
        let ranks = competition_ranks_by_match(&baseline, |game| game.revenue_man_yen);
        let weak = assess(
            "member-1",
            Category::Recovery,
            &baseline,
            &baseline,
            &ranks,
            &outcome_groups(&baseline, OutcomeSplit::Podium),
        )
        .into_iter()
        .collect::<Vec<_>>();
        let weak_playbook = playbook_json("member-1", &weak, &[]);
        assert_eq!(weak_playbook.get("primaryCard"), Some(&Value::Null));
        assert_eq!(
            weak_playbook.pointer("/comparisons/0/status"),
            Some(&json!("weak_symptom"))
        );
        assert_eq!(
            weak_playbook.pointer("/comparisons/0/examples"),
            Some(&Value::Null)
        );
        for (bad, expected) in [
            (&[0, 1, 1, 1][..], "below_threshold"),
            (&[2, 2][..], "non_positive"),
        ] {
            let items = shop_assessment(&[1, 1], bad, false)
                .into_iter()
                .collect::<Vec<_>>();
            let playbook = playbook_json("member-1", &items, &[]);
            assert_eq!(
                playbook.pointer("/comparisons/0/status"),
                Some(&json!("no_driver"))
            );
            assert_eq!(
                playbook.pointer("/comparisons/0/metrics/2/decision"),
                Some(&json!(expected))
            );
            assert_eq!(
                playbook.pointer("/comparisons/0/examples"),
                Some(&Value::Null)
            );
        }
    }

    #[test]
    fn examples_follow_the_scope_index_and_prefer_medians_over_extremes() {
        let mut games = (1..=8)
            .map(|index| row(index, 1, if index % 2 == 1 { 2 } else { 4 }))
            .collect::<Vec<_>>();
        for (game, count) in games.iter_mut().zip([9, 1, 3, 5, 3, 1, 1, 0]) {
            game.incidents.card_shop = count;
        }
        let baseline = games.iter().collect::<Vec<_>>();
        let OutcomeGroups { positive, negative } = outcome_groups(&baseline, OutcomeSplit::Podium);
        let pairs = examples::pairs(
            Driver::CardShop,
            &positive,
            &negative,
            &baseline,
            &BTreeMap::new(),
        )
        .unwrap_or_default();
        assert_eq!(
            pairs.pointer("/supporting/positive/matchIndex"),
            Some(&json!(5))
        );
        assert_eq!(
            pairs.pointer("/supporting/negative/matchIndex"),
            Some(&json!(6))
        );
        assert_eq!(
            pairs.pointer("/counter/positive/matchIndex"),
            Some(&json!(5))
        );
        assert_eq!(
            pairs.pointer("/counter/negative/matchIndex"),
            Some(&json!(4))
        );
        let early = shop_assessment(&[1, 1], &[0, 1, 1], false)
            .and_then(|item| item.examples)
            .unwrap_or_default();
        assert_eq!(
            early.get("counter"),
            Some(&Value::Null),
            "ties are not reversals"
        );
    }

    #[test]
    fn natural_units_and_incident_breakdowns_include_unselected_metrics() {
        let mut games = [
            row(1, 1, 2),
            row(2, 1, 2),
            row(3, 1, 4),
            row(4, 1, 3),
            row(5, 1, 1),
            row(6, 1, 1),
        ];
        for (game, (ginji, minus)) in games.iter_mut().zip([(1, 0), (2, 1), (0, 2), (3, 3)]) {
            game.incidents.suri_no_ginji = ginji;
            game.incidents.minus_station = minus;
            game.incidents.destination = 0;
        }
        let baseline = games.iter().collect::<Vec<_>>();
        let ranks = competition_ranks_by_match(&baseline, |game| game.revenue_man_yen);
        let items = player_assessments("member-1", &baseline, &ranks).compared;
        let playbook = playbook_json("member-1", &items, &[]);
        let comparison = playbook
            .get("comparisons")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|item| item.get("category") == Some(&json!("destination")));
        assert_eq!(
            comparison.and_then(|item| item.get("positive")),
            Some(&json!({"count":2,"ginjiOnly":1,"minusOnly":0,"both":1}))
        );
        assert_eq!(
            comparison.and_then(|item| item.get("negative")),
            Some(&json!({"count":2,"ginjiOnly":0,"minusOnly":1,"both":1}))
        );
        for (pointer, expected) in [
            ("/metrics/0/positiveMean", json!(1.0)),
            ("/metrics/0/pairs/tied", json!(4)),
            ("/metrics/1/positiveMean", json!(0.5)),
            ("/metrics/1/negativeMean", json!(2.5)),
            ("/metrics/1/pairs/favorable", json!(4)),
            ("/metrics/1/withinEventPairs/total", json!(0)),
            ("/metrics/1/eventDirections/total", json!(0)),
            ("/metrics/1/withinEventEffect", Value::Null),
            ("/metrics/1/decision", json!("selected")),
            ("/metrics/2/pairs/favorable", json!(4)),
            ("/metrics/2/decision", json!("tie_break")),
            ("/examples/supporting/positive/value", json!(1.0)),
            ("/examples/supporting/negative/value", json!(3.0)),
        ] {
            assert_eq!(
                comparison.and_then(|item| item.pointer(pointer)),
                Some(&expected),
                "{pointer}"
            );
        }
    }

    #[test]
    fn cards_use_contract_classifications_and_never_exceed_three() {
        let owned = (1..=12)
            .flat_map(|index| {
                (1..=4).map(move |player| {
                    let rank = ((index + player - 2) % 4) + 1;
                    row(index, player, rank)
                })
            })
            .collect::<Vec<_>>();
        let rows = owned.iter().collect::<Vec<_>>();
        let payload = build_for_test(&rows, Some(json!({ "items": [], "summary": {} })));
        let entries = payload
            .get("playbookByPlayer")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        assert_eq!(entries.len(), 4);
        let mut card_count = 0_usize;
        for entry in entries {
            let mut cards = Vec::new();
            if let Some(primary) = entry.get("primaryCard").filter(|card| !card.is_null()) {
                cards.push(primary);
            }
            cards.extend(
                entry
                    .get("secondaryCards")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten(),
            );
            card_count += cards.len();
            assert!(cards.len() <= 3);
            let categories = cards
                .iter()
                .filter_map(|card| card.get("category").and_then(Value::as_str))
                .collect::<BTreeSet<_>>();
            assert_eq!(categories.len(), cards.len());
            let actions = cards
                .iter()
                .filter_map(|card| card.pointer("/evidence/1/metricId").and_then(Value::as_str))
                .collect::<BTreeSet<_>>();
            assert_eq!(actions.len(), cards.len());
            assert!(cards.iter().all(|card| matches!(
                card.get("classification").and_then(Value::as_str),
                Some("reproduce" | "revise" | "verify")
            )));
        }
        assert!(card_count > 0, "card assertions must not pass vacuously");
    }

    fn by_category<'a>(book: &'a Value, section: &str, category: &str) -> Option<&'a Value> {
        book.get(section)?
            .as_array()?
            .iter()
            .find(|item| item.get("category").and_then(Value::as_str) == Some(category))
    }

    #[test]
    fn every_condition_has_a_comparison_or_an_explicit_reason_for_its_absence() {
        let mut games = (1..=6)
            .map(|i| {
                let mut game = row(i, 1, if i <= 3 { 2 } else { 4 });
                game.play_order = if i <= 3 { 1 } else { 2 };
                game.incidents.suri_no_ginji = i32::from(i <= 2);
                game
            })
            .collect::<Vec<_>>();
        let evaluate = |inputs: &[PlayerMatchInput]| {
            let rows = inputs.iter().collect::<Vec<_>>();
            let ranks = competition_ranks_by_match(&rows, |game| game.revenue_man_yen);
            let player = player_assessments("member-1", &rows, &ranks);
            playbook_json("member-1", &player.compared, &player.uncompared)
        };
        let book = evaluate(&games);
        for (category, split, positive, negative, order, reason) in [
            ("revenue", "win", 0, 6, None, "one_sided"),
            ("destination", "podium", 0, 3, None, "one_sided"),
            ("destinationPositive", "podium", 3, 0, None, "one_sided"),
            ("playOrder", "podium", 0, 3, Some(2), "one_sided"),
            ("ginji", "podium", 2, 0, None, "too_few"),
        ] {
            assert_eq!(
                by_category(&book, "uncompared", category),
                Some(&json!({
                    "category":category,"split":split,"positiveCount":positive,"negativeCount":negative,
                    "playOrder":order,"reason":reason
                }))
            );
        }
        for (index, game) in games.iter_mut().enumerate() {
            game.rank = if index % 3 == 0 { 2 } else { 3 };
            game.incidents.suri_no_ginji = i32::from(index < 3);
        }
        let tied = evaluate(&games);
        // With both outcome groups, even a weak symptom belongs to the compared set.
        assert_eq!(by_category(&tied, "uncompared", "ginji"), None);
        assert_eq!(
            by_category(&tied, "comparisons", "ginji").and_then(|item| item.get("status")),
            Some(&json!("weak_symptom"))
        );
        assert_eq!(
            by_category(&tied, "uncompared", "playOrder"),
            Some(&json!({
                "category":"playOrder","split":"podium","playOrder":null,
                "positiveCount":null,"negativeCount":null,"reason":"tied_orders"
            }))
        );
    }

    #[test]
    fn fewer_than_three_matches_produces_an_empty_playbook() {
        let owned = (1..=2)
            .flat_map(|index| (1..=4).map(move |player| row(index, player, player)))
            .collect::<Vec<_>>();
        let rows = owned.iter().collect::<Vec<_>>();
        let payload = build_for_test(&rows, Some(json!({})));
        let entries = payload
            .get("playbookByPlayer")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        assert_eq!(entries.len(), 4);
        for entry in entries {
            assert_eq!(
                entry
                    .get("uncompared")
                    .and_then(Value::as_array)
                    .map(Vec::len),
                Some(8)
            );
            assert_eq!(
                by_category(entry, "uncompared", "playOrder").and_then(|item| item.get("reason")),
                Some(&json!("insufficient_orders"))
            );
            assert_eq!(
                by_category(entry, "uncompared", "playOrder")
                    .and_then(|item| item.get("positiveCount")),
                Some(&Value::Null)
            );
            assert_eq!(
                by_category(entry, "uncompared", "ginji").and_then(|item| item.get("reason")),
                Some(&json!("no_matches"))
            );
            assert_eq!(
                by_category(entry, "uncompared", "ginji")
                    .and_then(|item| item.get("positiveCount")),
                Some(&json!(0))
            );
        }
        assert_eq!(
            entries
                .iter()
                .filter_map(|entry| entry.pointer("/player/memberId").and_then(Value::as_str))
                .collect::<Vec<_>>(),
            vec!["member-1", "member-2", "member-3", "member-4"]
        );
        assert!(
            entries.iter().all(|entry| {
                entry.get("primaryCard").is_some_and(Value::is_null)
                    && entry
                        .get("comparisons")
                        .and_then(Value::as_array)
                        .is_some_and(Vec::is_empty)
                    && entry
                        .get("secondaryCards")
                        .and_then(Value::as_array)
                        .is_some_and(Vec::is_empty)
            }),
            "sub-threshold players must retain an explicit empty playbook"
        );
    }
}
