//! Assessment is separate from topic order. Only a positive and reproducible
//! difference may support a proposal. A negative finding is still a finding.
use serde_json::{Map, Value, json};
use std::cmp::Ordering;

use super::{
    Candidate, Comparison, Condition, Delta, EvidenceUse, Metric, Record, Result, Snapshot, Target,
    comparison::{Axis, Split, signed},
};
use crate::stats::cliffs_delta;

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Decision {
    Undefined,
    Missing,
    Tied,
    Small,
    Excluded,
    Reversed,
    Weak,
    Opponent,
    NoEvent,
    Within,
    Omit,
    Slice(Axis),
    Attribution(Axis),
    Action,
}

// Require the same rank-order separation as the standard primary
// driver for the player's own measurements, even in paired comparisons.
fn separated(records: &[Record<'_>], metric: Metric) -> bool {
    let group = |positive| {
        records
            .iter()
            .filter(|r| r.positive == positive)
            .map(|r| metric.value(r.own))
            .collect::<Vec<_>>()
    };
    let effect = cliffs_delta(&group(true), &group(false));
    match metric {
        Metric::Minus | Metric::Revenue => effect <= -0.30,
        Metric::Destination | Metric::Shop => effect >= 0.30,
    }
}

// Translate the already oriented scores back into the recorded units.
// A favourable change in rank or minus stops has a smaller raw value.
const fn compared(metric: Metric, direction: Ordering) -> &'static str {
    match (metric, direction) {
        (_, Ordering::Equal) => "同じ",
        (Metric::Revenue, Ordering::Greater) => "上",
        (Metric::Revenue, Ordering::Less) => "下",
        (Metric::Minus, Ordering::Greater)
        | (Metric::Shop | Metric::Destination, Ordering::Less) => "少なめ",
        (Metric::Minus, Ordering::Less)
        | (Metric::Shop | Metric::Destination, Ordering::Greater) => "多め",
    }
}

// Both people use the same split by the subject's final placement. The
// subject's own change need not have the sign of the difference of gaps.
fn pair_change(metric: Metric, delta: Delta) -> String {
    let [own, other] = delta.directions();
    if own.is_eq() && other.is_eq() {
        return "本人も相手も平均は同じでした。".into();
    }
    let size = if own.is_eq() || other.is_eq() {
        ""
    } else {
        match delta.magnitude_order() {
            Ordering::Greater => "より大きく違うのは本人の平均です。",
            Ordering::Less => "より大きく違うのは相手の平均です。",
            Ordering::Equal if own == other => "二人の差は変わりませんでした。",
            Ordering::Equal => "平均が変わった大きさは二人とも同じです。",
        }
    };
    format!(
        "本人は{}、相手は{}でした。{size}",
        compared(metric, own),
        compared(metric, other)
    )
}

const fn undecided(metric: Metric) -> &'static str {
    match metric {
        Metric::Revenue => "本人が物件の買い方を変えるべきかは分かりません。",
        Metric::Minus => "本人がマイナス駅を避けて遠回りすべきかは分かりません。",
        Metric::Destination => "本人が目的地への移動を優先すべきかは分かりません。",
        Metric::Shop => "本人が売り場に寄るべきかは分かりません。",
    }
}

