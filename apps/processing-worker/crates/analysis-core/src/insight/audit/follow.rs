//! Freeze the selected subject, conditions, opponents and expected-rank layers at
//! the end of each event. Only the next event's observations may cross that cut.
use serde::Serialize;
use serde_json::{Value, json};

use super::{MatchContext, Panel, Prepared, Result, Summary, Target, list, playbook};
use crate::{
    insight::{
        EvidenceUse,
        facts::{self, Condition},
    },
    numeric::count_as_f64,
    stats::average,
};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Counts {
    no_baseline: usize,
    baseline_zero: usize,
    same: usize,
    reverse: usize,
    zero: usize,
    unavailable: usize,
}

impl Counts {
    pub(super) fn compare(&mut self, before: Option<f64>, after: Option<f64>) -> &'static str {
        match (before, after) {
            (None, _) => {
                self.no_baseline += 1;
                "noBaseline"
            }
            (Some(0.0), _) => {
                self.baseline_zero += 1;
                "baselineZero"
            }
            (_, None) => {
                self.unavailable += 1;
                "unavailable"
            }
            (_, Some(0.0)) => {
                self.zero += 1;
                "zero"
            }
            (Some(a), Some(b)) if a.is_sign_positive() == b.is_sign_positive() => {
                self.same += 1;
                "same"
            }
            (Some(_), Some(_)) => {
                self.reverse += 1;
                "reverse"
            }
        }
    }
}

pub(super) fn order(panel: &Panel, subject: &str) -> Result<Option<u8>> {
    let book = playbook(panel, subject)?;
    let turn = list(book, "comparisons")?
        .iter()
        .chain(list(book, "uncompared")?)
        .find(|row| row.get("category").is_some_and(|kind| kind == "playOrder"))
        .ok_or("missing play-order condition")?;
    Ok(turn
        .get("playOrder")
        .and_then(Value::as_u64)
        .map(u8::try_from)
        .transpose()?)
}

pub(super) fn opponent<'a>(target: &'a Target, id: &str) -> Option<&'a str> {
    let slot = ["X", "Y", "Z"]
        .iter()
        .position(|alias| *alias == id.split_once('-').map_or("", |(prefix, _)| prefix))?;
    target
        .names
        .keys()
        .filter(|other| **other != target.subject)
        .nth(slot)
        .map(String::as_str)
}

struct ShopContrast {
    counts: [usize; 2],
    unseen: usize,
    gap: Option<f64>,
}

// Rank observations and their fitted expectations are bounded by four. A
// rounded expected rank, subtraction, sum and mean can each contribute error.
// Apply the bound only here. Ordinary contrasts have exact integer numerators.
pub(super) fn gap_contrast(stopped: &[f64], passed: &[f64]) -> Option<f64> {
    let difference = average(stopped)? - average(passed)?;
    let operations = count_as_f64(stopped.len() + passed.len() + 6)?;
    Some(if difference.abs() <= 4.0 * operations * f64::EPSILON {
        0.0
    } else {
        difference
    })
}

fn shop_contrast(
    games: &[MatchContext],
    layers: &[Value],
    target: &Target,
    arrived: bool,
) -> Result<ShopContrast> {
    let mut stopped = Vec::new();
    let mut passed = Vec::new();
    let mut stop_count = 0;
    let mut pass_count = 0;
    for game in games {
        let player = game.player(&target.subject)?;
        if (player.destination_count > 0) != arrived {
            continue;
        }
        let (group, count) = if player.card_shop_count > 0 {
            (&mut stopped, &mut stop_count)
        } else {
            (&mut passed, &mut pass_count)
        };
        *count += 1;
        if let Some(value) = facts::expected_gap(layers, game, target)? {
            group.push(value);
        }
    }
    let counts = [stop_count, pass_count];
    let unseen = stop_count + pass_count - stopped.len() - passed.len();
    // Discarding rows in an unseen layer would change the compared populations.
    let gap = if unseen == 0 {
        gap_contrast(&stopped, &passed)
    } else {
        None
    };
    Ok(ShopContrast {
        counts,
        unseen,
        gap,
    })
}

// The shop supplement compares stops with no stops within each arrival group.
// It belongs only to P-S and N-S. When both are chosen, count a group once.
fn levels(
    past: &Panel,
    next: &[MatchContext],
    target: &Target,
    refs: &[&str],
    tally: &mut Counts,
) -> Result<Value> {
    let table = past
        .aggregate
        .get("expectedRankGap")
        .ok_or("missing rank table")?;
    let layers = list(table, "layers")?;
    let mut checks = Vec::new();
    for arrived in [true, false] {
        if refs.is_empty() || (arrived && !refs.contains(&"P-S")) {
            continue;
        }
        let before = shop_contrast(&past.contexts, layers, target, arrived)?;
        let after = shop_contrast(next, layers, target, arrived)?;
        let direction = tally.compare(before.gap, after.gap);
        checks.push(
            json!({"arrived":arrived,"past":before.gap,"pastCounts":before.counts,
            "next":after.gap,"counts":after.counts,"unseen":after.unseen,"direction":direction}),
        );
    }
    Ok(json!({"refs":refs,"layers":layers,"levels":checks}))
}

pub(super) fn compare(
    past: &Panel,
    next: &[MatchContext],
    immediate: bool,
    target: &Target,
    selection: &Prepared,
    summary: &mut Summary,
) -> Result<Value> {
    let subject = &target.subject;
    let turn = order(past, subject)?;
    let low = Condition::freeze("H3", &past.contexts, subject, turn)?.threshold();
    let last = past
        .contexts
        .last()
        .ok_or("missing history")?
        .player(subject)?
        .rank;
    let mut checked = Vec::new();
    let mut shops = Vec::new();
    for id in &selection.choices {
        let source = selection.sources.get(id).ok_or("unknown reference")?;
        if source.usage != EvidenceUse::Action {
            continue;
        }
        if matches!(id.as_str(), "P-S" | "N-S") {
            shops.push(id.as_str());
        }
        let metric = source.metric.ok_or("missing chosen metric")?;
        let other = opponent(target, id);
        let condition = Condition::freeze(id, &past.contexts, subject, turn)?;
        let before = source
            .input
            .get("contrast")
            .and_then(Value::as_f64)
            .ok_or("missing chosen contrast")?;
        let after = facts::contrast(next, subject, other, condition, metric, Some(last))?;
        let following = if immediate { after } else { None };
        if checked.is_empty() {
            summary.first_choice.compare(Some(before), following);
        }
        checked.push(
            json!({"ref":id,"opponent":other.and_then(|key|target.names.get(key)),
            "metric":source.input.get("metric"), "past":before,"next":after,
            "immediate":summary.next.compare(Some(before),following),
            "inScope":summary.next_in_scope.compare(Some(before),after)}),
        );
    }
    summary.withheld_prefixes += usize::from(checked.is_empty());
    Ok(
        json!({"assetThreshold":low,"worstOrder":turn,"previousRank":last,
        "choices":selection.choices, "checked":checked,
        "rankGap":levels(past,next,target,&shops,&mut summary.shop_gaps)?}),
    )
}
