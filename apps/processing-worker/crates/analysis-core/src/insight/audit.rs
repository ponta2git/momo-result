//! Offline replay of one approved input. Every draw and chronological prefix goes
//! through the worker calculator and selector. Validate every original answer choice.
//! Never run from publication, a read request, or a network job.

use std::{
    collections::{BTreeMap, BTreeSet},
    error::Error,
    io::Write,
};

use serde::Serialize;
use serde_json::{Value, json};

use super::{
    Map, MatchContext, Prepared, Rules, Snapshot, Target, VERSION, evidence::rows as list, prepare,
};
use crate::{
    canonical::sha256_prefixed,
    compute::{ComputedResourceKind, try_for_each_resource},
    contract::ScopeRef,
    expected_rank_gap::EventShuffle,
    model::{AnalysisInput, NormalizedAnalysisInput},
};

mod diagnostics;
mod follow;
mod tests;

type Result<T> = std::result::Result<T, Box<dyn Error>>;
type Panels = BTreeMap<ScopeRef, Panel>;
type Profiles = BTreeMap<(ScopeRef, String), diagnostics::Profile>;

#[derive(Default)]
struct Panel {
    aggregate: Value,
    review: Value,
    contexts: Vec<MatchContext>,
}

fn map(id: &str, east: &str) -> Map {
    if id == east { Map::East } else { Map::West }
}

fn calculate(data: &NormalizedAnalysisInput, east: &str) -> Result<Panels> {
    let mut games = BTreeMap::<_, Vec<_>>::new();
    let mut seasons = BTreeMap::new();
    for row in data.player_matches() {
        games.entry(&row.match_id).or_default().push(row);
        let index = u32::try_from(seasons.len() + 1)?;
        seasons.entry(&row.season_master_id).or_insert(index);
    }
    let mut panels = Panels::new();
    try_for_each_resource(data, |resource| -> Result<()> {
        let panel = panels.entry(resource.scope).or_default();
        match resource.kind {
            ComputedResourceKind::Aggregate => panel.aggregate = resource.payload,
            ComputedResourceKind::Review => panel.review = resource.payload,
            ComputedResourceKind::MatchContext { match_id } => {
                let rows = games.get(&match_id).ok_or("missing match")?;
                let first = rows.first().ok_or("missing player")?;
                let season = seasons
                    .get(&first.season_master_id)
                    .ok_or("missing season")?;
                let mut game: MatchContext = serde_json::from_value(resource.payload)?;
                game.enrich(rows, *season, map(&first.map_master_id, east))?;
                panel.contexts.push(game);
            }
            ComputedResourceKind::Achievements
            | ComputedResourceKind::Drilldown { .. }
            | ComputedResourceKind::OutlookReference { .. }
            | ComputedResourceKind::OutlookSummary => {}
        }
        Ok(())
    })?;
    for panel in panels.values_mut() {
        panel
            .contexts
            .sort_unstable_by_key(MatchContext::match_index);
        MatchContext::number_seasons(&mut panel.contexts);
    }
    Ok(panels)
}

struct Replay<'a> {
    data: &'a NormalizedAnalysisInput,
    east: &'a str,
    names: BTreeMap<String, String>,
    events: usize,
    by_match: BTreeMap<&'a str, usize>,
}

impl<'a> Replay<'a> {
    fn new(data: &'a NormalizedAnalysisInput, east: &'a str) -> Result<Self> {
        let mut names = BTreeSet::new();
        let mut maps = BTreeSet::new();
        let mut events = BTreeMap::new();
        let mut by_match = BTreeMap::new();
        for row in data.player_matches() {
            names.insert(row.member_id.clone());
            maps.insert(row.map_master_id.as_str());
            let next = events.len() + 1;
            let event = *events.entry(row.held_event_id.as_str()).or_insert(next);
            by_match.insert(row.match_id.as_str(), event);
        }
        if names.len() != 4 || maps.iter().filter(|id| **id != east).count() > 1 {
            return Err("one title, two known maps and four fixed players required".into());
        }
        let names = names
            .into_iter()
            .zip(["甲", "乙", "丙", "丁"].map(String::from))
            .collect();
        Ok(Self {
            data,
            east,
            names,
            events: events.len(),
            by_match,
        })
    }

