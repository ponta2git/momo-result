//! Retain all decisions, including rejected comparisons, and trace each example
//! through the chosen scope to the confirmed result and its revision.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{Panel, Prepared, Result, Summary, Target, follow, list};
use crate::insight::{
    EvidenceUse, Metric, Source,
    facts::{self, Condition},
};

fn trace(p: &Prepared, id: &str, panel: &Panel, target: &Target) -> Result<Value> {
    let source = p.sources.get(id).ok_or("unknown choice")?;
    let hint = if source.usage == EvidenceUse::Action {
        "branch"
    } else {
        "single"
    };
    let reading = p
        .validate(
            p.binding(),
            &json!({"ref":p.first_choice(id),"presentation":hint}),
        )
        .map_err(|error| format!("{}: {}", error.field, error.code))?;
    if reading.citations.as_slice() != std::slice::from_ref(&source.citation) {
        return Err("citation changed".into());
    }
    let refs = json!([id]);
    let acting = source.usage == EvidenceUse::Action;
    let status = if acting { "proposal" } else { "hold" };
    if reading.answer.get("status").and_then(Value::as_str) != Some(status)
        || !acting && reading.answer.get("holdRefs") != Some(&refs)
        || acting
            && (reading.answer.get("evidence") != Some(&refs)
                || list(&reading.answer, "actions")?
                    .iter()
                    .any(|a| a.get("refs") != Some(&refs)))
    {
        return Err("mismatched decision".into());
    }
    let revisions = trace_examples(source, id, panel, target)?;
    // Keep the ordered source indices and revisions for local reproduction.
    // IDs and timestamps were checked against the source and stay out of the log.
    let examples = list(&source.citation, "examples")?.iter().map(|sample| {
        json!({"kind":sample.get("kind"),"matchIndex":sample.get("matchIndex"),
               "rank":sample.get("rank"),"value":sample.get("value"),
               "opponentRank":sample.get("opponentRank"),"opponentValue":sample.get("opponentValue")})
    }).collect::<Vec<_>>();
    let citation = &source.citation;
    let proof = json!({"id":id, "label":citation.get("label"), "comparison":citation.get("comparison"),
                       "groups":citation.get("groups"), "unit":citation.get("unit"), "examples":examples});
    Ok(json!({"reading":{"answer":reading.answer,"citations":[proof]},"revisions":revisions}))
}

fn trace_examples<'a>(
    source: &Source,
    id: &str,
    panel: &'a Panel,
    target: &Target,
) -> Result<Vec<&'a str>> {
    let mut revisions = Vec::new();
    let other = follow::opponent(target, id);
    let turn = follow::order(panel, &target.subject)?;
    let condition = Condition::freeze(id, &panel.contexts, &target.subject, turn)?;
    let examples = list(&source.citation, "examples")?;
    if !(examples.len().is_multiple_of(2))
        || source.usage == EvidenceUse::Action && examples.is_empty()
    {
        return Err("missing support or incomplete pair".into());
    }
    let mut upper = 0.0;
    for (position, example) in examples.iter().enumerate() {
        let index = example
            .get("matchIndex")
            .and_then(Value::as_u64)
            .and_then(|i| usize::try_from(i).ok())
            .and_then(|i| i.checked_sub(1))
            .ok_or("bad match index")?;
        let game = panel.contexts.get(index).ok_or("unbound match")?;
        let metric = source.metric.ok_or("missing example metric")?;
        let own = game.player(&target.subject)?;
        let player = other.map(|name| game.player(name)).transpose()?;
        let previous = index
            .checked_sub(1)
            .and_then(|n| panel.contexts.get(n))
            .map(|c| c.player(&target.subject).map(|p| p.rank))
            .transpose()?;
        let higher = player.map_or_else(
            || {
                if id == "H1" {
                    own.rank == 1
                } else {
                    own.rank <= 2
                }
            },
            |p| own.rank < p.rank,
        );
        let supporting = position < 2;
        let kind = if supporting { "support" } else { "counter" };
        if !condition.includes(own, previous)
            || higher != position.is_multiple_of(2)
            || example.get("kind").and_then(Value::as_str) != Some(kind)
            || example.get("matchId").and_then(Value::as_str) != Some(game.match_id())
            || example.get("playedAt").and_then(Value::as_str) != Some(game.played_at())
            || example.get("rank") != Some(&json!(own.rank))
            || example.get("value").and_then(Value::as_f64) != Some(metric.value(own))
            || example.get("opponentRank") != Some(&json!(player.map(|v| v.rank)))
            || example.get("opponentValue").and_then(Value::as_f64)
                != player.map(|v| metric.value(v))
        {
            return Err("example does not match source".into());
        }
        let gap = metric.value(own) - player.map_or(0.0, |p| metric.value(p));
        let score = if matches!(metric, Metric::Revenue | Metric::Minus) {
            -gap
        } else {
            gap
        };
        if higher {
            upper = score;
        } else {
            let contrast = source
                .input
                .get("contrast")
                .and_then(Value::as_f64)
                .ok_or("example without comparison")?;
            let oriented = (upper - score) * contrast;
            if oriented == 0.0 || (oriented > 0.0) != supporting {
                return Err("reversed supporting example or counterexample".into());
            }
        }
        revisions.push(game.source_revision());
    }
    Ok(revisions)
}

