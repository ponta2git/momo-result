//! Outcomes and margins are checks on results. They never vote for a driver.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Map, Value, json};

use super::{BAD, Condition, Record, Result, Snapshot, Target, shop};
use crate::stats::{median_f64, rate};

#[derive(Default)]
pub(super) struct Outcomes {
    matches: usize,
    wins: usize,
    seconds: usize,
    bottom: usize,
    events: BTreeSet<u32>,
}

impl Outcomes {
    pub(super) fn collect<'a>(rows: impl IntoIterator<Item = &'a Record<'a>>) -> Self {
        let mut total = Self::default();
        for row in rows {
            total.matches += 1;
            total.events.insert(row.game.event_index());
            match row.own.rank {
                1 => total.wins += 1,
                2 => total.seconds += 1,
                _ => total.bottom += 1,
            }
        }
        total
    }

    pub(super) const fn higher_win_and_bottom_rates(&self, than: &Self) -> bool {
        self.wins * than.matches > than.wins * self.matches
            && self.bottom * than.matches > than.bottom * self.matches
    }

    pub(super) fn input(&self) -> Value {
        let result = |count| json!([count, rate(count, self.matches)]);
        json!([
            self.matches,
            self.events.len(),
            result(self.wins),
            result(self.seconds),
            result(self.bottom)
        ])
    }

    pub(super) fn describe(&self, title: &str) -> String {
        let part = |n| {
            rate(n, self.matches).map_or_else(
                || "比較不能".to_owned(),
                |ratio| format!("{n}戦（{:.1}%）", ratio * 100.0),
            )
        };
        if self.matches == 0 {
            return format!("{title}は該当なしです。");
        }
        format!(
            "{title}{}戦・{}開催。優勝{}、2位{}、下位{}。",
            self.matches,
            self.events.len(),
            part(self.wins),
            part(self.seconds),
            part(self.bottom),
        )
    }
}

fn distribution(amounts: &[f64]) -> (Value, String) {
    let Some(middle) = median_f64(amounts) else {
        return (json!([0, null, null, null]), "該当なし".into());
    };
    let minimum = amounts.iter().copied().fold(f64::INFINITY, f64::min);
    let maximum = amounts.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    (
        json!([amounts.len(), middle, minimum, maximum]),
        format!(
            "{}戦で中央値{middle}万円（{minimum}～{maximum}万円）",
            amounts.len()
        ),
    )
}

struct Revenue {
    amounts: Vec<f64>,
    leaders: BTreeMap<String, usize>,
}

impl Revenue {
    fn highest(&self, alias: &str) -> usize {
        self.leaders
            .iter()
            .filter_map(|(people, n)| people.contains(alias).then_some(*n))
            .sum()
    }

    fn summary(&self) -> (Value, String) {
        let (amounts, text) = distribution(&self.amounts);
        (json!({"amounts":amounts,"leaders":self.leaders}), text)
    }
}

