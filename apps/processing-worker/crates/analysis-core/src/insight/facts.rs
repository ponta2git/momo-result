//! The scope of a claim is fixed by its reference. Each allowed reference
//! owns one proposition, a reader-facing explanation and a bounded projection
//! of the same measurements. No threshold depends on a player's display name.
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{
    EvidenceUse, HoldPriority, Map, MatchContext, Metric, PrepareError, Snapshot, Target,
    context::Player,
    evidence::{condition::condition, rows},
};

mod comparison;
mod condition;
mod decision;
mod outcomes;
mod related;
mod selection;
pub(super) use related::Related;
mod shop;
#[cfg(test)]
mod tests;

use comparison::{Comparison, Delta};
pub(super) use condition::Condition;
use condition::Record;
use decision::{Decision, Peers};
use outcomes::Baseline;
#[cfg(test)]
pub(super) use shop::expected_gap;
#[cfg(test)]
pub(super) use tests::fixture;

type Result<T> = std::result::Result<T, PrepareError>;
const BAD: PrepareError = PrepareError::Evidence;

pub(super) const MIN_GROUP: u32 = 3;

pub(super) struct Facts {
    pub(super) comparisons: BTreeMap<String, Fact>,
    pub(super) shop: Value,
}

pub(super) struct Fact {
    pub(super) input: Value,
    pub(super) statement: String,
    pub(super) detail: String,
    pub(super) usage: EvidenceUse,
    pub(super) metric: Option<Metric>,
    pub(super) citation: Option<Value>,
    pub(super) related: Option<Related>,
    pub(super) figure: Option<Value>,
}

// A candidate is either a previously ranked standard condition, one of the
// published head-to-head metrics, or a fixed (never searched) shop contrast.
struct Candidate<'a> {
    id: &'a str,
    label: &'a str,
    metric: Option<Metric>,
    opponent: Option<&'a str>,
    order: Option<u8>,
    published: Option<&'a Value>,
}

impl Candidate<'_> {
    fn eligible(&self) -> bool {
        self.opponent.is_some()
            || self.published.is_none_or(|row| {
                matches!(
                    row.get("status").and_then(Value::as_str),
                    Some("primary" | "secondary" | "common")
                )
            })
    }

    // A publication is validated before preparation. Also reconcile the new
    // supplement against the published groups before joining their citations.
    fn reconcile(&self, counts: Option<[u32; 2]>, measured: Option<&Comparison>) -> Result<()> {
        let Some(row) = self.published else {
            return Ok(());
        };
        if measured.is_some_and(|comparison| !comparison.agrees_with(row, self.opponent.is_some()))
        {
            return Err(BAD);
        }
        let number = |path| row.pointer(path).and_then(Value::as_u64);
        let groups = if self.opponent.is_some() {
            [number("/ahead/matchCount"), number("/behind/matchCount")]
        } else if row.get("reason").is_some() {
            [number("/positiveCount"), number("/negativeCount")]
        } else {
            [number("/positive/count"), number("/negative/count")]
        };
        if groups != counts.map_or([None, None], |pair| pair.map(|n| Some(u64::from(n)))) {
            return Err(BAD);
        }
        Ok(())
    }

    fn evaluate(
        &self,
        target: &Target,
        snapshot: Snapshot<'_>,
        baseline: &Baseline<'_>,
    ) -> Result<Fact> {
        let condition = Condition::freeze(self.id, snapshot.contexts, &target.subject, self.order)?;
        let records = condition.records(snapshot.contexts, &target.subject, self.opponent, None)?;
        let defined = !matches!(condition, Condition::Order(None));
        let counts = if defined {
            let n = records.iter().filter(|r| r.positive).count();
            Some([
                u32::try_from(n).map_err(|_err| BAD)?,
                u32::try_from(records.len() - n).map_err(|_err| BAD)?,
            ])
        } else {
            None
        };
        let measured = self
            .metric
            .map(|m| Comparison::measure(snapshot.contexts, &target.subject, &records, m))
            .transpose()?;
        let comparison = measured.as_ref();
        let delta = comparison.and_then(|c| c.all.delta());
        self.reconcile(counts, comparison)?;
        let decision = Decision::decide(self, comparison, &records, counts);
        let usage = match (decision, delta) {
            (Decision::Action | Decision::Slice(_), None) => return Err(BAD),
            (Decision::Action, Some(_)) => EvidenceUse::Action,
            (Decision::Slice(_), Some(_)) => EvidenceUse::Hold(HoldPriority::Reversal),
            (_, Some(_)) => EvidenceUse::Hold(HoldPriority::Measured),
            (_, None) => EvidenceUse::Hold(HoldPriority::Unmeasured),
        };
        let peers = Peers::assess(self, target, snapshot, comparison, decision)?;
        let mut input = json!({
            "metric":self.metric.map(Metric::key),"counts":counts,
            "contrast":delta.map(Delta::value),"reason":decision.code(),
            "use":usage==EvidenceUse::Action,"personal":peers.personal,
        });
        let fields = input.as_object_mut().ok_or(BAD)?;
        let mut detail = baseline.describe(condition, &records, fields);
        if self.opponent.is_none() && self.published.is_some() && defined {
            let quality = crate::compute::conditional_quality_status(records.len());
            fields.insert("quality".into(), json!(quality));
            if quality == "reference" {
                detail.push("該当する試合が8戦未満のため、この条件での比較は参考値です。".into());
            }
        }
        if let (Some(c), Some(metric)) = (comparison, self.metric) {
            c.explain(fields, &mut detail, metric, self.opponent.is_some());
            peers.explain(fields, &mut detail, metric);
        }
        baseline.append(self.id, target, &records, fields, &mut detail)?;
        let citation = if self.published.is_none() {
            Some(shop::citation(
                target,
                snapshot.contexts,
                self.id,
                self.label,
                &records,
                delta.map(Delta::value),
            )?)
        } else {
            None
        };
        let mut statement = decision.statement(self, &peers, comparison);
        if let Some(exception) = decision.small_exception(self, comparison) {
            if decision == Decision::Action {
                statement.push_str(&exception);
            } else {
                detail.push(exception);
            }
        }
        let (figure, related) = if decision == Decision::Action {
            let counts = counts.ok_or(BAD)?;
            let figure = selection::append(self, &mut statement, &records, counts)?;
            let related = Related::measure(
                self.metric.ok_or(BAD)?,
                condition,
                self.opponent.is_some(),
                &records,
                counts,
            );
            if let Some(context) = &related {
                fields.insert("related".into(), context.input());
            }
            (figure, related)
        } else {
            (None, None)
        };
        detail.push(decision.explanation(self.metric).into());
        Ok(Fact {
            input,
            statement,
            detail: detail.join("\n"),
            usage,
            metric: self.metric,
            citation,
            related,
            figure,
        })
    }
}

