//! Compare group means without rounding the two means, their difference,
//! or the two players' contributions before deciding their signs and order.
use serde_json::{Value, json};
use std::{cmp::Ordering, collections::BTreeMap};

use super::{BAD, Map, MatchContext, Metric, Player, Record, Result};
use crate::numeric::{exact_i64_as_f64, floor_i64};

fn score(metric: Metric, player: &Player) -> Result<i64> {
    // All values are integers or tied half-ranks. Under the row bound even
    // the legal maximum incident counts fit in i64 after summation.
    let doubled = metric.value(player) * 2.0;
    if doubled.fract() != 0.0 {
        return Err(BAD);
    }
    let value = floor_i64(doubled).ok_or(BAD)?;
    Ok(match metric {
        Metric::Minus | Metric::Revenue => -value,
        Metric::Shop | Metric::Destination => value,
    })
}

// Keep tiny non-zero signs and the practical cutoff visible. Use extra
// precision only near the two boundaries where rounding could mislead.
pub(super) fn signed(value: f64) -> String {
    let size = value.abs();
    if size == 0.0 {
        "0".to_owned()
    } else if size < 0.000_000_001 {
        format!("{value:+.2e}")
    } else if size < 0.005 || (size - 0.5).abs() < 0.005 {
        format!("{value:+.9}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_owned()
    } else {
        format!("{value:+.2}")
    }
}

// The validated JSON may have made a decimal round trip. Match its
// quotients with the same tolerance as the history checks, without ever
// using a rounded quotient for deciding direction, size or eligibility.
pub(super) fn agrees(value: Option<&Value>, expected: Option<f64>) -> bool {
    match (value, expected) {
        (Some(Value::Null), None) => true,
        (Some(actual), Some(n)) => actual
            .as_f64()
            .is_some_and(|a| (n == 0.0 && a == 0.0) || n.to_bits().abs_diff(a.to_bits()) <= 8),
        _ => false,
    }
}

#[derive(Clone, Copy, Default)]
struct Group {
    count: u32,
    own: i64,
    other: i64,
}

impl Group {
    fn mean(self, total: i64) -> Option<f64> {
        if self.count == 0 {
            return None;
        }
        Some(exact_i64_as_f64(total)? / (2.0 * f64::from(self.count)))
    }

    fn agrees_with(self, row: &Value) -> bool {
        agrees(row.get("subjectMean"), self.mean(self.own.abs()))
            && agrees(row.get("opponentMean"), self.mean(self.other.abs()))
            && agrees(row.get("gapMean"), self.mean(self.own - self.other))
    }

    fn averages(self, unit: &str) -> Option<String> {
        let own = self.mean(self.own.abs())?;
        let other = self.mean(self.other.abs())?;
        Some(format!("本人が{own:.2}{unit}、相手が{other:.2}{unit}"))
    }

    const fn without(self, part: Self) -> Self {
        Self {
            count: self.count - part.count,
            own: self.own - part.own,
            other: self.other - part.other,
        }
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Split {
    upper: Group,
    lower: Group,
}

impl Split {
    const fn add(&mut self, positive: bool, own: i64, other: i64) {
        let group = if positive {
            &mut self.upper
        } else {
            &mut self.lower
        };
        group.count += 1;
        group.own += own;
        group.other += other;
    }

    const fn without(self, part: Self) -> Self {
        Self {
            upper: self.upper.without(part.upper),
            lower: self.lower.without(part.lower),
        }
    }

    pub(super) const fn counts(self) -> [u32; 2] {
        [self.upper.count, self.lower.count]
    }

    pub(super) const fn small(self) -> bool {
        self.upper.count < 3 || self.lower.count < 3
    }

    pub(super) fn delta(self) -> Option<Delta> {
        let a = i128::from(self.upper.count);
        let b = i128::from(self.lower.count);
        if a == 0 || b == 0 {
            return None;
        }
        let difference = |x, y| i128::from(x) * b - i128::from(y) * a;
        Some(Delta {
            own: difference(self.upper.own, self.lower.own),
            other: difference(self.upper.other, self.lower.other),
            denominator: 2 * a * b,
        })
    }
}

#[derive(Clone, Copy)]
pub(super) struct Delta {
    own: i128,
    other: i128,
    denominator: i128,
}

impl Delta {
    const fn numerator(self) -> i128 {
        self.own - self.other
    }

    pub(super) const fn positive(self) -> bool {
        self.numerator() > 0
    }

    pub(super) const fn negative(self) -> bool {
        self.numerator() < 0
    }

    pub(super) const fn material(self) -> bool {
        // One recorded occurrence per two matches or a tied half-rank.
        2 * self.numerator().abs() >= self.denominator
    }

    pub(super) const fn own_material(self) -> bool {
        2 * self.own.abs() >= self.denominator
    }

    // The gap may grow even when both players' own averages drop.
    // Use exact numerators for each direction and for the size comparison.
    pub(super) fn directions(self) -> [Ordering; 2] {
        [self.own.cmp(&0), self.other.cmp(&0)]
    }

    pub(super) fn magnitude_order(self) -> Ordering {
        self.own.abs().cmp(&self.other.abs())
    }

    pub(super) fn dominates(self) -> bool {
        self.magnitude_order().is_gt()
    }

    #[expect(
        clippy::as_conversions,
        clippy::cast_precision_loss,
        reason = "only exported quotients are approximate; decisions use the exact numerators"
    )]
    fn divide(self, n: i128) -> f64 {
        n as f64 / self.denominator as f64
    }

    pub(super) fn value(self) -> f64 {
        self.divide(self.numerator())
    }

    pub(super) fn parts(self) -> [f64; 2] {
        [self.divide(self.own), self.divide(self.other)]
    }
}

#[derive(Default, Clone, Copy)]
pub(super) struct Signs {
    positive: u32,
    equal: u32,
    negative: u32,
    missing: u32,
}

impl Signs {
    fn agrees_with(self, row: &Value) -> bool {
        ["positive", "zero", "negative", "unavailable"]
            .into_iter()
            .zip(self.counts())
            .all(|(key, n)| row.get(key).and_then(Value::as_u64) == Some(u64::from(n)))
    }

    fn observe(&mut self, split: Split) {
        match split.delta() {
            Some(delta) if delta.positive() => self.positive += 1,
            Some(delta) if delta.negative() => self.negative += 1,
            Some(_) => self.equal += 1,
            None => self.missing += 1,
        }
    }

    pub(super) const fn counts(self) -> [u32; 4] {
        [self.positive, self.equal, self.negative, self.missing]
    }

    pub(super) const fn compared(self) -> bool {
        self.positive + self.equal + self.negative > 0
    }

    pub(super) const fn mostly_positive(self) -> bool {
        self.positive > self.negative
    }

    pub(super) const fn stable(self) -> bool {
        self.positive > 0 && self.negative == 0 && self.missing == 0
    }

    pub(super) const fn always_positive(self) -> bool {
        self.stable() && self.equal == 0
    }
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
pub(super) enum Axis {
    East,
    West,
    Season(u32),
    Turn(u8),
    Game(u32),
}

impl Axis {
    pub(super) const fn period_or_map(self) -> bool {
        matches!(self, Self::East | Self::West | Self::Season(_))
    }

    pub(super) fn label(self) -> String {
        match self {
            Self::East => "東日本".into(),
            Self::West => "西日本".into(),
            Self::Season(i) => format!("範囲内の第{i}シーズン"),
            Self::Turn(t) => format!("{t}番手"),
            Self::Game(n) => format!("開催内第{n}戦"),
        }
    }
}

#[derive(Default)]
pub(super) struct Comparison {
    pub(super) all: Split,
    arrived: Split,
    pub(super) within: Signs,
    pub(super) omit: Signs,
    omit_range: Option<[f64; 2]>,
    pub(super) slices: BTreeMap<Axis, Split>,
}

impl Comparison {
    pub(super) fn measure(
        scope: &[MatchContext],
        subject: &str,
        records: &[Record<'_>],
        metric: Metric,
    ) -> Result<Self> {
        let mut result = Self::default();
        let mut events = BTreeMap::<u32, Split>::new();
        // Register the complete scope before filtering. A missing season,
        // map or event is evidence of non-comparability, never a silent pass.
        let mut selected = records.iter().peekable();
        for game in scope {
            let event = events.entry(game.event_index()).or_default();
            let axes = [
                match game.map() {
                    Map::East => Axis::East,
                    Map::West => Axis::West,
                },
                Axis::Season(game.season_index()),
                Axis::Turn(game.player(subject)?.play_order),
                Axis::Game(game.match_no_in_event()),
            ]
            .into_iter();
            let Some(row) = selected.next_if(|r| r.game.match_index() == game.match_index()) else {
                for axis in axes {
                    result.slices.entry(axis).or_default();
                }
                continue;
            };
            let u = score(metric, row.own)?;
            let v = row.other.map_or(Ok(0), |p| score(metric, p))?;
            result.all.add(row.positive, u, v);
            if row.own.destination_count > 0 {
                result.arrived.add(row.positive, u, v);
            }
            event.add(row.positive, u, v);
            for axis in axes {
                result
                    .slices
                    .entry(axis)
                    .or_default()
                    .add(row.positive, u, v);
            }
        }
        if selected.next().is_some() {
            return Err(BAD);
        }
        for &part in events.values() {
            result.within.observe(part);
            let remaining = result.all.without(part);
            result.omit.observe(remaining);
            if let Some(value) = remaining.delta().map(Delta::value) {
                let [low, high] = result.omit_range.unwrap_or([value, value]);
                result.omit_range = Some([low.min(value), high.max(value)]);
            }
        }
        Ok(result)
    }

    pub(super) fn agrees_with(&self, row: &Value, paired: bool) -> bool {
        let upper = self.all.upper;
        let lower = self.all.lower;
        if paired {
            agrees(row.get("contrast"), self.all.delta().map(Delta::value))
                && row
                    .get("within")
                    .is_some_and(|v| self.within.agrees_with(v))
                && row.get("omit").is_some_and(|v| self.omit.agrees_with(v))
                && row
                    .get("ahead")
                    .is_some_and(|group| upper.agrees_with(group))
                && row
                    .get("behind")
                    .is_some_and(|group| lower.agrees_with(group))
        } else {
            row.get("metrics")
                .and_then(Value::as_array)
                .and_then(|metrics| {
                    metrics
                        .iter()
                        .find(|m| m.get("decision").is_some_and(|d| d == "selected"))
                })
                .is_some_and(|m| {
                    agrees(m.get("positiveMean"), upper.mean(upper.own.abs()))
                        && agrees(m.get("negativeMean"), lower.mean(lower.own.abs()))
                })
        }
    }

    pub(super) fn first_reversal(&self, small: bool) -> Option<Axis> {
        self.slices.iter().find_map(|(&axis, split)| {
            (split.small() == small && split.delta().is_some_and(Delta::negative)).then_some(axis)
        })
    }

    pub(super) fn first_lost_dominance(&self) -> Option<Axis> {
        self.slices.iter().find_map(|(&axis, split)| {
            (!split.small() && split.delta().is_some_and(|d| !d.dominates())).then_some(axis)
        })
    }

    pub(super) fn explain(
        &self,
        fields: &mut serde_json::Map<String, Value>,
        detail: &mut Vec<String>,
        metric: Metric,
        paired: bool,
    ) {
        let unit = metric.unit();
        let sign = match metric {
            Metric::Revenue => "順位が上なら＋、下なら−",
            Metric::Minus => "停車が少なければ＋、多ければ−",
            Metric::Destination => "到着が多ければ＋、少なければ−",
            Metric::Shop => "停車が多ければ＋、少なければ−",
        };
        fields.insert("within".into(), json!(self.within.counts()));
        fields.insert("omit".into(), json!(self.omit.counts()));
        fields.insert("omitRange".into(), json!(self.omit_range));
        if let Some(delta) = self.all.delta() {
            let difference = signed(delta.value());
            if paired {
                let [u, v] = delta.parts();
                fields.insert("parts".into(), json!([u, v]));
                let [u, v] = [u, v].map(signed);
                if let (Some(upper), Some(lower)) =
                    (self.all.upper.averages(unit), self.all.lower.averages(unit))
                {
                    detail.push(format!(
                        "{}の平均は、上位の試合では{upper}、下位の試合では{lower}です。",
                        metric.label()
                    ));
                }
                detail.push(format!("下位の試合を基準に、{sign}で表すと、本人は{u}{unit}、相手は{v}{unit}です。上位の平均差から下位の平均差を引くと{difference}{unit}です。差は平均を丸める前に計算します。"));
            } else {
                detail.push(format!(
                    "表の上の行で{sign}として、平均の差は{difference}{unit}です。"
                ));
                let check = |label, signs: Signs| {
                    let [positive, tied, negative, missing] = signs.counts();
                    format!(
                        "{label}は正{positive}・差なし{tied}・負{negative}・比較不能{missing}開催"
                    )
                };
                detail.push(format!(
                    "平均差を比べると、{}、{}です。",
                    check("同一開催内", self.within),
                    check("開催を一つずつ除いた場合", self.omit)
                ));
            }
        }
        self.explain_slices(fields, detail, unit, paired);
    }

    fn explain_slices(
        &self,
        fields: &mut serde_json::Map<String, Value>,
        detail: &mut Vec<String>,
        unit: &str,
        paired: bool,
    ) {
        let (mut maps, mut seasons, mut turns, mut games) = (
            Audit::default(),
            Audit::default(),
            Audit::default(),
            Audit::default(),
        );
        let mut labels = Vec::new();
        let mut first_reverse = None;
        let mut first_support = None;
        let mut first_opponent = None;
        for (&axis, &split) in &self.slices {
            let group = match axis {
                Axis::East | Axis::West => &mut maps,
                Axis::Season(_) => &mut seasons,
                Axis::Turn(_) => &mut turns,
                Axis::Game(_) => &mut games,
            };
            group.observe(split, paired);
            if matches!(axis, Axis::East | Axis::West) {
                labels.push((axis, split));
            } else if let Some(d) = split.delta() {
                if d.negative()
                    && first_reverse
                        .is_none_or(|(_, prior): (Axis, Split)| prior.small() && !split.small())
                {
                    first_reverse = Some((axis, split));
                }
                if d.positive() && !split.small() && first_support.is_none() {
                    first_support = Some((axis, split));
                }
                if paired && !d.dominates() && !split.small() && first_opponent.is_none() {
                    first_opponent = Some((axis, split));
                }
            }
        }
        for pair in [first_reverse, first_support, first_opponent]
            .into_iter()
            .flatten()
        {
            if !labels.iter().any(|(key, _)| *key == pair.0) {
                labels.push(pair);
            }
        }
        let audits = [maps, seasons, turns, games];
        let issues = ["東西", "シーズン", "番手", "開催内の試合順"]
            .into_iter()
            .zip(&audits)
            .filter_map(|(axis, audit)| audit.exception(axis, self.all.delta()))
            .collect::<Vec<_>>();
        if !issues.is_empty() {
            detail.push(format!(
                "両群各3戦以上の内訳では、{}ありました。",
                issues.join("、")
            ));
        }
        fields.insert("axes".into(), json!(audits.each_ref().map(Audit::counts)));
        let mut breakdown = Vec::new();
        let mut examples = Vec::new();
        for (axis, split) in labels {
            let [a, b] = split.counts();
            let delta = split.delta();
            let name = axis.label();
            examples.push(json!([
                name,
                a,
                b,
                delta.map(Delta::value),
                delta.filter(|_| paired).map(Delta::parts)
            ]));
            let label = delta.map_or_else(
                || "比較不能".into(),
                |d| {
                    let [u, v] = d.parts().map(signed);
                    let parts = if paired {
                        format!("（本人{u}、相手{v}）")
                    } else {
                        String::new()
                    };
                    let small = if split.small() { "・少数" } else { "" };
                    format!("{}{unit}{parts}{small}", signed(d.value()))
                },
            );
            breakdown.push(format!("{name} {a}戦／{b}戦 {label}"));
        }
        fields.insert("slices".into(), json!(examples));
        if !breakdown.is_empty() {
            let order = if paired {
                "上位の戦数／下位の戦数と、上位の平均差から下位の平均差を引いた値を示します。"
            } else {
                ""
            };
            detail.push(format!(
                "東西・シーズン・番手・開催内の試合順を別々に点検しました。{order}内訳の例は{}です。",
                breakdown.join("、")
            ));
        }
    }

    // A shop-stop contrast cannot single someone out against a peer
    // who lacks a comparable arrival (or non-arrival) subgroup.
    pub(super) fn distinct_by_arrival(&self, peer: &Self) -> bool {
        [
            (self.arrived, peer.arrived),
            (
                self.all.without(self.arrived),
                peer.all.without(peer.arrived),
            ),
        ]
        .into_iter()
        .all(|(own, other)| {
            own.counts() == [0, 0]
                || (!own.small()
                    && !other.small()
                    && own.delta().is_some_and(Delta::positive)
                    && !other.delta().is_some_and(Delta::positive))
        })
    }

    pub(super) fn supports_personal(&self) -> bool {
        self.omit.always_positive()
            && self.first_reversal(true).is_none()
            && self
                .slices
                .iter()
                .filter(|(key, _)| key.period_or_map())
                .all(|(_, split)| !split.small() && split.delta().is_some_and(Delta::positive))
    }
}

// One tally per axis. No unbounded lists of seasons or game numbers go to
// the model or reader. Every slice participates in the decision.
#[derive(Default)]
struct Audit {
    positive: u32,
    tied: u32,
    negative: u32,
    small: u32,
    missing: u32,
    opponent: u32,
}

impl Audit {
    fn observe(&mut self, split: Split, paired: bool) {
        match split.delta() {
            None => self.missing += 1,
            Some(_) if split.small() => self.small += 1,
            Some(value) => {
                if value.positive() {
                    self.positive += 1;
                } else if value.negative() {
                    self.negative += 1;
                } else {
                    self.tied += 1;
                }
                if paired && !value.dominates() {
                    self.opponent += 1;
                }
            }
        }
    }

    // Direction counts use the metric's orientation. A reversal is
    // relative to the pooled contrast and cannot be inferred for a tie.
    fn exception(&self, axis: &str, overall: Option<Delta>) -> Option<String> {
        let reversed = match overall {
            Some(d) if d.positive() => self.negative,
            Some(d) if d.negative() => self.positive,
            _ => 0,
        };
        match (reversed, self.opponent) {
            (0, 0) => None,
            (n, 0) => Some(format!("{axis}で全体と逆の差が{n}区分")),
            (0, n) => Some(format!(
                "{axis}で本人の平均の違いが相手と同じか、より小さい区分が{n}件"
            )),
            (n, m) => Some(format!(
                "{axis}で全体と逆の差が{n}区分、本人の平均の違いが相手と同じか、より小さい区分が{m}件"
            )),
        }
    }

    const fn counts(&self) -> [u32; 6] {
        [
            self.positive,
            self.tied,
            self.negative,
            self.small,
            self.missing,
            self.opponent,
        ]
    }
}
