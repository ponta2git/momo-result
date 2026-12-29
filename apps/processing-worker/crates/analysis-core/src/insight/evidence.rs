//! The only export path is a whitelist projection. Never walk a display/API
//! payload to sanitize it: a newly added note flag or name field must be inert.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::{
    EvidenceUse, MatchContext, Metric, PrepareError, Snapshot, Source, Target, context::Player,
    facts::Condition,
};
use crate::{
    achievements::AchievementPayload,
    compute::RECENT_RANK_WINDOW,
    contract::{AGGREGATE_SCHEMA_VERSION, REVIEW_SCHEMA_VERSION, ScopeRef},
};

pub(super) mod condition;
mod opponent;

type Result<T> = std::result::Result<T, PrepareError>;
const BAD: PrepareError = PrepareError::Evidence;

pub(super) struct Material {
    pub(super) input: Value,
    pub(super) sources: BTreeMap<String, Source>,
    pub(super) choices: Vec<String>,
}

pub(super) fn rows<'a>(value: &'a Value, key: &str) -> Result<&'a [Value]> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .ok_or(BAD)
}

fn name<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty())
        .ok_or(BAD)
}

fn count(value: &Value, key: &str) -> Result<u64> {
    value.get(key).and_then(Value::as_u64).ok_or(BAD)
}

fn number(value: &Value, key: &str) -> Result<Option<f64>> {
    match value.get(key) {
        Some(Value::Null) => Ok(None),
        Some(v) => v.as_f64().map(Some).ok_or(BAD),
        None => Err(BAD),
    }
}

fn member<'a>(values: &'a [Value], subject: &str) -> Result<&'a Value> {
    values
        .iter()
        .find(|v| v.get("memberId").is_some_and(|id| id == subject))
        .ok_or(BAD)
}

struct Base {
    citation: Value,
    metric: Option<Metric>,
}

fn add(sources: &mut BTreeMap<String, Base>, key: &str, source: Base) -> Result<()> {
    if sources.insert(key.to_owned(), source).is_some() {
        return Err(BAD);
    }
    Ok(())
}

impl Metric {
    pub(super) fn parse(value: &Value) -> Result<Self> {
        match name(value, "metricId")? {
            "revenueRank" | "playbook.driver.revenueRankScore" => Ok(Self::Revenue),
            "destination" | "playbook.driver.destinationCount" => Ok(Self::Destination),
            "minusStation" | "playbook.driver.minusStationAvoidance" => Ok(Self::Minus),
            "cardShop" | "playbook.driver.cardShopCount" => Ok(Self::Shop),
            _ => Err(BAD),
        }
    }

    pub(super) const fn key(self) -> &'static str {
        match self {
            Self::Revenue => "R",
            Self::Destination => "D",
            Self::Minus => "M",
            Self::Shop => "S",
        }
    }

    pub(super) const fn label(self) -> &'static str {
        match self {
            Self::Revenue => "物件収益順位",
            Self::Destination => "目的地到着回数",
            Self::Minus => "マイナス駅停車回数",
            Self::Shop => "カード売り場停車回数",
        }
    }

    pub(super) fn value(self, player: &Player) -> f64 {
        match self {
            Self::Revenue => player.revenue_rank,
            Self::Destination => f64::from(player.destination_count),
            Self::Minus => f64::from(player.minus_station_count),
            Self::Shop => f64::from(player.card_shop_count),
        }
    }

    pub(super) const fn unit(self) -> &'static str {
        if matches!(self, Self::Revenue) {
            "位"
        } else {
            "回"
        }
    }
}

/// Join an example back to the actual player and match before either projection.
/// The outbound tuple never contains a local identifier or the time of play.
pub(super) struct Examples<'a> {
    pub(super) target: &'a Target,
    pub(super) matches: &'a [MatchContext],
    pub(super) metric: Metric,
    pub(super) opponent: Option<&'a str>,
    pub(super) condition: Condition,
    pub(super) local: Vec<Value>,
}

