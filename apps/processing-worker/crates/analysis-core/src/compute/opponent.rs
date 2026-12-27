//! Compare two players *in the same games*. Positive gaps always favour the subject.
//! Scores are integers or half-ranks, so sums are exact under the input bound.
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{
    MatchGroup,
    examples::{Observation, closest_pair, sort_by_score},
};
use crate::{
    competition_rank::{CompetitionRanks, rank_for},
    numeric::count_as_f64,
};

#[derive(Clone, Copy)]
pub(crate) struct Score {
    pub(crate) rank: i32,
    pub(crate) revenue_rank: f64,
    pub(crate) destination: i32,
    pub(crate) minus_station: i32,
    pub(crate) card_shop: i32,
}

pub(crate) struct Game {
    pub(crate) event: usize,
    // Sorted by member ID so re-opened contexts don't need to retain identifiers.
    pub(crate) scores: Vec<Score>,
}

#[derive(Clone, Copy)]
enum Metric {
    Revenue,
    Destination,
    Minus,
    Shop,
}

impl Metric {
    const fn id(self) -> &'static str {
        match self {
            Self::Revenue => "revenueRank",
            Self::Destination => "destination",
            Self::Minus => "minusStation",
            Self::Shop => "cardShop",
        }
    }
    fn value(self, player: Score) -> f64 {
        match self {
            Self::Revenue => player.revenue_rank,
            Self::Destination => f64::from(player.destination),
            Self::Minus => f64::from(player.minus_station),
            Self::Shop => f64::from(player.card_shop),
        }
    }
    fn gap(self, left: f64, right: f64) -> f64 {
        match self {
            Self::Revenue | Self::Minus => right - left,
            Self::Destination | Self::Shop => left - right,
        }
    }
}

