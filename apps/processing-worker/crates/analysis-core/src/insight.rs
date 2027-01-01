//! Build a restricted, qualitative review from a single immutable analysis.
//!
//! The calculation owns neither a provider nor a queue. A caller must read a validated
//! publication, preserve the local binding with its job and send only the instructions,
//! input and schema. Match identifiers and dates are added to citations locally.

mod answer;
#[cfg(test)]
mod audit;
mod context;
mod evidence;
mod facts;
mod knowledge;
mod names;

pub use context::{MatchContext, Supplement};
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;

use crate::{
    canonical::{canonicalize_value, sha256_prefixed},
    contract::{ARTIFACT_VALIDATION_CONTRACT_ID, ScopeRef},
};

/// Shared version of the generation material and the validated reading.
pub const VERSION: &str = "review-insight-v12";
const MAX_TEXT_BYTES: usize = 4096;
const INSTRUCTIONS: &str = include_str!("insight/instructions.txt");

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub enum Rules {
    #[serde(rename = "momotetsu_2_one_year")]
    Momotetsu2OneYear,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub enum Map {
    #[serde(rename = "東日本")]
    East,
    #[serde(rename = "西日本")]
    West,
}

/// The service resolves the permitted title, scope and display names before preparation.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Target {
    pub rule_set: Rules,
    pub artifact: String,
    pub scope: ScopeRef,
    pub map: Option<Map>,
    pub subject: String,
    pub names: BTreeMap<String, String>,
}

/// All sections must come from one artifact accepted by the publication validator.
///
/// Contexts follow the scope's one-based match order. Only the selected examples
/// and recent results are projected. Achievement summaries are lifetime-only.
#[derive(Clone, Copy)]
pub struct Snapshot<'a> {
    pub game_title_id: &'a str,
    pub input_revision: i64,
    pub aggregate: &'a Value,
    pub review: &'a Value,
    pub contexts: &'a [MatchContext],
    pub achievements: Option<&'a Value>,
}

#[derive(Clone, Copy, Debug, Error, Eq, PartialEq)]
pub enum PrepareError {
    #[error("scope, title, roster or analysis version mismatch")]
    Scope,
    #[error("invalid review evidence or match reference")]
    Evidence,
    #[error("input contains restricted data")]
    Restricted,
}

#[derive(Serialize)]
pub struct Request {
    pub version: &'static str,
    pub instructions: &'static str,
    pub input: Value,
    pub schema: Value,
}

/// Kept separate from the outbound material. No provider response can add a
/// match, denominator, actor, numeric value, date or link to a citation.
pub struct Prepared {
    binding: String,
    request: Request,
    sources: BTreeMap<String, Source>,
    choices: Vec<String>,
}

struct Source {
    citation: Value,
    input: Value,
    statement: String,
    related: Option<facts::Related>,
    metric: Option<Metric>,
    usage: EvidenceUse,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum EvidenceUse {
    Action,
    Hold(HoldPriority),
}

/// A measured tie and an unavailable comparison are distinct even on a hold.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
enum HoldPriority {
    Reversal,
    Measured,
    Unmeasured,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Metric {
    Revenue,
    Destination,
    Minus,
    Shop,
}

/// Prepare the generation material and retain the corresponding local evidence index.
///
/// # Errors
///
/// Fails closed on an inconsistent snapshot, a scope mismatch, a missing reference
/// or restricted text. A missing metric group is valid evidence for withholding advice.
pub fn prepare(target: &Target, snapshot: Snapshot<'_>) -> Result<Prepared, PrepareError> {
    names::check(target)?;
    let evidence::Material {
        input,
        sources,
        choices,
    } = evidence::build(target, snapshot)?;
    let request = Request {
        version: VERSION,
        instructions: INSTRUCTIONS,
        schema: answer::schema(
            input.get("choices").ok_or(PrepareError::Evidence)?,
            input.get("hold") == Some(&Value::Bool(true)),
        ),
        input,
    };
    // Commit to both the exported facts and their non-exported local identities.
    // Refuse reuse across revisions, members, scopes, changed models of the data or prompts.
    let local = json!({
        "contract": ARTIFACT_VALIDATION_CONTRACT_ID, "target":target,
        "game":snapshot.game_title_id, "revision": snapshot.input_revision,
        "request": request, "citations":sources.values().map(|s| &s.citation).collect::<Vec<_>>(),
        "matches":snapshot.contexts.iter().map(|c| (c.match_id(),c.source_revision())).collect::<Vec<_>>()
    });
    let binding =
        sha256_prefixed(&canonicalize_value(&local).map_err(|_error| PrepareError::Evidence)?);
    Ok(Prepared {
        binding,
        request,
        sources,
        choices,
    })
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct Rejection {
    pub field: &'static str,
    pub code: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Reading {
    pub answer: Value,
    pub citations: Vec<Value>,
}

impl Prepared {
    #[cfg(test)]
    // Replay the first offered decision for a source without manufacturing
    // alternative combinations of evidence and plans. Holds use the source directly.
    fn first_choice<'a>(&'a self, id: &'a str) -> &'a str {
        self.request()
            .input
            .get("choices")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .find(|choice| {
                choice
                    .split_once('/')
                    .is_some_and(|(evidence, _)| evidence == id)
            })
            .unwrap_or(id)
    }

    #[must_use]
    pub const fn request(&self) -> &Request {
        &self.request
    }

    /// Opaque local correlation value. Never include this in the prompt.
    #[must_use]
    pub fn binding(&self) -> &str {
        &self.binding
    }

    /// Validate one completed generation. The caller checks transport outcomes
    /// (e.g. refusal or truncation) separately, before passing the parsed answer.
    ///
    /// # Errors
    ///
    /// Returns the failed field and a stable code. Diagnostics never echo generated text.
    pub fn validate(&self, binding: &str, answer: &Value) -> Result<Reading, Rejection> {
        if binding != self.binding || self.request.version != VERSION {
            return Err(Rejection {
                field: "binding",
                code: "stale_source",
            });
        }
        answer::validate(self, answer)
    }
}

#[cfg(test)]
mod tests;