impl Examples<'_> {
    pub(super) fn pair(&mut self, pair: Option<&Value>, kind: &str, reversed: bool) -> Result<()> {
        let Some(pair) = pair.filter(|p| !p.is_null()) else {
            return if kind == "counter" { Ok(()) } else { Err(BAD) };
        };
        let (yes, no) = if self.opponent.is_some() {
            ("ahead", "behind")
        } else {
            ("positive", "negative")
        };
        let a = self.observation(pair.get(yes).ok_or(BAD)?, kind, true)?;
        let b = self.observation(pair.get(no).ok_or(BAD)?, kind, false)?;
        let positive = (kind == "support") != reversed;
        if (positive && a <= b) || (!positive && a >= b) {
            return Err(BAD);
        }
        Ok(())
    }

    fn observation(&mut self, example: &Value, kind: &str, upper: bool) -> Result<f64> {
        let index = count(example, "matchIndex")?;
        let offset = usize::try_from(index)
            .ok()
            .and_then(|n| n.checked_sub(1))
            .ok_or(BAD)?;
        let context = self.matches.get(offset).ok_or(BAD)?;
        let player = context.player(&self.target.subject)?;
        let rank = count(example, "rank")?;
        let value = number(example, "value")?.ok_or(BAD)?;
        let played_at = context.played_at();
        let match_id = context.match_id();
        let event = u64::from(context.event_index());
        // Match order is checked for every context before building examples.
        if u64::from(player.rank) != rank || self.metric.value(player).to_bits() != value.to_bits()
        {
            return Err(BAD);
        }
        let (other_rank, other_value) = if let Some(other_id) = self.opponent {
            let other = context.player(other_id)?;
            let other_rank = count(example, "opponentRank")?;
            let other_value = number(example, "opponentValue")?.ok_or(BAD)?;
            if event != count(example, "eventIndex")?
                || u64::from(other.rank) != other_rank
                || self.metric.value(other).to_bits() != other_value.to_bits()
            {
                return Err(BAD);
            }
            (Some(other_rank), Some(other_value))
        } else {
            if name(example, "matchId")? != match_id || name(example, "playedAt")? != played_at {
                return Err(BAD);
            }
            (None, None)
        };
        let previous = offset
            .checked_sub(1)
            .and_then(|i| self.matches.get(i))
            .map(|c| c.player(&self.target.subject).map(|p| p.rank))
            .transpose()?;
        let in_upper = match other_rank {
            Some(other) => rank < other,
            None if matches!(self.condition, Condition::Revenue) => rank == 1,
            None => rank <= 2,
        };
        if in_upper != upper || !self.condition.includes(player, previous) {
            return Err(BAD);
        }
        self.local.push(json!({
            "kind":kind, "matchId":match_id,"matchIndex":index,"playedAt":played_at,
            "rank":rank,"value":value,"opponentRank":other_rank,"opponentValue":other_value
        }));
        let gap = value - other_value.unwrap_or(0.0);
        Ok(match self.metric {
            Metric::Minus | Metric::Revenue => -gap,
            Metric::Shop | Metric::Destination => gap,
        })
    }
}

// A display name is the one free label supplied by the caller. Never allow
// an identifier or source timestamp to stand in for a missing label.
fn private_label(target: &Target, snapshot: Snapshot<'_>) -> bool {
    let scope = target.scope.json_value();
    target.names.values().any(|name| {
        let label = name.trim();
        target.names.contains_key(label)
            || label == target.artifact
            || label == snapshot.game_title_id
            || ["seasonMasterId", "mapMasterId"]
                .iter()
                .any(|key| scope.get(*key).and_then(Value::as_str) == Some(label))
            || snapshot
                .contexts
                .iter()
                .any(|context| context.match_id() == label || context.played_at() == label)
    })
}

