//! Validate the shape, then bind every reviewed condition, observation,
//! proposal and abstention independently to this publication's evidence.
use std::collections::BTreeSet;

use serde_json::{Value, json};

use super::{Metric, Prepared, Reading, Rejection, Source, schema};

mod prose;

type Result<T> = std::result::Result<T, Rejection>;

const fn invalid(field: &'static str, code: &'static str) -> Rejection {
    Rejection { field, code }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}
fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// Compare labels without affecting the displayed text.
fn fold(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '\u{200b}' | '\u{feff}'))
        .map(|c| match c {
            '！'..='～' => char::from_u32(u32::from(c) - 0xfee0).unwrap_or(c),
            _ => c,
        })
        .collect()
}

fn contains(text: &str, cues: &[&str]) -> bool {
    cues.iter().any(|cue| text.contains(cue))
}

fn mentions(metric: Metric, words: &str) -> bool {
    match metric {
        Metric::Revenue => words.contains("収益"),
        Metric::Destination => contains(words, &["到着", "先着", "目的地に着"]),
        Metric::Minus => contains(words, &["赤マス", "マイナス駅"]),
        Metric::Shop => contains(words, &["売り場", "売場"]),
    }
}

fn claim(prepared: &Prepared, ids: &[&str], words: &str, field: &'static str) -> Result<()> {
    let sources = ids
        .iter()
        .filter_map(|key| prepared.sources.get(*key))
        .collect::<Vec<_>>();
    let measured = [
        Metric::Revenue,
        Metric::Destination,
        Metric::Minus,
        Metric::Shop,
    ]
    .into_iter()
    .any(|m| mentions(m, words));
    let matching = |s: &&Source| !measured || s.metric.is_some_and(|m| mentions(m, words));
    if measured && sources.iter().any(|s| s.metric.is_some()) && !sources.iter().any(matching) {
        return Err(invalid(field, "metric_mismatch"));
    }
    for opponent in &prepared.opponents {
        if words.contains(opponent)
            && !sources
                .iter()
                .copied()
                .filter(matching)
                .any(|s| s.opponent.as_ref() == Some(opponent))
        {
            return Err(invalid(field, "opponent_mismatch"));
        }
    }
    Ok(())
}

fn references<'a>(
    prepared: &Prepared,
    items: &'a [Value],
    field: &'static str,
    actionable: bool,
) -> Result<Vec<&'a str>> {
    if items.is_empty() {
        return Err(invalid(field, "missing_reference"));
    }
    let mut seen = BTreeSet::new();
    items
        .iter()
        .map(|item| {
            let id = item.as_str().ok_or_else(|| invalid(field, "shape"))?;
            let source = prepared
                .sources
                .get(id)
                .ok_or_else(|| invalid(field, "unknown_reference"))?;
            if !seen.insert(id) {
                return Err(invalid(field, "duplicate_reference"));
            }
            if actionable && !source.eligible {
                return Err(invalid(field, "insufficient_evidence"));
            }
            Ok(id)
        })
        .collect()
}

fn reviews(prepared: &Prepared, items: &[Value]) -> Result<()> {
    if !(1..=2).contains(&items.len()) {
        return Err(invalid("reviews", "count"));
    }
    let mut reviewed = BTreeSet::new();
    for (index, item) in items.iter().enumerate() {
        prose::validate(item, "reviews", &prepared.opponents)?;
        let condition = text(item, "condition");
        let ids = references(
            prepared,
            list(item, "refs"),
            "reviews",
            text(item, "verdict") != "保留",
        )?;
        if ids != [condition]
            || !condition.starts_with('H')
            || !reviewed.insert(condition)
            || (index == 0
                && prepared
                    .primary
                    .as_deref()
                    .is_some_and(|id| id != condition))
        {
            return Err(invalid("reviews", "condition_mismatch"));
        }
        claim(prepared, &ids, text(item, "judgment"), "reviews")?;
    }
    Ok(())
}