    fn variant(&self, through: usize, rng: Option<&mut EventShuffle>) -> Result<AnalysisInput> {
        let mut players = BTreeMap::new();
        if let Some(random) = rng {
            for event in 1..=through {
                let order = random.shuffle().ok_or("invalid draw")?;
                for (id, slot) in self.names.keys().zip(order) {
                    players.insert(
                        (event, id),
                        self.names.keys().nth(slot).ok_or("invalid slot")?,
                    );
                }
            }
        }
        let mut rows = Vec::new();
        for row in self.data.player_matches() {
            let event = *self
                .by_match
                .get(row.match_id.as_str())
                .ok_or("missing match")?;
            if event > through {
                continue;
            }
            let mut copy = row.clone();
            if !players.is_empty() {
                // Reassign players and owners consistently even if the dates of two events overlap.
                copy.member_id.clone_from(
                    players
                        .get(&(event, &row.member_id))
                        .ok_or("missing player")?,
                );
                copy.owner_member_id.clone_from(
                    players
                        .get(&(event, &row.owner_member_id))
                        .ok_or("missing owner")?,
                );
            }
            rows.push(copy);
        }
        Ok(AnalysisInput {
            game_title_id: self.data.game_title_id().to_owned(),
            input_revision: self.data.input_revision(),
            player_matches: rows,
        })
    }

    fn target(&self, scope: &ScopeRef, subject: &str, artifact: &str) -> Target {
        Target {
            rule_set: Rules::Momotetsu2OneYear,
            artifact: artifact.to_owned(),
            scope: scope.clone(),
            map: match scope {
                ScopeRef::Map { map_master_id } | ScopeRef::SeasonMap { map_master_id, .. } => {
                    Some(map(map_master_id, self.east))
                }
                ScopeRef::Overall | ScopeRef::Season { .. } => None,
            },
            subject: subject.to_owned(),
            names: self.names.clone(),
        }
    }

    fn selection(&self, target: &Target, panel: &Panel) -> Result<Prepared> {
        Ok(prepare(
            target,
            Snapshot {
                game_title_id: self.data.game_title_id(),
                input_revision: self.data.input_revision(),
                aggregate: &panel.aggregate,
                review: &panel.review,
                contexts: &panel.contexts,
                achievements: None,
            },
        )?)
    }
}

pub(super) fn synthetic(data: &AnalysisInput, subject: &str, names: [&str; 4]) -> Result<Prepared> {
    let data = data.clone().try_into_normalized()?;
    let panels = calculate(&data, "east")?;
    let panel = panels
        .get(&ScopeRef::Overall)
        .ok_or("missing overall scope")?;
    let replay = Replay::new(&data, "east")?;
    let mut target = replay.target(&ScopeRef::Overall, subject, "synthetic");
    target.names = replay
        .names
        .keys()
        .cloned()
        .zip(names.map(str::to_owned))
        .collect();
    replay.selection(&target, panel)
}

fn write(out: &mut impl Write, row: &Value) -> Result<()> {
    serde_json::to_writer(&mut *out, row)?;
    out.write_all(b"\n")?;
    Ok(())
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    observed: usize,
    proposals: usize,
    candidates: usize,
    small: usize,
    unavailable: usize,
    reassigned: usize,
    personal: usize,
    reassigned_personal: usize,
    after_shuffle: follow::Counts,
    personal_after_shuffle: follow::Counts,
    fixed_personal_after_shuffle: follow::Counts,
    failures: usize,
    terminal_scopes: usize,
    overlapping_scopes: usize,
    withheld_prefixes: usize,
    first_choice: follow::Counts,
    next: follow::Counts,
    next_in_scope: follow::Counts,
    shop_gaps: follow::Counts,
}

fn playbook<'a>(panel: &'a Panel, subject: &str) -> Result<&'a Value> {
    list(&panel.review, "playbookByPlayer")?
        .iter()
        .find(|item| item.pointer("/player/memberId").and_then(Value::as_str) == Some(subject))
        .ok_or_else(|| "missing playbook".into())
}

fn profiles(
    replay: &Replay<'_>,
    panels: &Panels,
    draw: usize,
    original: Option<&Profiles>,
    out: &mut impl Write,
    summary: &mut Summary,
) -> Result<Profiles> {
    let mut result = Profiles::new();
    for (scope, panel) in panels {
        for (subject, alias) in &replay.names {
            let target = replay.target(scope, subject, &format!("sample-{draw}"));
            let key = (scope.clone(), subject.clone());
            let baseline = original
                .map(|all| all.get(&key).ok_or("lost baseline"))
                .transpose()?;
            let p = match replay.selection(&target, panel) {
                Ok(p) => p,
                Err(err) => {
                    summary.failures += 1;
                    write(
                        out,
                        &json!({"phase":"failure","scope":scope,"subject":alias,
                        "draw":draw,"reason":err.to_string()}),
                    )?;
                    result.insert(key, diagnostics::Profile::new());
                    continue;
                }
            };
            let diagnostics = diagnostics::profile(&p, &target, panel, baseline, summary)?;
            let row = if original.is_none() {
                summary.observed += 1;
                summary.proposals += usize::from(
                    p.sources
                        .values()
                        .any(|s| s.usage == super::EvidenceUse::Action),
                );
                let answers = diagnostics::readings(&p, panel, &target, summary)?;
                json!({"phase":"observed", "scope":scope,"subject":alias,"choices":p.choices,
                    "candidates":diagnostics,"facts":diagnostics::facts(&p),
                    "input":p.request().input,"answers":answers})
            } else {
                summary.reassigned += 1;
                json!({"phase":"permutation","draw":draw,"scope":scope,"subject":alias,
                    "choices":p.choices,"candidates":diagnostics})
            };
            write(out, &row)?;
            if original.is_none() {
                result.insert(key, diagnostics);
            }
        }
    }
    out.flush()?;
    Ok(result)
}

