//! Offline evaluation adapter. Reads a single local request, replays the Rust
//! calculation and writes one JSON document. Never performs network I/O.

use std::io::{self, Read};

use momo_analysis_core::{
    compute::{ComputedResourceKind, try_for_each_resource},
    insight::{Snapshot, Target, prepare},
    model::AnalysisInput,
    payload::PayloadSetValidator,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    analysis: AnalysisInput,
    #[serde(flatten)]
    target: Target,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "op", rename_all = "snake_case")]
enum Job {
    Prepare {
        source: Source,
    },
    Validate {
        source: Source,
        binding: String,
        answer: Value,
    },
}

#[derive(Debug, thiserror::Error)]
enum CalculationError {
    #[error("calculation failed")]
    Compute(#[from] momo_analysis_core::compute::ComputeError),
    #[error("evidence failed validation")]
    Validation(#[from] momo_analysis_core::payload::PayloadError),
    #[error("incomplete match context")]
    Context(#[from] serde_json::Error),
}

fn run(job: Job) -> Result<Value, &'static str> {
    let (source, validation) = match job {
        Job::Prepare { source } => (source, None),
        Job::Validate {
            source,
            binding,
            answer,
        } => (source, Some((binding, answer))),
    };
    let analysis = source
        .analysis
        .try_into_normalized()
        .map_err(|_error| "invalid analysis input")?;
    // The local replay knows private identifiers absent from the projected
    // match contexts, including identifiers of other seasons and events.
    if source.target.names.values().any(|display| {
        analysis.player_matches().iter().any(|row| {
            [
                &row.held_event_id,
                &row.season_master_id,
                &row.map_master_id,
                &row.owner_member_id,
                &row.member_id,
                &row.match_id,
                &row.played_at,
            ]
            .contains(&display)
        })
    }) {
        return Err("display name uses an analysis identifier");
    }
    let mut aggregate = None;
    let mut review = None;
    let mut contexts = Vec::new();
    let mut achievements = None;
    let mut validator = PayloadSetValidator::for_title(analysis.game_title_id());
    try_for_each_resource::<CalculationError>(&analysis, |r| {
        validator.add_computed(&r)?;
        if matches!(r.kind, ComputedResourceKind::Achievements) {
            achievements = Some(r.payload);
        } else if source.target.scope == r.scope {
            match r.kind {
                ComputedResourceKind::Aggregate => aggregate = Some(r.payload),
                ComputedResourceKind::Review => review = Some(r.payload),
                ComputedResourceKind::MatchContext { .. } => {
                    contexts.push(serde_json::from_value(r.payload)?);
                }
                ComputedResourceKind::Drilldown { .. }
                | ComputedResourceKind::OutlookSummary
                | ComputedResourceKind::OutlookReference { .. }
                | ComputedResourceKind::Achievements => {}
            }
        }
        Ok(())
    })
    .map_err(|_error| "invalid calculation")?;
    validator.finish().map_err(|_error| "invalid publication")?;
    let prepared = prepare(
        &source.target,
        Snapshot {
            game_title_id: analysis.game_title_id(),
            input_revision: analysis.input_revision(),
            aggregate: aggregate.as_ref().ok_or("missing aggregate")?,
            review: review.as_ref().ok_or("missing review")?,
            contexts: &contexts,
            achievements: achievements.as_ref(),
        },
    )
    .map_err(|_error| "invalid target or evidence")?;
    if let Some((binding, answer)) = validation {
        return Ok(match prepared.validate(&binding, &answer) {
            Ok(reading) => json!({"accepted":true,"reading":reading}),
            Err(reason) => json!({"accepted":false,"reason":reason}),
        });
    }
    let mut result =
        serde_json::to_value(prepared.request()).map_err(|_error| "invalid preparation")?;
    result
        .as_object_mut()
        .ok_or("missing preparation")?
        .insert("binding".into(), json!(prepared.binding()));
    Ok(result)
}

fn main() -> Result<(), &'static str> {
    let mut input = io::stdin().lock().take(64 * 1024 * 1024);
    let request = serde_json::from_reader(&mut input).map_err(|_error| "invalid local request")?;
    if input.limit() == 0 {
        return Err("local request too large");
    }
    drop(input);
    serde_json::to_writer(io::stdout().lock(), &run(request)?).map_err(|_error| "write failed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_adapter_accepts_only_the_specific_input_contract() {
        let mut source = json!({
            "analysis":{"gameTitleId":"example","inputRevision":0,"rows":[]},
            "ruleSet":"momotetsu_2_one_year","artifact":"example","scope":{"kind":"overall"},
            "map":null,"names":{},"subject":"synthetic"
        });
        let decode =
            |source: &Value| serde_json::from_value::<Job>(json!({"op":"prepare","source":source}));
        assert!(
            decode(&source).is_ok(),
            "expected the defined replay envelope"
        );
        if let Some(fields) = source.as_object_mut() {
            fields.insert("hasMemo".into(), json!(false));
        }
        assert!(
            decode(&source).is_err(),
            "reject even a metadata-only note field"
        );
    }
}