impl Decision {
    pub(super) fn decide(
        candidate: &Candidate<'_>,
        comparison: Option<&Comparison>,
        records: &[Record<'_>],
        counts: Option<[u32; 2]>,
    ) -> Self {
        let Some([a, b]) = counts else {
            return Self::Undefined;
        };
        if a == 0 || b == 0 {
            return Self::Missing;
        }
        if a.min(b) < 3 {
            return Self::Small;
        }
        let Some(measured) = comparison else {
            return Self::Excluded;
        };
        let Some(delta) = measured.all.delta() else {
            return Self::Missing;
        };
        if !delta.positive() && !delta.negative() {
            return Self::Tied;
        }

        if !candidate.eligible() {
            return Self::Excluded;
        }
        if delta.negative() {
            return Self::Reversed;
        }
        if !delta.material() {
            return Self::Weak;
        }
        if candidate.opponent.is_some() && !delta.dominates() {
            return Self::Opponent;
        }
        if let Some(axis) = measured.first_reversal(false) {
            return Self::Slice(axis);
        }
        if candidate.opponent.is_some()
            && let Some(axis) = measured.first_lost_dominance()
        {
            return Self::Attribution(axis);
        }
        if !delta.own_material()
            || ((candidate.published.is_none() || candidate.opponent.is_some())
                && !candidate.metric.is_some_and(|m| separated(records, m)))
        {
            return Self::Weak;
        }
        if !measured.within.compared() {
            return Self::NoEvent;
        }
        if !measured.within.mostly_positive() {
            return Self::Within;
        }
        if !measured.omit.stable() {
            return Self::Omit;
        }
        Self::Action
    }

    pub(super) const fn code(self) -> &'static str {
        match self {
            Self::Undefined => "undefined",
            Self::Missing => "missing",
            Self::Tied => "tied",
            Self::Small => "small",
            Self::Excluded => "excluded",
            Self::Reversed => "reversed",
            Self::Weak => "weak",
            Self::Opponent => "opponent",
            Self::NoEvent => "no_event",
            Self::Within => "within",
            Self::Omit => "omit",
            Self::Slice(_) => "slice",
            Self::Attribution(_) => "attribution",
            Self::Action => "action",
        }
    }

    pub(super) const fn usage(self) -> EvidenceUse {
        match self {
            Self::Undefined | Self::Missing => EvidenceUse::Uncompared,
            Self::Tied => EvidenceUse::Tied,
            Self::Action => EvidenceUse::Action,
            Self::Small
            | Self::Excluded
            | Self::Reversed
            | Self::Weak
            | Self::Opponent
            | Self::NoEvent
            | Self::Within
            | Self::Omit
            | Self::Slice(_)
            | Self::Attribution(_) => EvidenceUse::Context,
        }
    }