fn check_scope(target: &Target, snapshot: Snapshot<'_>) -> Result<()> {
    let mut scope = target.scope.json_value();
    scope
        .as_object_mut()
        .ok_or(BAD)?
        .insert("matchCount".into(), json!(snapshot.contexts.len()));
    let is_map = matches!(
        target.scope,
        ScopeRef::Map { .. } | ScopeRef::SeasonMap { .. }
    );
    if target.artifact.trim().is_empty()
        || snapshot.game_title_id.trim().is_empty()
        || snapshot
            .aggregate
            .pointer("/source/gameTitleId")
            .and_then(Value::as_str)
            != Some(snapshot.game_title_id)
        || snapshot.input_revision < 0
        || snapshot.contexts.is_empty()
        || target.map.is_some() != is_map
        || snapshot.aggregate.get("schemaVersion") != Some(&json!(AGGREGATE_SCHEMA_VERSION))
        || snapshot.review.get("schemaVersion") != Some(&json!(REVIEW_SCHEMA_VERSION))
        || snapshot.aggregate.get("scope") != Some(&scope)
        || snapshot.review.get("scope") != Some(&scope)
        || snapshot.review.pointer("/baseline/matchCount") != Some(&json!(snapshot.contexts.len()))
        || snapshot.review.pointer("/baseline/playerCount") != Some(&json!(4))
    {
        return Err(PrepareError::Scope);
    }
    let mut ids = BTreeSet::new();
    for (index, context) in snapshot.contexts.iter().enumerate() {
        if !context.belongs_to(&scope, index + 1)
            || target.map.is_some_and(|map| map != context.map())
            || !ids.insert(context.match_id())
        {
            return Err(PrepareError::Scope);
        }
        context.check_players(target)?;
    }
    Ok(())
}

fn achievements(target: &Target, snapshot: Snapshot<'_>) -> Result<Value> {
    let (ScopeRef::Overall, Some(data)) = (&target.scope, snapshot.achievements) else {
        return Ok(Value::Null);
    };
    if data.get("gameTitleId") != Some(&json!(snapshot.game_title_id))
        || data.get("schemaVersion") != Some(&json!(AchievementPayload::SCHEMA_VERSION))
        || data.get("scope") != Some(&target.scope.json_value())
    {
        return Err(PrepareError::Scope);
    }
    let Some(summary) = rows(data, "summaries")?
        .iter()
        .find(|s| s.get("mapMasterId") == Some(&Value::Null))
    else {
        return Ok(Value::Null);
    };
    let total = count(summary, "totalPoints")?;
    if total == 0 {
        return Ok(Value::Null);
    }
    let player = member(rows(summary, "players")?, &target.subject)?;
    Ok(json!({"earned":count(player,"earnedPoints")?,"total":total}))
}

// The turn used for advice must describe the very games shown in the aggregate.
// Reconcile the small distribution before passing the most recent rows to the model.
fn check_history(
    subject: &str,
    contexts: &[MatchContext],
    cells: &[Value],
    ranks: &[u64],
) -> Result<()> {
    let mut turns = [(0u32, 0u32, 0u32); 4];
    let mut totals = [0u64; 4];
    for context in contexts {
        let p = context.player(subject)?;
        let place = u32::from(p.rank);
        let index = |n| usize::from(n).checked_sub(1).ok_or(BAD);
        *totals.get_mut(index(p.rank)?).ok_or(BAD)? += 1;
        let (n, sum, podium) = turns.get_mut(index(p.play_order)?).ok_or(BAD)?;
        *n += 1;
        *sum += place;
        *podium += u32::from(place <= 2);
    }
    if totals != ranks || cells.len() != 4 {
        return Err(BAD);
    }
    for (offset, (cell, (n, sum, podium))) in cells.iter().zip(turns).enumerate() {
        let agrees = |key, part: u32| -> Result<bool> {
            Ok(number(cell, key)?.map_or(n == 0, |value| {
                n != 0 && (value - f64::from(part) / f64::from(n)).abs() <= 8.0 * f64::EPSILON
            }))
        };
        if usize::try_from(count(cell, "playOrder")?).ok() != Some(offset + 1)
            || count(cell, "targetCount")? != u64::from(n)
            || !agrees("rankAverage", sum)?
            || !agrees("podiumRate", podium)?
        {
            return Err(BAD);
        }
    }
    Ok(())
}

