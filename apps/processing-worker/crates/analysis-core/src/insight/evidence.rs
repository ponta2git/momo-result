//! The only export path is a whitelist projection. Never walk a display/API
//! payload to sanitize it: a newly added note flag or name field must be inert.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::{EvidenceUse, Metric, PrepareError, Snapshot, Source, Target};
use crate::{
    compute::RECENT_RANK_WINDOW,
    contract::{
        AGGREGATE_SCHEMA_VERSION, MATCH_CONTEXT_SCHEMA_VERSION, REVIEW_SCHEMA_VERSION, ScopeRef,
    },
};

mod condition;
mod opponent;

type Result<T> = std::result::Result<T, PrepareError>;
const BAD: PrepareError = PrepareError::Evidence;

pub(super) struct Material {
    pub(super) input: Value,
    pub(super) sources: BTreeMap<String, Source>,
    pub(super) primary: Option<String>,
    pub(super) opponents: Vec<String>,
}

fn rows<'a>(value: &'a Value, key: &str) -> Result<&'a [Value]> {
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

fn add(sources: &mut BTreeMap<String, Source>, key: &str, source: Source) -> Result<()> {
    if sources.insert(key.to_owned(), source).is_some() {
        return Err(BAD);
    }
    Ok(())
}

impl Metric {
    fn parse(value: &Value) -> Result<Self> {
        match name(value, "metricId")? {
            "revenueRank" | "playbook.driver.revenueRankScore" => Ok(Self::Revenue),
            "destination" | "playbook.driver.destinationCount" => Ok(Self::Destination),
            "minusStation" | "playbook.driver.minusStationAvoidance" => Ok(Self::Minus),
            "cardShop" | "playbook.driver.cardShopCount" => Ok(Self::Shop),
            _ => Err(BAD),
        }
    }

    const fn key(self) -> &'static str {
        match self {
            Self::Revenue => "R",
            Self::Destination => "D",
            Self::Minus => "M",
            Self::Shop => "S",
        }
    }

    const fn label(self) -> &'static str {
        match self {
            Self::Revenue => "物件収益順位",
            Self::Destination => "目的地到着回数",
            Self::Minus => "マイナス駅回数",
            Self::Shop => "カード売り場回数",
        }
    }

    const fn field(self) -> &'static str {
        match self {
            Self::Revenue => "revenueRank",
            Self::Destination => "destinationCount",
            Self::Minus => "minusStationCount",
            Self::Shop => "cardShopCount",
        }
    }

    const fn unit(self) -> &'static str {
        if matches!(self, Self::Revenue) {
            "位"
        } else {
            "回"
        }
    }
}

/// Join an example back to the actual player and match before either projection.
/// The outbound tuple never contains a local identifier or the time of play.
struct Examples<'a> {
    target: &'a Target,
    matches: &'a [Value],
    metric: Metric,
    opponent: Option<&'a str>,
    local: Vec<Value>,
}