    // These are limits of the record, not alternative causes. Include
    // them once in the evidence, never as advice or an inferred event.
    pub(super) const fn explanation(self, metric: Option<Metric>) -> &'static str {
        let order = matches!(self, Self::Slice(Axis::Game(_)));
        let revenue = matches!(metric, Some(Metric::Revenue)) && !matches!(self, Self::Action);
        match (revenue, order) {
            (true, true) => {
                "カードの売却益や集中力、疲れは記録されていません。物件収益と売却益が最終順位にどれだけ影響したかは分かりません。"
            }
            (true, false) => {
                "カードの売却益は記録されていません。物件収益と売却益が最終順位にどれだけ影響したかは分かりません。"
            }
            (false, true) => "試合順による違いはあっても、集中力や疲れは記録から分かりません。",
            (false, false) => self.reason(),
        }
    }

    const fn reason(self) -> &'static str {
        match self {
            Self::Undefined => "平均順位が最も悪い番手を一つに決められません。",
            Self::Missing => "比較に必要な試合がそろっていません。",
            Self::Tied => "二つの試合群で比べた値は同じでした。",
            Self::Small => "片方の試合数が少ないため、参考にとどめます。",
            Self::Excluded => {
                "標準の選定で、この条件を独立した提案の根拠にできる指標が残りませんでした。"
            }
            Self::Reversed => "成績が良い側で想定と逆の差があり、提案の根拠には使いません。",
            Self::Weak => "差が小さいか値の重なりが大きいため、参考にとどめます。",
            Self::Opponent => "本人の平均の違いだけをもとに手を勧めるのは見送ります。",
            Self::NoEvent => "どの開催でも片方の試合がなく、同じ開催内では比較できません。",
            Self::Within => {
                "同じ開催内で比べると、全体と同じ結果が逆の結果より多いとは言えません。"
            }
            Self::Omit => "開催を一つずつ除くと、同じ結果を安定して確認できません。",
            Self::Slice(_) => "全体と逆の結果が出た内訳があるため、一律には勧めません。",
            Self::Attribution(_) => {
                "全体では本人の平均の違いが大きくても、そうでない内訳があります。"
            }
            Self::Action => "選択範囲で確認した差を、次戦で試す手掛かりにします。",
        }
    }

    fn paired_hold(self, label: &str, metric: Metric, mean: &str, measured: &Comparison) -> String {
        let groups = format!("最終順位が{label}より上位の試合と下位の試合");
        let Some(delta) = measured.all.delta() else {
            return format!("{groups}の両方がそろわず、{mean}を比べられません。");
        };
        if self == Self::Small {
            return format!("{groups}で、{mean}を比べました。{}", self.reason());
        }
        let split =
            format!("最終順位が{label}より上位の試合での{mean}を、下位の試合と比べました。");
        let overall = pair_change(metric, delta);
        if let Self::Slice(axis) | Self::Attribution(axis) = self
            && let Some(part) = measured.slices.get(&axis).and_then(|s| s.delta())
        {
            return format!(
                "{split}全体では{overall}{}に限ると、{}{}",
                axis.label(),
                pair_change(metric, part),
                undecided(metric)
            );
        }
        let why = if matches!(self, Self::Tied | Self::Opponent | Self::Reversed) {
            undecided(metric)
        } else {
            self.reason()
        };
        format!("{split}{overall}{why}")
    }

    fn hold(self, c: &Candidate<'_>, topic: &str, measured: Option<&Comparison>) -> String {
        if self == Self::Undefined {
            return self.reason().into();
        }
        let metric = match c.metric {
            Some(Metric::Revenue) => "物件収益の平均順位",
            Some(Metric::Minus) => "マイナス駅への平均停車回数",
            Some(Metric::Destination) => "目的地への平均到着回数",
            Some(Metric::Shop) => "カード売り場への平均停車回数",
            None => "成績",
        };
        if c.opponent.is_some()
            && let (Some(kind), Some(comparison)) = (c.metric, measured)
        {
            return self.paired_hold(c.label, kind, metric, comparison);
        }
        let (groups, first) = if c.id == "H1" {
            ("優勝と非優勝", "優勝")
        } else {
            ("入賞と下位", "入賞")
        };
        if let (Self::Slice(axis), Some(kind)) = (self, c.metric) {
            return format!(
                "{topic}で{groups}の{metric}を比べました。全体では{first}したときのほうが{}でしたが、{}では{}でした。{}",
                compared(kind, Ordering::Greater),
                axis.label(),
                compared(kind, Ordering::Less),
                undecided(kind)
            );
        }
        if self == Self::Tied {
            return format!("{topic}で{groups}を比べると、{metric}に差がありませんでした。");
        }
        if self == Self::Missing {
            return format!("{topic}では{groups}の両方がそろわず、{metric}を比べられません。");
        }
        if self == Self::Reversed && c.metric == Some(Metric::Shop) {
            let comparison = if c.id == "H1" {
                "優勝したときのほうがそれ以外のときより"
            } else {
                "入賞したときのほうが下位のときより"
            };
            return format!(
                "{topic}では、{comparison}{metric}が少なめでした。売り場への立ち寄りを増やす提案は見送ります。"
            );
        }
        format!(
            "{topic}では、{groups}に分けて{metric}を比べました。{}",
            self.reason()
        )
    }

    // A reversal of the paired gap need not reverse the subject's own
    // change. Name the two groups even when no move can be recommended.
    pub(super) fn small_exception(
        self,
        c: &Candidate<'_>,
        measured: Option<&Comparison>,
    ) -> Option<String> {
        let comparison = measured?;
        let axis = comparison.first_reversal(true)?.label();
        let positive = comparison.all.delta()?.positive();
        if c.opponent.is_some() {
            let (all, part) = if positive {
                ("上位", "下位")
            } else {
                ("下位", "上位")
            };
            return Some(if self == Self::Action {
                format!(
                    "ただし、試合数の少ない{axis}では、相手との平均差は{part}の試合のほうが大きくなりました。"
                )
            } else {
                format!(
                    "相手との平均差が大きいのは、全体では{all}の試合、試合数の少ない{axis}では{part}の試合です。"
                )
            });
        }
        let kind = c.metric?;
        let (first, second) = if c.id == "H1" {
            ("優勝", "優勝以外")
        } else {
            ("入賞", "下位")
        };
        let order = if positive {
            Ordering::Greater
        } else {
            Ordering::Less
        };
        let part = compared(kind, order.reverse());
        Some(if self == Self::Action {
            format!("ただし、試合数の少ない{axis}では{first}したときのほうが{part}でした。")
        } else {
            let all = compared(kind, order);
            let metric = kind.label();
            format!(
                "{first}の試合の{metric}の平均を{second}の試合と比べると、全体では{all}でしたが、試合数の少ない{axis}では{part}でした。"
            )
        })
    }

    pub(super) fn statement(
        self,
        c: &Candidate<'_>,
        peers: &Peers<'_>,
        measured: Option<&Comparison>,
    ) -> String {
        let topic = match c.id {
            "P-S" => "選択範囲全体",
            "N-S" | "H2" => "目的地に着かなかった試合",
            "H1" => "物件収益が上位だった試合",
            "H3" => "総資産が低かった試合",
            "H4" => "本人の平均順位が最も悪かった番手",
            "H5" => "銀次の被害があった試合",
            "H6" => "下位で終えた次の試合",
            "H7" => "目的地に着いた試合",
            "H8" => "銀次の被害かマイナス駅への停車があった試合",
            _ => c.label,
        };
        if self != Self::Action {
            return self.hold(c, topic, measured);
        }
        let change = match c.metric {
            Some(Metric::Revenue) => "物件収益の平均順位が上でした",
            Some(Metric::Minus) => "マイナス駅への平均停車回数が少なめでした",
            Some(Metric::Destination) => "目的地への平均到着回数が多めでした",
            Some(Metric::Shop) => "カード売り場への平均停車回数が多めでした",
            None => return self.reason().into(),
        };
        let mut statement = if c.opponent.is_some() {
            format!(
                "選択範囲全体で{}より上位の試合と下位の試合を比べると、上位のときのほうが本人の{change}。相手との平均差も上位の試合のほうが大きくなりました。",
                c.label
            )
        } else if c.id == "H1" {
            format!("{topic}では、優勝したときのほうがそれ以外のときより{change}。")
        } else if let ("H4", Some(turn)) = (c.id, c.order) {
            format!(
                "平均順位が最も悪かった{turn}番手では、入賞したときのほうが下位のときより{change}。"
            )
        } else {
            format!("{topic}では、入賞したときのほうが下位のときより{change}。")
        };
        if peers.personal {
            statement.push_str("この期間、ほかの3人には同じ傾向が見られませんでした。");
        } else if peers.supported {
            statement.push_str("4人全員に同じ傾向がありました。");
        }
        statement
    }
}

