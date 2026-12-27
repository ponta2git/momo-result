//! Narrow read model for *validated* match contexts. The calculation and its
//! publication validator own the wire format. Display-only fields (including
//! feature and drilldown lists) are skipped during parsing, never retained.

use serde::Deserialize;
use serde_json::Value;

use super::PrepareError;
use crate::contract::MATCH_CONTEXT_SCHEMA_VERSION;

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
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Player {
    pub(super) member_id: String,
    pub(super) rank: u8,
    pub(super) play_order: u8,
    pub(super) revenue_rank: f64,
    pub(super) destination_count: u32,
    pub(super) minus_station_count: u32,
    pub(super) card_shop_count: u32,
}

impl MatchContext {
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
            && self.scope == *scope
            && self.match_index() == index
            && !self.match_id.trim().is_empty()
            && !self.source_match_revision.trim().is_empty()
            && !self.played_at().trim().is_empty()
    }
}
