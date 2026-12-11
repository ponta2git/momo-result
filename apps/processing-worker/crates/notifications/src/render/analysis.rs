pub(super) mod message;

pub(super) use message::{RENDERER_VERSION, part_heading};
use serde::Deserialize;
use serde_json::Value;

use super::{
    Links, RenderError, RenderMode,
    chunks::Chunks,
    valid_date,
    wire::{Uint, decimal, id, nullable},
};
use crate::payload_limits::analysis::{
    MAXIMUM_DISPLAY_NAME_CODE_POINTS, MAXIMUM_LISTED_MATCHES, MAXIMUM_LISTED_SEASONS,
    MAXIMUM_NAME_CODE_POINTS,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot<'a> {
    game_title_id: &'a str,
    game_title_name: &'a str,
    disposition: Disposition,
    #[serde(borrow, deserialize_with = "nullable")]
    previous_analysis: Option<Identity<'a>>,
    #[serde(borrow)]
    current_analysis: Identity<'a>,
    #[serde(borrow)]
    matches: Vec<ListedMatch<'a>>,
    #[serde(borrow)]
    overall: [Rank<'a>; 4],
    #[serde(borrow)]
    seasons: Vec<SeasonAggregate<'a>>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Disposition {
    Published,
    Reused,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Identity<'a> {
    artifact_id: &'a str,
    input_revision: &'a str,
    algorithm_version: &'a str,
    artifact_schema_version: Uint,
    #[serde(borrow, deserialize_with = "nullable")]
    validation_contract_id: Option<&'a str>,
}

impl Identity<'_> {
    fn valid(&self) -> bool {
        id(self.artifact_id) && decimal(self.input_revision) && self.artifact_schema_version.0 > 0
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeasonAggregate<'a> {
    season_id: &'a str,
    season_name: &'a str,
    #[serde(borrow)]
    ranks: [Rank<'a>; 4],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListedMatch<'a> {
    match_id: &'a str,
    source_revision: &'a str,
    held_event_id: &'a str,
    held_date_iso: &'a str,
    match_no_in_event: Uint,
    played_at: &'a str,
    map_name: &'a str,
    season_id: &'a str,
    season_name: &'a str,
    owner_name: &'a str,
    #[serde(borrow)]
    players: [Player<'a>; 4],
    ginji_total: Uint,
    #[serde(borrow, deserialize_with = "nullable")]
    note: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Player<'a> {
    member_id: &'a str,
    display_name: &'a str,
    rank: Uint,
    ginji_count: Uint,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rank<'a> {
    member_id: &'a str,
    display_name: &'a str,
    #[serde(deserialize_with = "nullable")]
    before: Option<Sample>,
    after: Sample,
    #[serde(deserialize_with = "nullable")]
    delta: Option<f64>,
    comparison: Comparison,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Comparison {
    Comparable,
    Initial,
    Empty,
    Incomparable,
    Reused,
}

#[derive(Copy, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Sample {
    match_count: Uint,
    #[serde(deserialize_with = "nullable")]
    average_rank: Option<f64>,
}

impl Sample {
    fn valid(self) -> bool {
        self.average_rank.map_or(self.match_count.0 == 0, |value| {
            self.match_count.0 > 0 && (1.0..=4.0).contains(&value)
        })
    }
}

impl Rank<'_> {
    fn validate_samples(&self) -> Result<(), RenderError> {
        if !id(self.member_id)
            || !self.after.valid()
            || self.before.is_some_and(|s| !s.valid())
            || self.delta.is_some_and(|n| !(-3.0..=3.0).contains(&n))
        {
            return Err(RenderError::InvalidPayload);
        }
        Ok(())
    }
}

impl ListedMatch<'_> {
    fn validate_context(&self, mode: RenderMode) -> Result<(), RenderError> {
        if !id(self.match_id)
            || !decimal(self.source_revision)
            || !id(self.held_event_id)
            || !id(self.season_id)
            || !valid_date(self.held_date_iso)
            || self.match_no_in_event.0 == 0
            || self.ginji_total.0 != self.players.iter().map(|p| p.ginji_count.0).sum::<u64>()
        {
            return Err(RenderError::InvalidPayload);
        }
        check_text(self.map_name, MAXIMUM_NAME_CODE_POINTS, mode)?;
        check_text(self.season_name, MAXIMUM_NAME_CODE_POINTS, mode)?;
        check_text(self.owner_name, MAXIMUM_DISPLAY_NAME_CODE_POINTS, mode)?;
        Ok(())
    }
}

fn check_text(value: &str, cap: u16, mode: RenderMode) -> Result<(), RenderError> {
    if mode == RenderMode::New && value.chars().nth(usize::from(cap)).is_some() {
        Err(RenderError::TooLarge)
    } else {
        Ok(())
    }
}

pub(super) fn render<'a>(
    data: &'a Value,
    occurred: &str,
    links: &Links,
    mode: RenderMode,
) -> Result<Chunks<'a>, RenderError> {
    if mode == RenderMode::New {
        for (key, cap) in [
            ("matches", MAXIMUM_LISTED_MATCHES),
            ("seasons", MAXIMUM_LISTED_SEASONS),
        ] {
            if data
                .get(key)
                .and_then(Value::as_array)
                .is_some_and(|a| a.len() > cap)
            {
                return Err(RenderError::TooLarge);
            }
        }
    }
    let data = Snapshot::deserialize(data).map_err(|_error| RenderError::InvalidPayload)?;
    if !id(data.game_title_id)
        || !data.current_analysis.valid()
        || data.previous_analysis.as_ref().is_some_and(|x| !x.valid())
        || (data.disposition == Disposition::Reused
            && data.previous_analysis.as_ref() != Some(&data.current_analysis))
    {
        return Err(RenderError::InvalidPayload);
    }
    check_text(data.game_title_name, MAXIMUM_NAME_CODE_POINTS, mode)?;
    message::render(data, occurred, links, mode)
}