struct Peer<'a> {
    display: &'a str,
    split: Split,
    threshold: Option<f64>,
}

#[derive(Clone, Copy, Default, Eq, PartialEq)]
enum Shared {
    #[default]
    None,
    All,
    WithSubject,
    Others,
}

#[derive(Default)]
pub(super) struct Peers<'a> {
    pub(super) personal: bool,
    supported: bool,
    order: Option<u8>,
    shared: Shared,
    shared_positive: bool,
    others: Vec<Peer<'a>>,
}

impl<'a> Peers<'a> {
    pub(super) fn assess(
        candidate: &Candidate<'_>,
        target: &'a Target,
        snapshot: Snapshot<'_>,
        comparison: Option<&Comparison>,
        decision: Decision,
    ) -> Result<Self> {
        let (Some(metric), Some(measured)) = (candidate.metric, comparison) else {
            return Ok(Self::default());
        };
        if candidate.opponent.is_some() {
            // A vs B and B vs A share a gap. Neither is a specificity test.
            return Ok(Self::default());
        }
        let mut others = Vec::new();
        let mut personal = decision == Decision::Action && measured.supports_personal();
        let mut supported = decision == Decision::Action && measured.first_reversal(true).is_none();
        let own = measured.all.delta();
        let mut ascending = usize::from(own.is_some_and(Delta::positive));
        let mut descending = usize::from(own.is_some_and(Delta::negative));
        for (_, id, display) in target.opponents() {
            // Apply the same actual turn, or the same percentile definition
            // on each person's own history. Do not reuse their chosen driver.
            let condition =
                Condition::freeze(candidate.id, snapshot.contexts, id, candidate.order)?;
            let matches = condition.records(snapshot.contexts, id, None, None)?;
            let peer = Comparison::measure(snapshot.contexts, id, &matches, metric)?;
            let split = peer.all;
            let positive = split.delta().is_some_and(Delta::positive);
            personal &= (candidate.id != "P-S" || measured.distinct_by_arrival(&peer))
                && !split.small()
                && !positive
                && measured
                    .slices
                    .keys()
                    .filter(|key| key.period_or_map())
                    .all(|key| {
                        peer.slices
                            .get(key)
                            .is_some_and(|s| !s.small() && !s.delta().is_some_and(Delta::positive))
                    });
            supported &= positive
                && !split.small()
                && split.delta().is_some_and(Delta::material)
                && peer.within.mostly_positive()
                && peer.omit.stable()
                && peer.first_reversal(false).is_none()
                && peer.first_reversal(true).is_none()
                && separated(&matches, metric);
            ascending += usize::from(positive);
            descending += usize::from(split.delta().is_some_and(Delta::negative));
            others.push(Peer {
                display,
                split,
                threshold: condition.threshold(),
            });
        }
        let (count, shared_positive, shared_with_self) = if ascending >= 3 {
            (ascending, true, own.is_some_and(Delta::positive))
        } else if descending >= 3 {
            (descending, false, own.is_some_and(Delta::negative))
        } else {
            (0, false, false)
        };
        Ok(Self {
            personal,
            supported,
            order: candidate.order,
            shared: match count {
                4 => Shared::All,
                3 if shared_with_self => Shared::WithSubject,
                3 => Shared::Others,
                _ => Shared::None,
            },
            shared_positive,
            others,
        })
    }