pub(super) fn build(
    players: &[String],
    groups: &[MatchGroup<'_>],
    ranks: &CompetitionRanks<'_>,
) -> Option<Value> {
    let mut members = players.iter().map(String::as_str).collect::<Vec<_>>();
    members.sort_unstable();
    let games = groups
        .iter()
        .map(|group| {
            let scores = members
                .iter()
                .map(|id| {
                    let row = group.player(id)?;
                    Some(Score {
                        rank: row.rank,
                        revenue_rank: rank_for(ranks, row)?,
                        destination: row.incidents.destination,
                        minus_station: row.incidents.minus_station,
                        card_shop: row.incidents.card_shop,
                    })
                })
                .collect::<Option<Vec<_>>>()?;
            Some(Game {
                event: group.event_index,
                scores,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(comparisons(&members, &games))
}

pub(crate) fn comparisons(members: &[&str], games: &[Game]) -> Value {
    let mut entries = Vec::new();
    for (i, subject) in members.iter().enumerate() {
        for (j, opponent) in members.iter().enumerate() {
            if i == j {
                continue;
            }
            let pairs = games
                .iter()
                .enumerate()
                .filter_map(|(k, game)| {
                    Some((
                        k + 1,
                        game.event,
                        *game.scores.get(i)?,
                        *game.scores.get(j)?,
                    ))
                })
                .collect::<Vec<_>>();
            let n = pairs.iter().filter(|(_, _, a, b)| a.rank < b.rank).count();
            let quality = match n.min(pairs.len() - n) {
                0 => "no_target",
                1 | 2 => "reference",
                _ => "ok",
            };
            let metrics = [
                Metric::Revenue,
                Metric::Destination,
                Metric::Minus,
                Metric::Shop,
            ]
            .map(|metric| describe(metric, &pairs));
            entries.push(
                json!({"subjectMemberId":subject,"opponentMemberId":opponent,
                "qualityStatus":quality,"metrics":metrics}),
            );
        }
    }
    Value::Array(entries)
}

#[derive(Clone, Copy)]
struct Sample {
    event: usize,
    rank: i32,
    other_rank: i32,
    value: f64,
    other_value: f64,
}

type Point = Observation<Sample>;

fn example(p: Point) -> Value {
    json!({"matchIndex":p.index,"eventIndex":p.row.event,"rank":p.row.rank,
        "opponentRank":p.row.other_rank,"value":p.row.value,"opponentValue":p.row.other_value})
}

#[derive(Default, Clone, Copy)]
struct Total {
    n: u32,
    gap: f64,
}

impl Total {
    fn add(&mut self, gap: f64) {
        self.n += 1;
        self.gap += gap;
    }
    fn without(self, part: Self) -> Self {
        Self {
            n: self.n - part.n,
            gap: self.gap - part.gap,
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Split {
    ahead: Total,
    behind: Total,
}

impl Split {
    fn without(self, part: Self) -> Self {
        Self {
            ahead: self.ahead.without(part.ahead),
            behind: self.behind.without(part.behind),
        }
    }
    fn contrast(self) -> Option<f64> {
        let a = f64::from(self.ahead.n);
        let b = f64::from(self.behind.n);
        // Cross multiplication distinguishes a strict reversal from equal averages.
        // The gaps are half-integers. Convert their doubled sums before multiplying:
        // large legal incident counts could otherwise lose the last integer bit.
        let u = i128::from(crate::numeric::floor_i64(2.0 * self.ahead.gap)?);
        let v = i128::from(crate::numeric::floor_i64(2.0 * self.behind.gap)?);
        let numerator = u * i128::from(self.behind.n) - v * i128::from(self.ahead.n);
        #[expect(
            clippy::cast_precision_loss,
            clippy::as_conversions,
            reason = "only the resulting quotient is approximate; the sign is computed exactly"
        )]
        (a > 0.0 && b > 0.0).then(|| numerator as f64 / (2.0 * a * b))
    }
}

#[derive(Default, serde::Serialize)]
struct Signs {
    positive: u32,
    negative: u32,
    zero: u32,
    unavailable: u32,
}

impl Signs {
    fn add(&mut self, value: Option<f64>) {
        match value {
            Some(v) if v > 0.0 => self.positive += 1,
            Some(v) if v < 0.0 => self.negative += 1,
            Some(_) => self.zero += 1,
            None => self.unavailable += 1,
        }
    }
}

fn summary(group: &[Point], events: usize) -> Value {
    let mut signs = Signs::default();
    for obs in group {
        signs.add(Some(obs.score));
    }
    let mean = |read: fn(&Point) -> f64| {
        count_as_f64(group.len())
            .filter(|n| *n > 0.0)
            .map(|n| group.iter().map(read).sum::<f64>() / n)
    };
    json!({"matchCount":group.len(),"eventCount":events,"positive":signs.positive,"zero":signs.zero,"negative":signs.negative,
        "subjectMean":mean(|p|p.row.value),"opponentMean":mean(|p|p.row.other_value),"gapMean":mean(|p|p.score)})
}

fn describe(metric: Metric, pairs: &[(usize, usize, Score, Score)]) -> Value {
    let mut ahead = Vec::new();
    let mut behind = Vec::new();
    let mut events = BTreeMap::<usize, Split>::new();
    let mut all = Split::default();
    for &(index, event, subject, opponent) in pairs {
        let value = metric.value(subject);
        let other_value = metric.value(opponent);
        let score = metric.gap(value, other_value);
        let obs = Observation {
            row: Sample {
                event,
                rank: subject.rank,
                other_rank: opponent.rank,
                value,
                other_value,
            },
            index,
            score,
            distance: 0.0,
        };
        let part = events.entry(event).or_default();
        if subject.rank < opponent.rank {
            ahead.push(obs);
            all.ahead.add(score);
            part.ahead.add(score);
        } else {
            behind.push(obs);
            all.behind.add(score);
            part.behind.add(score);
        }
    }
    let mut within = Signs::default();
    let mut omit = Signs::default();
    for part in events.values() {
        within.add(part.contrast());
        omit.add(all.without(*part).contrast());
    }
    let ordered = sort_by_score(&mut ahead).and_then(|()| sort_by_score(&mut behind));
    let pair = |a, b| json!({"ahead":example(a),"behind":example(b)});
    let support = ordered
        .and_then(|()| closest_pair(&ahead, &behind))
        .map(|(a, b)| pair(a, b));
    let counter = ordered
        .and_then(|()| closest_pair(&behind, &ahead))
        .map(|(b, a)| pair(a, b));
    json!({"metricId":metric.id(),
        "ahead":summary(&ahead,events.values().filter(|g|g.ahead.n>0).count()),
        "behind":summary(&behind,events.values().filter(|g|g.behind.n>0).count()),
        "contrast":all.contrast(),"within":within,"omit":omit,"support":support,"counter":counter})
}

#[cfg(test)]
mod tests;