fn history(
    replay: &Replay<'_>,
    all: &Panels,
    through: usize,
    out: &mut impl Write,
    summary: &mut Summary,
) -> Result<()> {
    let prefix = replay.variant(through, None)?.try_into_normalized()?;
    for (scope, past) in calculate(&prefix, replay.east)? {
        // One origin per event observed in this scope. A missing event in the
        // immediate next slot is counted independently of a later scoped event.
        let event_of = |game: &MatchContext| replay.by_match.get(game.match_id()).copied();
        if !past
            .contexts
            .iter()
            .any(|game| event_of(game) == Some(through))
        {
            continue;
        }
        let complete = &all.get(&scope).ok_or("unknown scope")?.contexts;
        let Some(event) = complete
            .iter()
            .filter_map(event_of)
            .filter(|n| *n > through)
            .min()
        else {
            // This scope has ended. Its final selection is already in observed.
            summary.terminal_scopes += 1;
            write(
                out,
                &json!({"phase":"terminal","scope":scope,"through":through}),
            )?;
            continue;
        };
        let count = complete
            .iter()
            .filter(|game| event_of(game) == Some(event))
            .count();
        let start = past.contexts.len();
        let segment = complete
            .get(start..start + count)
            .ok_or("inconsistent scope")?;
        // Interleaved events have no clean training/test boundary. Keep the
        // selection but never compare it against a partial or earlier event.
        let overlap = complete
            .iter()
            .zip(&past.contexts)
            .any(|(current, old)| current.match_id() != old.match_id())
            || segment.iter().any(|game| event_of(game) != Some(event));
        summary.overlapping_scopes += usize::from(overlap);
        for (subject, alias) in &replay.names {
            let target = replay.target(&scope, subject, &format!("through-{through}"));
            let outcome = replay.selection(&target, &past).and_then(|p| {
                if overlap {
                    return Ok(json!({"choices":p.choices,"reason":"overlap"}));
                }
                follow::compare(&past, segment, event == through + 1, &target, &p, summary)
            });
            let check = outcome.unwrap_or_else(|error| {
                summary.failures += 1;
                json!({"failure":error.to_string()})
            });
            write(
                out,
                &json!({"phase":"prefix","scope":scope,"subject":alias,"through":through,
                "nextInScope":event,"overlap":overlap,"check":check}),
            )?;
        }
    }
    Ok(())
}

fn run(
    data: AnalysisInput,
    east: &str,
    code: &str,
    seed: u64,
    draws: usize,
    out: &mut impl Write,
) -> Result<()> {
    if draws == 0 || code.trim().is_empty() {
        return Err("a frozen code revision and at least one draw are required".into());
    }
    let data = data.try_into_normalized()?;
    let replay = Replay::new(&data, east)?;
    let events = replay.events;
    let checksum = sha256_prefixed(&serde_json::to_vec(data.player_matches())?);
    write(
        out,
        &json!({"phase":"metadata","code":code,"version":VERSION,"revision":data.input_revision(),
        "title":data.game_title_id(),"checksum":checksum,"events":events,"seed":seed.to_string(),"draws":draws,"east":east,
        "shuffle":"SplitMix64 Fisher–Yates per event, sorted player IDs"}),
    )?;
    let mut summary = Summary::default();
    let all = calculate(&data, east)?;
    let baseline = profiles(&replay, &all, 0, None, out, &mut summary)?;
    let mut rng = EventShuffle::new(seed);
    for draw in 1..=draws {
        let variant = replay
            .variant(events, Some(&mut rng))?
            .try_into_normalized()?;
        let panels = calculate(&variant, east)?;
        profiles(&replay, &panels, draw, Some(&baseline), out, &mut summary)?;
    }
    for through in 1..events {
        history(&replay, &all, through, out, &mut summary)?;
    }
    write(out, &json!({"phase":"summary","results":summary}))?;
    out.flush()?;
    if summary.failures > 0 {
        return Err("one or more fixed answers or comparisons failed, see the local file".into());
    }
    Ok(())
}