#[derive(Deserialize, Serialize)]
struct Measure {
    metric: Option<String>,
    contrast: Option<f64>,
    personal: bool,
    #[serde(rename = "use")]
    allowed: bool,
    counts: Option<[u32; 2]>,
    reason: String,
}

#[derive(Serialize)]
pub(super) struct Candidate {
    #[serde(flatten)]
    measure: Measure,
    turn: Option<u8>,
    opponent: Option<String>,
    support: bool,
    counter: bool,
    direction: Option<&'static str>,
    #[serde(skip)]
    fixed_personal: Option<(Condition, Metric)>,
    #[serde(rename = "fixedDirection", skip_serializing_if = "Option::is_none")]
    fixed_direction: Option<&'static str>,
}

pub(super) type Profile = BTreeMap<String, Candidate>;

pub(super) fn facts(p: &Prepared) -> BTreeMap<&str, &Value> {
    p.sources
        .iter()
        .map(|(id, source)| (id.as_str(), &source.input))
        .collect()
}

pub(super) fn profile(
    p: &Prepared,
    target: &Target,
    panel: &Panel,
    baseline: Option<&Profile>,
    summary: &mut Summary,
) -> Result<Profile> {
    let mut candidates = Profile::new();
    let worst = follow::order(panel, &target.subject)?;
    for (id, source) in &p.sources {
        let turn = if id == "H4" { worst } else { None };
        let measure = Measure::deserialize(&source.input)?;
        if measure.allowed != (source.usage == EvidenceUse::Action)
            || measure.metric.as_deref() != source.metric.map(Metric::key)
        {
            return Err("exported and local permissions or metrics disagree".into());
        }
        let examples = list(&source.citation, "examples")?;
        let has = |kind: &str| {
            examples
                .iter()
                .any(|e| e.get("kind").and_then(Value::as_str) == Some(kind))
        };
        // Reselection can change the chosen metric. Report the original
        // contrast separately so a selection change cannot hide its sign.
        let mut fixed_direction = None;
        let mut fixed_personal = None;
        let direction = if let Some(all) = baseline {
            summary.reassigned_personal += usize::from(measure.personal);
            if let Some(original) = all.get(id)
                && let Some((condition, metric)) = original.fixed_personal
            {
                let after = facts::contrast(
                    &panel.contexts,
                    &target.subject,
                    None,
                    condition,
                    metric,
                    None,
                )?;
                fixed_direction = Some(
                    summary
                        .fixed_personal_after_shuffle
                        .compare(original.measure.contrast, after),
                );
            }
            all.get(id).map(|original| {
                let same = original.measure.metric == measure.metric && original.turn == turn;
                let before = original.measure.contrast;
                let after = measure.contrast.filter(|_| same);
                if original.measure.personal {
                    summary.personal_after_shuffle.compare(before, after);
                }
                summary.after_shuffle.compare(before, after)
            })
        } else {
            summary.candidates += 1;
            summary.personal += usize::from(measure.personal);
            if measure.personal {
                fixed_personal = Some((
                    Condition::freeze(id, &panel.contexts, &target.subject, turn)?,
                    source.metric.ok_or("missing personal metric")?,
                ));
            }
            match measure.counts {
                None | Some([0, _] | [_, 0]) => summary.unavailable += 1,
                Some([a, b]) if a.min(b) < 3 => summary.small += 1,
                Some(_) => {}
            }
            None
        };
        candidates.insert(
            id.clone(),
            Candidate {
                measure,
                turn,
                direction,
                fixed_personal,
                fixed_direction,
                opponent: follow::opponent(target, id)
                    .and_then(|key| target.names.get(key))
                    .cloned(),
                support: has("support"),
                counter: has("counter"),
            },
        );
    }
    Ok(candidates)
}

pub(super) fn readings(
    p: &Prepared,
    panel: &Panel,
    target: &Target,
    summary: &mut Summary,
) -> Result<Value> {
    if p.choices.is_empty() {
        return Err("no permitted response".into());
    }
    let mut results = BTreeMap::new();
    for id in &p.choices {
        let reading = trace(p, id, panel, target).unwrap_or_else(|err| {
            summary.failures += 1;
            json!({"failure":err.to_string()})
        });
        results.insert(id, reading);
    }
    Ok(json!(results))
}
