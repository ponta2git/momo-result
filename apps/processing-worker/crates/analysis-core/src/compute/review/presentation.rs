use std::collections::BTreeSet;

use serde_json::{Value, json};

use crate::stats::round;

use super::{
    Assessment, Candidate, Category, CommonTopic, DriverContrast, PRIMARY_CONDITIONAL_COUNT,
    REFERENCE_DRIVER_EFFECT, Uncompared, outcome_split,
    template::{symptom_metric, template},
};

pub(super) fn playbook_json(
    member_id: &str,
    items: &[Assessment],
    uncompared: &[Uncompared],
) -> Value {
    let mut ranked = items
        .iter()
        .filter_map(|item| item.candidate.as_ref())
        .filter(|candidate| candidate.retained)
        .collect::<Vec<_>>();
    ranked.sort_by(|left, right| {
        right
            .supported_across_events
            .cmp(&left.supported_across_events)
            .then_with(|| {
                right
                    .action_advice_score
                    .total_cmp(&left.action_advice_score)
            })
            .then_with(|| left.category.cmp(&right.category))
    });
    // Rank conditions first. An overlapping condition provides context, never extra weight.
    let mut seen = BTreeSet::new();
    let shown = ranked
        .iter()
        .copied()
        .filter(|candidate| seen.insert(candidate.contrast.driver))
        .take(3)
        .collect::<Vec<_>>();
    let cards = shown
        .iter()
        .map(|candidate| {
            let related = ranked
                .iter()
                .copied()
                .filter(|item| {
                    item.contrast.driver == candidate.contrast.driver
                        && item.category != candidate.category
                })
                .collect::<Vec<_>>();
            candidate_json(candidate, &related)
        })
        .collect::<Vec<_>>();
    json!({
        "player": { "memberId": member_id },
        "primaryCard": cards.first(),
        "secondaryCards": cards.iter().skip(1).collect::<Vec<_>>(),
        "uncompared": uncompared,
        "comparisons": items.iter().map(|item| comparison_json(item, &shown)).collect::<Vec<_>>(),
    })
}

fn placement(item: &Assessment, shown: &[&Candidate]) -> (&'static str, Option<usize>) {
    let Some(candidate) = &item.candidate else {
        let status = if item.weak_symptom {
            "weak_symptom"
        } else {
            "no_driver"
        };
        return (status, None);
    };
    if !candidate.retained {
        return ("common", None);
    }
    match shown
        .iter()
        .enumerate()
        .find(|(_, card)| card.contrast.driver == candidate.contrast.driver)
    {
        None => ("limit", None),
        Some((_, card)) if card.category != item.category => {
            let shared = candidate
                .matched
                .iter()
                .zip(&card.matched)
                .filter(|(left, right)| **left && **right)
                .count();
            ("related", Some(shared))
        }
        Some((0, _)) => ("primary", None),
        Some(_) => ("secondary", None),
    }
}

fn comparison_json(item: &Assessment, shown: &[&Candidate]) -> Value {
    let split = outcome_split(item.category);
    let (status, shared) = placement(item, shown);
    json!({
        "sharedWithRepresentative": shared,
        "category": item.category.code(),
        "split": split,
        "playOrder": item.play_order,
        "symptomDifference": item.raw_symptom,
        "eventSupport": item.candidate.as_ref().map(event_support),
        "positive": item.positive,
        "negative": item.negative,
        "eventCount": item.event_count,
        "status": status,
        "classification": item.candidate.as_ref().map(classification),
        "metrics": item.metrics.iter().map(|metric| metric_json(item, metric)).collect::<Vec<_>>(),
        "examples": item.examples,
    })
}

fn metric_json(item: &Assessment, metric: &DriverContrast) -> Value {
    let decision = if item.weak_symptom {
        "weak_symptom"
    } else if let Some(reason) = super::rejection_reason(metric) {
        reason
    } else {
        match item.candidate.as_ref().map(|candidate| candidate.contrast) {
            Some(chosen) if chosen.driver == metric.driver => "selected",
            Some(chosen) if chosen.effect.total_cmp(&metric.effect).is_eq() => "tie_break",
            _ => "weaker",
        }
    };
    json!({
        "metricId": metric.driver.metric_id(),
        "positiveMean": metric.positive_mean,
        "negativeMean": metric.negative_mean,
        "effectEstimate": metric.effect,
        "pairs": metric.pairs,
        "withinEventPairs": metric.within_event.pairs,
        "withinEventEffect": metric.within_event.pairs.delta(),
        "eventDirections": metric.within_event.directions,
        "minimumEffect": metric.minimum_effect,
        "decision": decision,
    })
}

/// Count each match once, including those that satisfy three or more conditions.
fn condition_coverage(candidate: &Candidate, related: &[&Candidate]) -> Value {
    if related.is_empty() {
        return json!({ "distinctMatchCount": candidate.target_count, "overlappingMatchCount": 0 });
    }
    let mut frequencies = vec![0_u8; candidate.baseline_count];
    for item in std::iter::once(candidate).chain(related.iter().copied()) {
        for (count, matched) in frequencies.iter_mut().zip(&item.matched) {
            *count += u8::from(*matched);
        }
    }
    json!({
        "distinctMatchCount": frequencies.iter().filter(|&&n| n > 0).count(),
        "overlappingMatchCount": frequencies.iter().filter(|&&n| n > 1).count(),
    })
}