fn history(target: &Target, snapshot: Snapshot<'_>) -> Result<Value> {
    let source = snapshot.aggregate;
    let order = member(rows(source, "playOrderComparison")?, &target.subject)?;
    let distribution = member(rows(source, "rankDistribution")?, &target.subject)?;
    let by_order = rows(order, "cells")?
        .iter()
        .map(|cell| {
            Ok(json!([
                count(cell, "targetCount")?,
                number(cell, "rankAverage")?,
                number(cell, "podiumRate")?
            ]))
        })
        .collect::<Result<Vec<_>>>()?;
    let ranks = rows(distribution, "cells")?
        .iter()
        .map(|cell| count(cell, "count"))
        .collect::<Result<Vec<_>>>()?;
    check_history(
        &target.subject,
        snapshot.contexts,
        rows(order, "cells")?,
        &ranks,
    )?;
    let start = snapshot.contexts.len().saturating_sub(RECENT_RANK_WINDOW);
    let recent = snapshot
        .contexts
        .get(start..)
        .ok_or(BAD)?
        .iter()
        .map(|context| {
            let p = context.player(&target.subject)?;
            Ok(json!([
                context.event_index(),
                p.play_order,
                p.rank,
                p.revenue_rank,
                p.destination_count,
                p.minus_station_count,
                p.card_shop_count
            ]))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(
        json!({"rankCounts":ranks,"byOrder":by_order,"recent":recent,"achievements":achievements(target,snapshot)?}),
    )
}

fn restricted(value: &Value) -> bool {
    match value {
        Value::Array(a) => a.iter().any(restricted),
        Value::Object(o) => o.values().any(restricted),
        Value::String(s) => {
            s.chars().any(char::is_control)
                || ["@", "＠", "://", "sk-", "<", ">", "\u{202e}"]
                    .iter()
                    .any(|part| s.contains(part))
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => false,
    }
}

// Use the standard order, then same-condition shop findings. Among head-to-head
// topics only, preserve the existing preference for a metric shared by more
// opponents. Never give a finding stronger support on the number of opponents.
fn choices(sources: &BTreeMap<String, Source>, preferred: &[&str]) -> Vec<String> {
    let actionable = sources.values().any(|s| s.usage == EvidenceUse::Action);
    let mut candidates = sources
        .iter()
        .filter(|(_, s)| !actionable || s.usage == EvidenceUse::Action)
        .collect::<Vec<_>>();
    let mut topics = BTreeMap::new();
    if actionable {
        for (id, source) in &candidates {
            if id.starts_with(['X', 'Y', 'Z']) {
                *topics
                    .entry(source.metric.map(Metric::key))
                    .or_insert(0_usize) += 1;
            }
        }
    }
    candidates.sort_by_key(|(id, source)| {
        let data = match source.usage {
            EvidenceUse::Action | EvidenceUse::Tied => 0,
            EvidenceUse::Context if source.metric.is_some() => 0,
            EvidenceUse::Context => 1,
            EvidenceUse::Uncompared => 2,
        };
        let (kind, order) = preferred
            .iter()
            .position(|k| *k == id.as_str())
            .map_or_else(
                || match id.as_str() {
                    "N-S" => (1, 0),
                    "P-S" => (1, 1),
                    key if key.starts_with(['X', 'Y', 'Z']) => {
                        let n = topics
                            .get(&source.metric.map(Metric::key))
                            .copied()
                            .unwrap_or(0);
                        (2, 3_usize.saturating_sub(n))
                    }
                    _ => (3, 0),
                },
                |i| (0, i),
            );
        let smaller_group = source
            .input
            .get("counts")
            .and_then(Value::as_array)
            .and_then(|pair| pair.iter().filter_map(Value::as_u64).min())
            .unwrap_or(0);
        (data, kind, order, std::cmp::Reverse(smaller_group))
    });
    candidates.into_iter().map(|(id, _)| id.clone()).collect()
}

fn join(
    mut bases: BTreeMap<String, Base>,
    facts: BTreeMap<String, super::facts::Fact>,
) -> Result<BTreeMap<String, Source>> {
    let mut sources = BTreeMap::new();
    for (id, fact) in facts {
        let mut citation = match (bases.remove(&id), fact.citation) {
            (Some(base), None) if base.metric == fact.metric => base.citation,
            (None, Some(citation)) if matches!(id.as_str(), "P-S" | "N-S") => citation,
            _ => return Err(BAD),
        };
        if name(&citation, "id")? != id || fact.statement.trim().is_empty() {
            return Err(BAD);
        }
        let comparison = format!("{}\n\n{}", name(&citation, "comparison")?, fact.detail);
        if comparison.len() > 4096 || fact.statement.len() > 4096 {
            return Err(BAD);
        }
        *citation.get_mut("comparison").ok_or(BAD)? = json!(comparison);
        sources.insert(
            id,
            Source {
                citation,
                statement: fact.statement,
                usage: fact.usage,
                metric: fact.metric,
                input: fact.input,
            },
        );
    }
    if !bases.is_empty() || sources.len() != 22 {
        return Err(BAD);
    }
    Ok(sources)
}

fn exported(source: &Source) -> Result<Value> {
    let examples = rows(&source.citation, "examples")?
        .iter()
        .map(|e| {
            Ok(json!([
                name(e, "kind")?,
                count(e, "matchIndex")?,
                count(e, "rank")?,
                number(e, "value")?,
                number(e, "opponentRank")?,
                number(e, "opponentValue")?
            ]))
        })
        .collect::<Result<Vec<_>>>()?;
    let mut facts = source.input.clone();
    // Both shop references share the same full-scope control table.
    facts.as_object_mut().ok_or(BAD)?.remove("shop");
    Ok(json!({"condition":name(&source.citation,"label")?,
        "groups":rows(&source.citation,"groups")?,
        "facts":facts,"examples":examples}))
}

pub(super) fn build(target: &Target, snapshot: Snapshot<'_>) -> Result<Material> {
    check_scope(target, snapshot)?;
    let mut bases = BTreeMap::new();
    let standard = condition::build(target, snapshot, &mut bases)?;
    opponent::build(target, snapshot, &mut bases)?;
    let sources = join(bases, super::facts::build(target, snapshot)?)?;
    let choices = choices(&sources, &standard);
    let period = match target.scope {
        ScopeRef::Overall | ScopeRef::Map { .. } => "通算",
        ScopeRef::Season { .. } | ScopeRef::SeasonMap { .. } => "指定シーズン",
    };
    let evidence = choices
        .iter()
        .map(|id| Ok((id, exported(sources.get(id).ok_or(BAD)?)?)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let all = &sources.get("P-S").ok_or(BAD)?.input;
    let shop = choices
        .iter()
        .any(|id| matches!(id.as_str(), "N-S" | "P-S"))
        .then(|| all.get("shop").ok_or(BAD))
        .transpose()?;
    let peers = target
        .opponents()
        .map(|(alias, _, name)| (alias, name))
        .collect::<BTreeMap<_, _>>();
    let book = super::knowledge::project(target.rule_set, &sources, &choices)?;
    let input = json!({
        "scope":{"game":"桃鉄2・1年勝負","period":period,
            "map":target.map.map_or_else(||json!("東西合計"),|m|json!(m)),
            "subject":target.names.get(&target.subject),"peers":peers,"matches":snapshot.contexts.len(), "outcomes":all.get("outcomes").ok_or(BAD)?},
        "shop":shop,
        "history":history(target,snapshot)?,
        "evidence":evidence,"choices":book.choices,
        "knowledge":book.material,
        "hold":!sources.values().any(|s| s.usage == EvidenceUse::Action),
    });
    if restricted(&input)
        || target.names.values().any(|label| restricted(&json!(label)))
        || private_label(target, snapshot)
    {
        return Err(PrepareError::Restricted);
    }
    Ok(Material {
        input,
        sources,
        choices,
    })
}