impl Examples<'_> {
    fn pair(&mut self, pair: Option<&Value>, kind: &str) -> Result<Value> {
        let Some(pair) = pair.filter(|p| !p.is_null()) else {
            return Ok(Value::Null);
        };
        let (yes, no) = if self.opponent.is_some() {
            ("ahead", "behind")
        } else {
            ("positive", "negative")
        };
        let a = self.observation(pair.get(yes).ok_or(BAD)?, kind)?;
        let b = self.observation(pair.get(no).ok_or(BAD)?, kind)?;
        Ok(json!([a, b]))
    }

    fn observation(&mut self, example: &Value, kind: &str) -> Result<Value> {
        let index = count(example, "matchIndex")?;
        let offset = usize::try_from(index)
            .ok()
            .and_then(|n| n.checked_sub(1))
            .ok_or(BAD)?;
        let context = self.matches.get(offset).ok_or(BAD)?;
        let game = context.get("match").ok_or(BAD)?;
        let players = rows(game, "players")?;
        let player = member(players, &self.target.subject)?;
        let rank = count(example, "rank")?;
        let value = number(example, "value")?.ok_or(BAD)?;
        let played_at = name(game, "playedAt")?;
        let match_id = name(context, "matchId")?;
        let event = count(game, "eventIndex")?;
        if count(game, "matchIndex")? != index
            || count(player, "rank")? != rank
            || number(player, self.metric.field())? != Some(value)
        {
            return Err(BAD);
        }
        let (other_rank, other_value) = if let Some(other_id) = self.opponent {
            let other = member(players, other_id)?;
            let other_rank = count(example, "opponentRank")?;
            let other_value = number(example, "opponentValue")?.ok_or(BAD)?;
            if event != count(example, "eventIndex")?
                || count(other, "rank")? != other_rank
                || number(other, self.metric.field())? != Some(other_value)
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
        self.local.push(json!({
            "kind":kind, "matchId":match_id,"matchIndex":index,"playedAt":played_at,
            "rank":rank,"value":value,"opponentRank":other_rank,"opponentValue":other_value
        }));
        Ok(json!([index, event, rank, value, other_rank, other_value]))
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
            || snapshot.contexts.iter().any(|context| {
                context.get("matchId").and_then(Value::as_str) == Some(label)
                    || context.pointer("/match/playedAt").and_then(Value::as_str) == Some(label)
            })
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
        || target.names.len() != 4
        || !target.names.contains_key(&target.subject)
        || target.names.values().collect::<BTreeSet<_>>().len() != 4
        || target.names.values().any(|n| n.trim().is_empty())
        || snapshot.aggregate.get("schemaVersion") != Some(&json!(AGGREGATE_SCHEMA_VERSION))
        || snapshot.review.get("schemaVersion") != Some(&json!(REVIEW_SCHEMA_VERSION))
        || snapshot.aggregate.get("scope") != Some(&scope)
        || snapshot.review.get("scope") != Some(&scope)
        || snapshot.contexts.iter().enumerate().any(|(index, c)| {
            c.get("schemaVersion") != Some(&json!(MATCH_CONTEXT_SCHEMA_VERSION))
                || c.get("scope") != Some(&scope)
                || c.pointer("/match/matchIndex") != Some(&json!(index + 1))
        })
    {
        return Err(PrepareError::Scope);
    }
    Ok(())
}

fn achievements(target: &Target, snapshot: Snapshot<'_>) -> Result<Value> {
    let (ScopeRef::Overall, Some(data)) = (&target.scope, snapshot.achievements) else {
        return Ok(Value::Null);
    };
    if data.get("gameTitleId") != Some(&json!(snapshot.game_title_id)) {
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
fn check_history(subject: &str, contexts: &[Value], cells: &[Value], ranks: &[u64]) -> Result<()> {
    let mut turns = [(0u32, 0u32, 0u32); 4];
    let mut totals = [0u64; 4];
    for context in contexts {
        let p = member(rows(context.get("match").ok_or(BAD)?, "players")?, subject)?;
        let place = u32::try_from(count(p, "rank")?).map_err(|_err| BAD)?;
        let index =
            |key| usize::try_from(count(p, key)?.checked_sub(1).ok_or(BAD)?).map_err(|_err| BAD);
        *totals.get_mut(index("rank")?).ok_or(BAD)? += 1;
        let (n, sum, podium) = turns.get_mut(index("playOrder")?).ok_or(BAD)?;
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
            let game = context.get("match").ok_or(BAD)?;
            let p = member(rows(game, "players")?, &target.subject)?;
            Ok(json!([
                count(game, "eventIndex")?,
                count(p, "playOrder")?,
                count(p, "rank")?,
                number(p, "revenueRank")?,
                count(p, "destinationCount")?,
                count(p, "minusStationCount")?,
                count(p, "cardShopCount")?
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

pub(super) fn build(target: &Target, snapshot: Snapshot<'_>) -> Result<Material> {
    check_scope(target, snapshot)?;
    let mut sources = BTreeMap::new();
    let (standard, primary) = condition::build(target, snapshot, &mut sources)?;
    let (comparison, opponents) = opponent::build(target, snapshot, &mut sources)?;
    let period = match target.scope {
        ScopeRef::Overall | ScopeRef::Map { .. } => "通算",
        ScopeRef::Season { .. } | ScopeRef::SeasonMap { .. } => "指定シーズン",
    };
    let input = json!({
        "scope":{"game":"桃鉄2・1年勝負","period":period,
            "map":target.map.map_or_else(||json!("東西合計"),|m|json!(m)),
            "subject":target.names.get(&target.subject),"matches":snapshot.contexts.len()},
        "read":"R=物件収益順位、D=目的地到着回数、M=マイナス駅回数、S=カード売り場回数。RとMは小さい方がよい向き。rankCountsは順位別件数、byOrderは番手別[戦数,平均順位,入賞率]、recentは古い順に[開催番号,番手,最終順位,R,D,M,S]。supportとcounterは支持と反例の各組を好成績側、他方の順で示し、各戦は[試合番号,開催番号,本人順位,本人値,相手順位,相手値]。nullは未計算または該当なし。useは提案で引用可能かどうか。",
        "history":history(target,snapshot)?,"standard":standard,"opponents":comparison,
    });
    if restricted(&input) || private_label(target, snapshot) {
        return Err(PrepareError::Restricted);
    }
    Ok(Material {
        input,
        sources,
        primary,
        opponents,
    })
}