pub(super) fn candidate_json(candidate: &Candidate, related: &[&Candidate]) -> Value {
    let template = template(
        candidate.category,
        candidate.contrast.driver,
        candidate.play_order,
    );
    let quality = conditional_quality_status(candidate.target_count);
    let strength = if candidate.supported_across_events {
        evidence_strength(candidate.target_count)
    } else {
        "low"
    };
    let stability = if candidate.contrast.effect < REFERENCE_DRIVER_EFFECT && strength == "high" {
        "medium"
    } else {
        strength
    };
    let classification = classification(candidate);
    let symptom_metric = symptom_metric(candidate.category);
    let driver_label = candidate.contrast.driver.label(candidate.category);
    let symptom_unit = if candidate.category == Category::Revenue {
        "rate"
    } else {
        "score"
    };
    let groups = if candidate.category == Category::Revenue {
        "勝利時と非勝利時"
    } else {
        "入賞時と下位時"
    };
    let data_reason = if candidate.supported_across_events {
        "開催を一つずつ除いても、本人の全試合平均との差と両グループの平均差の向きは変わりませんでした。"
    } else {
        "少数の試合や一度の開催に左右される可能性があります。次の開催で試す候補です。"
    };
    json!({
        "cardId": format!("playbook:{}:{}", candidate.member_id, candidate.category.code()),
        "classification": classification,
        "category": candidate.category.code(),
        "relatedCategories": related.iter().map(|item| item.category.code()).collect::<Vec<_>>(),
        "conditionCoverage": condition_coverage(candidate, related),
        "heading": template.heading,
        "actionHypothesis": format!("{}。", template.heading),
        "triggerCondition": template.trigger,
        "recommendedAction": template.recommended,
        "avoidAction": template.avoid,
        "dataReason": data_reason,
        "postMatchCheck": template.post_match,
        "plainReason": format!("{groups}を比べると、{driver_label}がプラスでした。"),
        "evidenceStrength": strength,
        "targetCount": candidate.target_count,
        "evidence": [
            {
                "metricId": symptom_metric,
                "label": "条件内と本人基準の差",
                "unit": symptom_unit,
                "value": round(candidate.raw_symptom, 6),
                "denominator": candidate.baseline_count,
                "targetCount": candidate.target_count,
                "qualityStatus": quality,
                "stabilityBand": stability,
            },
            {
                "metricId": candidate.contrast.driver.metric_id(),
                "label": driver_label,
                "unit": candidate.contrast.driver.unit(),
                "value": round(candidate.contrast.mean_difference, 6),
                "effectEstimate": round(candidate.contrast.effect, 6),
                "method": if candidate.confidence_low.is_some() { Some("event_cluster_bootstrap_v1") } else { None },
                "confidenceLow": candidate.confidence_low.map(|value| round(value, 6)),
                "confidenceHigh": candidate.confidence_high.map(|value| round(value, 6)),
                "stability": candidate.event_stability.map(|value| round(value, 6)),
                "denominator": candidate.target_count,
                "targetCount": candidate.target_count,
                "supportCount": candidate.contrast.positive_count.min(candidate.contrast.negative_count),
                "qualityStatus": quality,
                "stabilityBand": stability,
            }
        ],
        "qualityStatus": quality,
        "stabilityBand": stability,
        "supportCount": candidate.contrast.positive_count.min(candidate.contrast.negative_count),
        "actionAdviceScore": candidate.action_advice_score,
    })
}

pub(super) fn common_topic_json(topic: &CommonTopic) -> Value {
    json!({
        "topicId": format!("common:{}", topic.category.code()),
        "category": topic.category.code(),
        "heading": topic.category.common_heading(),
        "detail": format!("{}人に共通する場面です。試す行動は人によって異なる場合があります。", topic.player_ids.len()),
        "playerIds": topic.player_ids,
    })
}

fn classification(candidate: &Candidate) -> &'static str {
    super::review_classification(
        candidate.target_count,
        candidate.supported_across_events,
        candidate.contrast.effect,
        candidate.raw_symptom,
    )
}

fn event_support(candidate: &Candidate) -> &'static str {
    if candidate.supported_across_events {
        "consistent"
    } else if candidate
        .contrast
        .positive_count
        .min(candidate.contrast.negative_count)
        < 2
    {
        "small_group"
    } else {
        "event_dependent"
    }
}

pub(super) const fn conditional_quality_status(target_count: usize) -> &'static str {
    if target_count == 0 {
        "no_target"
    } else if target_count < PRIMARY_CONDITIONAL_COUNT {
        "reference"
    } else {
        "ok"
    }
}

const fn evidence_strength(target_count: usize) -> &'static str {
    if target_count >= 20 {
        "high"
    } else if target_count >= PRIMARY_CONDITIONAL_COUNT {
        "medium"
    } else {
        "low"
    }
}