    pub(super) fn explain(
        &self,
        fields: &mut Map<String, Value>,
        detail: &mut Vec<String>,
        metric: Metric,
    ) {
        if self.others.is_empty() {
            return;
        }
        let mut input = Vec::new();
        let mut text = Vec::new();
        for peer in &self.others {
            let [a, b] = peer.split.counts();
            let delta = peer.split.delta().map(Delta::value);
            let label = delta.map_or_else(
                || "比較不能".into(),
                |v| format!("{}{}", signed(v), metric.unit()),
            );
            let limit = peer
                .threshold
                .map_or_else(String::new, |n| format!("（{n}万円以下）"));
            let mark = if self.shared == Shared::WithSubject
                && peer.split.delta().is_some_and(if self.shared_positive {
                    Delta::positive
                } else {
                    Delta::negative
                }) {
                "・同方向"
            } else {
                ""
            };
            text.push(format!(
                "{}{limit} {label}（{a}戦／{b}戦{mark}）",
                peer.display
            ));
            input.push(json!([a, b, delta]));
        }
        if let Some(turn) = self.order {
            detail.push(format!("他の3人も本人の平均順位が最も悪い{turn}番手で比べ、各人の最も悪い番手は使いません。"));
        }
        let limits = self
            .others
            .iter()
            .filter_map(|p| p.threshold)
            .collect::<Vec<_>>();
        if !limits.is_empty() {
            fields.insert("peerThresholds".into(), json!(limits));
            detail.push("各人の総資産の下位四分位をそれぞれ使います。".into());
        }
        fields.insert("peers".into(), json!(input));
        let common = self.shared == Shared::All;
        fields.insert("common".into(), json!(common));
        fields.insert("commonSupported".into(), json!(self.supported));
        detail.push(format!(
            "ほかの3人も同じ条件で比べると、{}です。",
            text.join("、")
        ));
        if let Some(group) = match self.shared {
            Shared::All => Some("4人全員"),
            Shared::WithSubject => Some("本人と「同方向」と記した2人"),
            Shared::Others => Some("本人以外の3人"),
            Shared::None => None,
        } {
            detail.push(format!(
                "平均の差が{}になったのは{group}です。",
                if self.shared_positive {
                    "プラス"
                } else {
                    "マイナス"
                }
            ));
        }
        if common && !self.supported {
            detail.push(
                "差の大きさなどは人によって異なり得るため、全員への提案の根拠にはしません。".into(),
            );
        }
        if !self.personal && !common {
            detail.push("本人特有の傾向とは判断しません。".into());
        }
    }
}
