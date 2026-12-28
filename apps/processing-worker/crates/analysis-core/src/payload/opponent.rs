//! A second calculation from the saved match contexts checks the entire evidence set,
//! including omissions, reference directions and median-pair selection. Keep only bounded
//! numeric rows while a scope is open. Match IDs, timestamps and names are not copied.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::{PayloadError, required_string, required_u64};
use crate::compute::opponent::{Game, Score, comparisons};

#[derive(Default)]
pub(super) struct Reconciliation {
    claimed: Option<Value>,
    games: BTreeMap<u64, Game>,
}

impl Reconciliation {
    pub(super) fn claim(&mut self, value: &Value) {
        self.claimed = Some(value.clone());
    }

    pub(super) fn record(&mut self, index: u64, game: Game) -> Result<(), PayloadError> {
        if self.games.insert(index, game).is_some() {
            return Err(PayloadError::ReferenceMismatch);
        }
        Ok(())
    }

    pub(super) fn verify(&mut self, members: &BTreeSet<String>) -> Result<(), PayloadError> {
        let Some(claimed) = self.claimed.take() else {
            return Err(PayloadError::ResourceSetMismatch);
        };
        let ids = members.iter().map(String::as_str).collect::<Vec<_>>();
        let games = std::mem::take(&mut self.games)
            .into_values()
            .collect::<Vec<_>>();
        let mut last = 0;
        for game in &games {
            if game.event > last + 1 || game.scores.len() != ids.len() {
                return Err(PayloadError::ReferenceMismatch);
            }
            last = last.max(game.event);
        }
        if !matches_wire(&claimed, &comparisons(&ids, &games)) {
            return Err(PayloadError::ReferenceMismatch);
        }
        Ok(())
    }
}

// JSON writers may encode a whole-valued float as an integer and parsers round a decimal
// quotient by one ULP. No tolerance is needed for counts, signs or half-ranks.
fn matches_wire(saved: &Value, expected: &Value) -> bool {
    match (saved, expected) {
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && b.iter()
                    .all(|(key, v)| a.get(key).is_some_and(|w| matches_wire(w, v)))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(l, r)| matches_wire(l, r))
        }
        (Value::Number(a), Value::Number(b)) if b.is_f64() => {
            a.as_f64().zip(b.as_f64()).is_some_and(|(l, r)| {
                if (r * 2.0).fract().abs() < f64::EPSILON {
                    l.to_bits() == r.to_bits() || (l == 0.0 && r == 0.0)
                } else {
                    (l - r).abs() <= 2.0 * f64::EPSILON * r.abs()
                }
            })
        }
        _ => saved == expected,
    }
}

pub(super) fn game(players: &[Value], event: usize) -> Result<Game, PayloadError> {
    let mut scores = BTreeMap::new();
    let mut turns = BTreeSet::new();
    if event == 0 || players.len() != 4 {
        return Err(PayloadError::InvalidSchema);
    }
    for p in players {
        let id = required_string(p.get("memberId"))?;
        let int = |field| i32::try_from(required_u64(p.get(field))?).map_err(PayloadError::from);
        let revenue = p
            .get("revenueManYen")
            .and_then(Value::as_i64)
            .ok_or(PayloadError::InvalidSchema)?;
        let mut doubled = 2;
        for other in players {
            let amount = other
                .get("revenueManYen")
                .and_then(Value::as_i64)
                .ok_or(PayloadError::InvalidSchema)?;
            if other.get("memberId") != p.get("memberId") {
                doubled += i32::from(amount > revenue) * 2 + i32::from(amount == revenue);
            }
        }
        let revenue_rank = f64::from(doubled) / 2.0;
        if p.get("revenueRank").and_then(Value::as_f64) != Some(revenue_rank)
            || !turns.insert(int("playOrder")?)
        {
            return Err(PayloadError::ReferenceMismatch);
        }
        scores.insert(
            id,
            Score {
                rank: int("rank")?,
                revenue_rank,
                destination: int("destinationCount")?,
                minus_station: int("minusStationCount")?,
                card_shop: int("cardShopCount")?,
            },
        );
    }
    Ok(Game {
        event,
        scores: scores.into_values().collect(),
    })
}
