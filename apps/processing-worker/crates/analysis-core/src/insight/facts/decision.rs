//! Assessment is separate from topic order. Only a positive and reproducible
//! difference may support a proposal. A negative finding is still a finding.
use serde_json::{Map, Value, json};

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
    Attribution,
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
        if candidate.opponent.is_some() && measured.dominance_lost() {
            return Self::Attribution;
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
            Self::Attribution => "attribution",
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
            | Self::Attribution => EvidenceUse::Context,
        }
    }

    pub(super) const fn reason(self) -> &'static str {
        match self {
            Self::Undefined => "平均順位が最も悪い番手を一つに決められません。",
            Self::Missing => "両方の群がそろわず、差を比べられません。",
            Self::Tied => "比較した両群で平均に差がありません。",
            Self::Small => "片方の群の試合が少ないため、参考にとどめます。",
            Self::Excluded => {
                "標準の選定で、この条件を独立した提案の根拠にできる指標が残りませんでした。"
            }
            Self::Reversed => "成績が良い側で想定と逆の差があり、提案の根拠には使いません。",
            Self::Weak => "差が小さいか値の重なりが大きいため、参考にとどめます。",
            Self::Opponent => {
                "本人側の変化幅が相手側を上回らず、本人の行動には結び付けられません。"
            }
            Self::NoEvent => "同じ開催内に両方の群がそろった例がなく、差の向きを確かめられません。",
            Self::Within => "同一開催内で比べると、正の差が出た開催が逆向きの開催を上回りません。",
            Self::Omit => "開催を一つずつ除くと、比較の成立と差の向きが安定していません。",
            Self::Slice(_) => {
                "十分な件数がある内訳で向きが逆転するため、全体の差を提案に使いません。"
            }
            Self::Attribution => {
                "内訳によっては本人側の変化幅が相手以下のため、本人側が一貫して大きいとは言えません。"
            }
            Self::Action => "選択範囲で確認した差を、次戦で試す手掛かりにします。",
        }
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
        let groups = if c.id == "H1" {
            "優勝と非優勝"
        } else {
            "入賞と下位"
        };
        if let Self::Slice(axis) = self {
            let comparison = if c.opponent.is_some() {
                format!(
                    "{}より上位の試合と下位の試合で、相手との{metric}の差",
                    c.label
                )
            } else {
                format!("{topic}で、{groups}の{metric}の差")
            };
            return format!(
                "{comparison}を比べると、{}では全体と逆の傾向でした。ひとまとめにして手を決めるのは見送ります。",
                axis.label()
            );
        }
        if c.opponent.is_some() {
            let subject = format!("{}より上位の試合と下位の試合", c.label);
            if self == Self::Tied {
                return format!("{subject}で、相手との{metric}の差は同じでした。");
            }
            if self == Self::Missing {
                return format!(
                    "{subject}の両方がそろわず、本人と相手の{metric}の差を比べられません。"
                );
            }
            if self == Self::Reversed {
                return format!(
                    "{subject}を比べると、上位のときのほうが{metric}で相手との差が本人に不利な向きに動きました。この差から手を勧めるのは見送ります。"
                );
            }
            if self == Self::Opponent
                && measured
                    .and_then(|m| m.all.delta())
                    .is_some_and(Delta::unchanged)
            {
                return format!(
                    "{subject}で、本人の{metric}は同じでした。変わったのは相手の平均だけです。"
                );
            }
            return format!(
                "{subject}に分け、本人と相手の{metric}の差を比べました。{}",
                self.reason()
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
        let caveat = if measured.is_some_and(|m| {
            m.first_reversal(true).is_some() && m.all.delta().is_some_and(Delta::positive)
        }) {
            "少数ながら逆向きの内訳もあります。"
        } else {
            ""
        };
        if self != Self::Action {
            return format!("{}{caveat}", self.hold(c, topic, measured));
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
                "選択範囲全体で{}より上位の試合と下位の試合を比べると、上位のときのほうが本人の{change}。相手との差も、下位の試合に比べて本人に有利な方向へ動きました。",
                c.label
            )
        } else if c.id == "H1" {
            format!("{topic}では、優勝したときのほうがそれ以外のときより{change}。")
        } else {
            format!("{topic}では、入賞したときのほうが下位のときより{change}。")
        };
        if peers.personal {
            statement.push_str("この期間、ほかの3人にはこの向きの差が見られませんでした。");
        } else if peers.supported {
            statement.push_str("同じ向きの差が4人全員にありました。");
        }
        statement.push_str(caveat);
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
        detail.push(format!("同じ条件・群順での差は{}です。", text.join("、")));
        if let Some(group) = match self.shared {
            Shared::All => Some("4人全員"),
            Shared::WithSubject => Some("本人と「同方向」と記した2人"),
            Shared::Others => Some("本人以外の3人"),
            Shared::None => None,
        } {
            detail.push(format!(
                "{}の向きが共通するのは{group}です。",
                if self.shared_positive { "正" } else { "負" }
            ));
        }
        if common && !self.supported {
            detail.push("一致しているのは差の向きです。全員への提案の根拠にはしません。".into());
        }
        if !self.personal && !common {
            detail.push("本人特有の傾向とは判断しません。".into());
        }
    }
}