pub(super) fn build(target: &Target, snapshot: Snapshot<'_>) -> Result<Facts> {
    let baseline = Baseline::new(target, snapshot)?;
    let mut facts = BTreeMap::new();
    let mut add = |candidate: Candidate<'_>| -> Result<()> {
        let fact = candidate.evaluate(target, snapshot, &baseline)?;
        if facts.insert(candidate.id.to_owned(), fact).is_some() {
            return Err(BAD);
        }
        Ok(())
    };
    let player = rows(snapshot.review, "playbookByPlayer")?
        .iter()
        .find(|row| {
            row.pointer("/player/memberId").and_then(Value::as_str) == Some(&target.subject)
        })
        .ok_or(BAD)?;
    for item in rows(player, "comparisons")?
        .iter()
        .chain(rows(player, "uncompared")?)
    {
        let (id, label) = condition(item)?;
        let order = item
            .get("playOrder")
            .and_then(Value::as_u64)
            .map(u8::try_from)
            .transpose()
            .map_err(|_err| BAD)?;
        let chosen = item
            .get("metrics")
            .and_then(Value::as_array)
            .and_then(|metrics| {
                metrics
                    .iter()
                    .find(|row| row.get("decision").is_some_and(|d| d == "selected"))
            });
        add(Candidate {
            id,
            label,
            metric: chosen.map(Metric::parse).transpose()?,
            opponent: None,
            order,
            published: Some(item),
        })?;
    }
    for (alias, other, display) in target.opponents() {
        let pair = rows(snapshot.review, "opponentComparisons")?
            .iter()
            .find(|row| {
                row.get("subjectMemberId").and_then(Value::as_str) == Some(&target.subject)
                    && row.get("opponentMemberId").and_then(Value::as_str) == Some(other)
            })
            .ok_or(BAD)?;
        for row in rows(pair, "metrics")? {
            let metric = Metric::parse(row)?;
            add(Candidate {
                id: &format!("{alias}-{}", metric.key()),
                label: display,
                metric: Some(metric),
                opponent: Some(other),
                order: None,
                published: Some(row),
            })?;
        }
    }
    for (id, label) in [
        ("P-S", "全試合でのカード売り場停車回数"),
        ("N-S", "目的地に着かなかった試合でのカード売り場停車回数"),
    ] {
        add(Candidate {
            id,
            label,
            metric: Some(Metric::Shop),
            opponent: None,
            order: None,
            published: None,
        })?;
    }
    Ok(Facts {
        comparisons: facts,
        shop: baseline.shop,
    })
}

/// Re-evaluate a previously selected comparison without re-fitting its condition.
#[cfg(test)]
pub(super) fn contrast(
    contexts: &[MatchContext],
    subject: &str,
    opponent: Option<&str>,
    condition: Condition,
    metric: Metric,
    previous_rank: Option<u8>,
) -> Result<Option<f64>> {
    let records = condition.records(contexts, subject, opponent, previous_rank)?;
    Ok(Comparison::measure(contexts, subject, &records, metric)?
        .all
        .delta()
        .map(Delta::value))
}