// Unify superficial differences before testing whether two choices really
// have distinct conditions. Leave semantic paraphrases to the instructed model.
fn label(action: &Value, field: &str) -> String {
    let value = fold(text(action, field));
    let label = value.trim_end_matches(['。', '!', '?']);
    if field == "when" {
        return ["とき", "場合"]
            .iter()
            .find_map(|suffix| label.strip_suffix(suffix))
            .unwrap_or(label)
            .to_owned();
    }
    label.to_owned()
}

fn layout(answer: &Value) -> &'static str {
    match (text(answer, "presentation"), list(answer, "actions")) {
        (_, [_]) => "single",
        ("branch", [a, b]) if label(a, "when") != label(b, "when") => "branch",
        ("tradeoff", [a, b])
            if label(a, "when") == label(b, "when") && label(a, "goal") != label(b, "goal") =>
        {
            "tradeoff"
        }
        _ => "list",
    }
}

fn proposal<'a>(prepared: &Prepared, answer: &'a Value) -> Result<Vec<&'a str>> {
    let evidence = references(prepared, list(answer, "evidence"), "evidence", true)?;
    claim(
        prepared,
        &evidence,
        text(answer, "observation"),
        "observation",
    )?;
    let actions = list(answer, "actions");
    if actions.is_empty() {
        return Err(invalid("actions", "count"));
    }
    let mut distinct = BTreeSet::new();
    for action in actions {
        prose::validate(action, "actions", &prepared.opponents)?;
        let refs = references(prepared, list(action, "refs"), "actions", true)?;
        if !refs.iter().all(|id| evidence.contains(id)) {
            return Err(invalid("actions", "unrelated_reference"));
        }
        claim(prepared, &refs, text(action, "basis"), "basis")?;
        if !distinct.insert(label(action, "choose")) {
            return Err(invalid("actions", "duplicate_action"));
        }
    }
    Ok(evidence)
}

pub(super) fn validate(prepared: &Prepared, raw: &Value) -> Result<Reading> {
    let mut candidate = raw.clone();
    // A bad layout hint does not justify discarding a useful text. Never
    // accept an object, markup or instructions as a replacement for a tag.
    if let Some(answer) = candidate
        .get_mut("answer")
        .filter(|a| text(a, "status") == "proposal")
    {
        if answer.get("presentation").is_some_and(|v| {
            !v.is_null()
                && v.as_str().is_none_or(|s| {
                    s.len() > 32
                        || !s
                            .bytes()
                            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_'))
                })
        }) {
            return Err(invalid("presentation", "shape"));
        }
        let display = layout(answer);
        answer
            .as_object_mut()
            .ok_or_else(|| invalid("answer", "shape"))?
            .insert("presentation".into(), json!(display));
    }
    if !schema::matches(&prepared.request.schema, &candidate) {
        return Err(invalid("answer", "shape"));
    }
    reviews(prepared, list(&candidate, "reviews"))?;
    let mut answer = candidate
        .get_mut("answer")
        .map(Value::take)
        .ok_or_else(|| invalid("answer", "shape"))?;
    prose::validate(&answer, "answer", &prepared.opponents)?;
    let ids = if text(&answer, "status") == "proposal" {
        proposal(prepared, &answer)?
    } else {
        let refs = references(prepared, list(&answer, "holdRefs"), "holdRefs", false)?;
        claim(prepared, &refs, text(&answer, "hold"), "hold")?;
        refs
    };
    let citations = ids
        .iter()
        .map(|id| {
            prepared
                .sources
                .get(*id)
                .map(|s| s.citation.clone())
                .ok_or_else(|| invalid("answer", "unknown_reference"))
        })
        .collect::<Result<Vec<_>>>()?;
    if let Some(actions) = answer.get_mut("actions").and_then(Value::as_array_mut) {
        for action in actions {
            action
                .as_object_mut()
                .ok_or_else(|| invalid("actions", "shape"))?
                .retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "when"
                            | "goal"
                            | "choose"
                            | "benefit"
                            | "concession"
                            | "watch"
                            | "switch"
                            | "refs"
                    )
                });
        }
    }
    Ok(Reading { answer, citations })
}