fn revenue(target: &Target, records: &[Record<'_>], win: bool) -> Result<Revenue> {
    let mut amounts = Vec::new();
    let mut leaders = BTreeMap::<String, usize>::new();
    for row in records.iter().filter(|r| r.positive == win) {
        let others = target
            .opponents()
            .map(|(alias, id, _)| Ok((alias, row.game.player(id)?.revenue_man_yen)))
            .collect::<Result<Vec<_>>>()?;
        let best = others.iter().map(|(_, amount)| *amount).max().ok_or(BAD)?;
        let ties = others
            .iter()
            .filter_map(|(alias, amount)| (*amount == best).then_some(*alias))
            .collect::<String>();
        *leaders.entry(ties).or_default() += 1;
        amounts.push(f64::from(row.own.revenue_man_yen) - f64::from(best));
    }
    Ok(Revenue { amounts, leaders })
}

fn assets(target: &Target, records: &[Record<'_>]) -> Result<(Value, String)> {
    let mut first = Vec::new();
    let mut second = Vec::new();
    for row in records {
        let mut players = target
            .names
            .keys()
            .map(|id| row.game.player(id))
            .collect::<Result<Vec<_>>>()?;
        players.sort_unstable_by_key(|p| p.rank);
        let [winner, runner_up, third, fourth] = players.as_slice() else {
            return Err(BAD);
        };
        let amounts = [winner, runner_up, third, fourth].map(|p| p.total_assets_man_yen);
        if !amounts.is_sorted_by(|left, right| left >= right) {
            continue;
        }
        let gap = |other: i32| f64::from(row.own.total_assets_man_yen) - f64::from(other);
        first.push(gap(if row.own.rank == 1 {
            runner_up.total_assets_man_yen
        } else {
            winner.total_assets_man_yen
        }));
        second.push(gap(if row.own.rank <= 2 {
            third.total_assets_man_yen
        } else {
            runner_up.total_assets_man_yen
        }));
    }
    let excluded = records.len() - first.len();
    let (lead, leader) = distribution(&first);
    let (podium, top_two) = distribution(&second);
    Ok((
        json!({"total":records.len(),"excluded":excluded,"lead":lead,"podium":podium}),
        format!(
            "総資産は結果の確認用です。記録順位と金額が矛盾する{excluded}戦を全{}戦から除き、首位境界との差は{leader}、入賞境界との差は{top_two}です。圏内では直下の人、圏外では圏内最下位の人の額を本人額から引きます。",
            records.len()
        ),
    ))
}

fn margins(
    target: &Target,
    eligible: &[Record<'_>],
    all: &[Record<'_>],
    names_shown: bool,
) -> Result<(Value, String)> {
    let first = revenue(target, eligible, true)?;
    let non_wins = revenue(target, eligible, false)?;
    let (wins, won) = first.summary();
    let (others, rest) = non_wins.summary();
    let leaders = if eligible.is_empty() {
        String::new()
    } else {
        let people = target
            .opponents()
            .map(|(alias, _, name)| {
                let prefix = if names_shown {
                    String::new()
                } else {
                    format!("{name} ")
                };
                format!(
                    "{prefix}{}戦／{}戦",
                    first.highest(alias),
                    non_wins.highest(alias)
                )
            })
            .collect::<Vec<_>>()
            .join("、");
        let order = if names_shown {
            "前に示した3人の順で"
        } else {
            ""
        };
        format!(
            "相手の最高額を記録した試合数（優勝時／非優勝時）は、{order}{people}です。同額の人は全員数えます。"
        )
    };
    let (asset, check) = assets(target, all)?;
    Ok((
        json!({"wins":wins,"nonWins":others,"assets":asset}),
        format!(
            "収益上位時の物件収益差（本人−他の3人の最高額）は、優勝時が{won}、非優勝時が{rest}です。{leaders}\n{check}"
        ),
    ))
}

pub(super) struct Baseline<'a> {
    all: Vec<Record<'a>>,
    summary: Outcomes,
    shop: Value,
    shop_text: String,
}

impl<'a> Baseline<'a> {
    pub(super) fn new(target: &Target, snapshot: Snapshot<'a>) -> Result<Self> {
        let all = Condition::All.records(snapshot.contexts, &target.subject, None, None)?;
        let summary = Outcomes::collect(&all);
        let (shop, shop_text) = shop::checks(&all, target, snapshot.aggregate)?;
        Ok(Self {
            all,
            summary,
            shop,
            shop_text,
        })
    }

    pub(super) fn describe(
        &self,
        condition: Condition,
        records: &[Record<'_>],
        fields: &mut Map<String, Value>,
    ) -> Vec<String> {
        if matches!(condition, Condition::All | Condition::Order(None)) {
            return vec![self.summary.describe("選択範囲全体")];
        }
        let mut detail = vec![self.summary.describe("選択範囲全体（該当分を含む）")];
        if let Some(limit) = condition.threshold() {
            fields.insert("threshold".into(), json!(limit));
            detail.push(format!("本人の下位四分位は{limit}万円です。"));
        }
        let subset = Outcomes::collect(records);
        detail.push(subset.describe("該当"));
        fields.insert("outcomes".into(), subset.input());
        // Inputs are in canonical order, so the complement takes one pass.
        let mut matches = records.iter().peekable();
        let outside = Outcomes::collect(self.all.iter().filter(|record| {
            matches
                .next_if(|item| item.game.match_index() == record.game.match_index())
                .is_none()
        }));
        fields.insert("outside".into(), outside.input());
        detail.push(outside.describe("条件外"));
        if subset.higher_win_and_bottom_rates(&outside) {
            detail.push("条件外より優勝率も下位率も高く、優勝を狙う場合と下位を避ける場合で見方が変わります。".into());
        }
        detail
    }

    pub(super) fn append(
        &self,
        id: &str,
        target: &Target,
        records: &[Record<'_>],
        fields: &mut Map<String, Value>,
        detail: &mut Vec<String>,
    ) -> Result<()> {
        if id == "H1" {
            let (money, sentence) =
                margins(target, records, &self.all, fields.contains_key("peers"))?;
            fields.insert("money".into(), money);
            detail.push(sentence);
        }
        if id == "P-S" {
            fields.insert("outcomes".into(), self.summary.input());
        }
        if matches!(id, "P-S" | "N-S") {
            fields.insert("shop".into(), self.shop.clone());
            detail.push(self.shop_text.clone());
        }
        Ok(())
    }
}
