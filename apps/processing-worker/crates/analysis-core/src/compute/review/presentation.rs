use serde_json::{Value, json};

use crate::stats::round;

use super::{
    Candidate, Category, CommonTopic, PRIMARY_CONDITIONAL_COUNT, REFERENCE_DRIVER_EFFECT,
    template::{symptom_metric, template},
};

pub(super) fn candidate_json(candidate: &Candidate) -> Value {
    let template = template(candidate.category, candidate.contrast.driver);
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
        "開催を一つずつ除いても、本人の通常時との差と両グループの平均差の向きは変わりませんでした。"
    } else {
        "少数の試合や一度の開催に左右される可能性があります。次の開催で試す候補です。"
    };
    json!({
        "cardId": format!("playbook:{}:{}", candidate.member_id, candidate.category.code()),
        "classification": classification,
        "category": candidate.category.code(),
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
        "detail": format!("{}人に共通する行動仮説です。", topic.player_ids.len()),
        "playerIds": topic.player_ids,
    })
}

fn classification(candidate: &Candidate) -> &'static str {
    if candidate.target_count < PRIMARY_CONDITIONAL_COUNT
        || !candidate.supported_across_events
        || candidate.contrast.effect < REFERENCE_DRIVER_EFFECT
    {
        "verify"
    } else if candidate.normalized_symptom < 0.0 {
        "revise"
    } else {
        "reproduce"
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
