//! Narrow read model for *validated* match contexts. The calculation and its
//! publication validator own the wire format. Display-only fields (including
//! feature and drilldown lists) are skipped during parsing, never retained.

use serde::Deserialize;
use serde_json::Value;

use super::{Map, PrepareError};
#[cfg(test)]
use crate::model::PlayerMatchInput;
use crate::{competition_rank::Standing, contract::MATCH_CONTEXT_SCHEMA_VERSION};

/// Local facts needed by the evidence index. This type deliberately cannot be serialized.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchContext {
    schema_version: u32,
    scope: Value,
    match_id: String,
    source_match_revision: String,
    #[serde(rename = "match")]
    game: Game,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Game {
    event_index: u32,
    match_index: usize,
    played_at: String,
    players: [Player; 4],
    #[serde(default)]
    season_index: u32,
    #[serde(default)]
    match_no_in_event: u32,
    map: Option<Map>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Player {
    pub(super) member_id: String,
    pub(super) rank: u8,
    pub(super) play_order: u8,
    pub(super) revenue_rank: f64,
    pub(super) total_assets_man_yen: i32,
    pub(super) revenue_man_yen: i32,
    #[serde(default)]
    pub(super) ginji_count: u32,
    #[serde(default)]
    pub(super) card_station_count: u32,
    #[serde(default)]
    pub(super) plus_station_count: u32,
    pub(super) destination_count: u32,
    pub(super) minus_station_count: u32,
    pub(super) card_shop_count: u32,
}

/// Facts absent from the original publication. The adapter joins on the
/// artifact, title, scope and exact match revision before decoding these.
#[derive(Deserialize)]
pub struct Supplement {
    season_index: u32,
    match_no_in_event: u32,
    players: [Incidents; 4],
}

#[derive(Deserialize)]
struct Incidents {
    member: String,
    ginji: u32,
    card: u32,
    plus: u32,
}

impl MatchContext {
    /// # Errors
    /// Reject incomplete or mismatched confirmed rows.
    pub fn attach(&mut self, extra: &Supplement, map: Map) -> Result<(), PrepareError> {
        if extra.season_index == 0 || extra.match_no_in_event == 0 {
            return Err(PrepareError::Evidence);
        }
        for player in &mut self.game.players {
            let counts = extra
                .players
                .iter()
                .find(|p| p.member == player.member_id)
                .ok_or(PrepareError::Evidence)?;
            player.ginji_count = counts.ginji;
            player.card_station_count = counts.card;
            player.plus_station_count = counts.plus;
        }
        self.game.map = Some(map);
        self.game.season_index = extra.season_index;
        self.game.match_no_in_event = extra.match_no_in_event;
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn enrich(
        &mut self,
        rows: &[&PlayerMatchInput],
        season_index: u32,
        map: Map,
    ) -> Result<(), PrepareError> {
        let bad = PrepareError::Evidence;
        let first = rows.first().ok_or(bad)?;
        let count = |n| u32::try_from(n).map_err(|_err| bad);
        let players = rows
            .iter()
            .map(|r| {
                if r.match_id != self.match_id
                    || r.match_revision.to_string() != self.source_match_revision
                {
                    return Err(bad);
                }
                Ok(Incidents {
                    member: r.member_id.clone(),
                    ginji: count(r.incidents.suri_no_ginji)?,
                    card: count(r.incidents.card_station)?,
                    plus: count(r.incidents.plus_station)?,
                })
            })
            .collect::<Result<Vec<_>, _>>()?
            .try_into()
            .map_err(|_rows| bad)?;
        self.attach(
            &Supplement {
                season_index,
                match_no_in_event: count(first.match_no_in_event)?,
                players,
            },
            map,
        )
    }

    /// Replace local season keys with ordinals in first-match order within
    /// this scope. Never expose a master ID or imply a game month.
    pub fn number_seasons(games: &mut [Self]) {
        let mut seen = std::collections::BTreeMap::new();
        for game in games {
            let ordinal = u32::try_from(seen.len() + 1).unwrap_or_default();
            game.game.season_index = *seen.entry(game.game.season_index).or_insert(ordinal);
        }
    }

    pub(super) const fn season_index(&self) -> u32 {
        self.game.season_index
    }
    pub(super) const fn match_no_in_event(&self) -> u32 {
        self.game.match_no_in_event
    }
    pub(super) fn map(&self) -> Map {
        // Only reachable after belongs_to has checked the complete supplement.
        self.game.map.unwrap_or(Map::East)
    }

    #[must_use]
    pub fn match_id(&self) -> &str {
        &self.match_id
    }

    #[must_use]
    pub fn source_revision(&self) -> &str {
        &self.source_match_revision
    }

    #[must_use]
    pub const fn match_index(&self) -> usize {
        self.game.match_index
    }

    pub(super) fn played_at(&self) -> &str {
        &self.game.played_at
    }

    pub(super) const fn event_index(&self) -> u32 {
        self.game.event_index
    }

    pub(super) fn player(&self, id: &str) -> Result<&Player, PrepareError> {
        self.game
            .players
            .iter()
            .find(|p| p.member_id == id)
            .ok_or(PrepareError::Evidence)
    }

    pub(super) fn belongs_to(&self, scope: &Value, index: usize) -> bool {
        self.schema_version == MATCH_CONTEXT_SCHEMA_VERSION
            && self.game.map.is_some()
            && self.season_index() > 0
            && self.match_no_in_event() > 0
            && self.scope == *scope
            && self.match_index() == index
            && !self.match_id.trim().is_empty()
            && self
                .source_match_revision
                .parse::<i64>()
                .is_ok_and(|n| n >= 0 && n.to_string() == self.source_match_revision)
            && self.event_index() > 0
            && !self.played_at().trim().is_empty()
    }

    pub(super) fn check_players(&self, target: &super::Target) -> Result<(), PrepareError> {
        let players = &self.game.players;
        for i in 1..=4 {
            if !players.iter().any(|p| p.rank == i) || !players.iter().any(|p| p.play_order == i) {
                return Err(PrepareError::Evidence);
            }
        }
        for key in target.names.keys() {
            let player = self.player(key)?;
            let rank = Standing::of(
                player.revenue_man_yen,
                players.iter().map(|p| p.revenue_man_yen),
            );
            if player.revenue_rank.to_bits() != rank.average().to_bits() {
                return Err(PrepareError::Evidence);
            }
        }
        Ok(())
    }
}
