use std::collections::HashSet;

use serde::Deserialize;
use serde_json::Value;

use super::{
    Links, NEW_PART_LIMIT, RenderError, RenderMode, STORED_PART_LIMIT,
    chunks::{Chunks, Text},
    timestamp, valid_date,
    wire::{Uint, decimal, id, nullable},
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

    fn text(self) -> String {
        let count = self.match_count.0;
        self.average_rank.map_or_else(
            || format!("対象なし（{count}試合）"),
            |v| format!("{}位（{count}試合）", fixed_two(v)),
        )
    }
}

/// ECMAScript toFixed(2) chooses the larger decimal on exact ties. A rounded intermediate
/// product such as 2.675 * 100 would manufacture extra ties; `mul_add` keeps the exact residual.
fn fixed_two(value: f64) -> String {
    let floor = (value * 100.0).floor();
    let cents = if value.mul_add(100.0, -floor) >= 0.5 {
        floor + 1.0
    } else {
        floor
    };
    format!("{:.2}", cents / 100.0)
}

impl Rank<'_> {
    fn label(&self) -> Result<String, RenderError> {
        let zero_delta = self.delta == Some(0.0);
        if !id(self.member_id)
            || !self.after.valid()
            || self.before.is_some_and(|s| !s.valid())
            || self.delta.is_some_and(|n| !(-3.0..=3.0).contains(&n))
        {
            return Err(RenderError::InvalidPayload);
        }
        let label = match self.comparison {
            Comparison::Comparable
                if self.before.is_some_and(|s| s.match_count.0 > 0)
                    && self.after.match_count.0 > 0 =>
            {
                let delta = self.delta.ok_or(RenderError::InvalidPayload)?;
                if zero_delta {
                    return Ok("差分 0.00（維持）".into());
                }
                let magnitude = fixed_two(delta.abs());
                let amount = if magnitude == "0.00" {
                    "0.01未満"
                } else {
                    &magnitude
                };
                return Ok(if delta < 0.0 {
                    format!("差分 -{amount}（改善）")
                } else {
                    format!("差分 +{amount}（後退）")
                });
            }
            Comparison::Initial if self.before.is_none() && self.delta.is_none() => "初回",
            Comparison::Empty if self.delta.is_none() => "対象なし",
            Comparison::Incomparable if self.delta.is_none() => "比較不可",
            Comparison::Reused
                if self.before == Some(self.after)
                    && (zero_delta || self.after.match_count.0 == 0) =>
            {
                "再利用（比較の更新なし）"
            }
            Comparison::Comparable
            | Comparison::Initial
            | Comparison::Empty
            | Comparison::Incomparable
            | Comparison::Reused => return Err(RenderError::InvalidPayload),
        };
        Ok(label.into())
    }
}

fn check_text(value: &str, cap: usize, mode: RenderMode) -> Result<(), RenderError> {
    if mode == RenderMode::New && value.chars().nth(cap).is_some() {
        Err(RenderError::TooLarge)
    } else {
        Ok(())
    }
}

fn ranks<'a>(
    out: &mut Text<'a>,
    values: &[Rank<'a>; 4],
    mode: RenderMode,
) -> Result<(), RenderError> {
    let mut members = HashSet::with_capacity(4);
    for rank in values {
        if !members.is_empty() {
            out.plain("\n");
        }
        if !members.insert(rank.member_id) {
            return Err(RenderError::InvalidPayload);
        }
        check_text(rank.display_name, 32, mode)?;
        out.escaped(rank.display_name);
        let before = rank
            .before
            .map_or_else(|| "前回なし".to_owned(), Sample::text);
        out.plain(format!(
            ": {before} → {} / {}",
            rank.after.text(),
            rank.label()?
        ));
    }
    Ok(())
}

impl<'a> ListedMatch<'a> {
    fn append(
        &mut self,
        out: &mut Text<'a>,
        links: &Links,
        mode: RenderMode,
    ) -> Result<(), RenderError> {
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
        check_text(self.map_name, 256, mode)?;
        check_text(self.season_name, 256, mode)?;
        check_text(self.owner_name, 32, mode)?;
        out.plain(format!(
            "開催日: {} / 第{}試合\nプレイ日時: {}\nマップ: ",
            self.held_date_iso,
            self.match_no_in_event.0,
            timestamp(self.played_at)?
        ));
        out.escaped(self.map_name);
        out.plain(" / シーズン: ");
        out.escaped(self.season_name);
        out.plain("\nオーナー: ");
        out.escaped(self.owner_name);
        self.players.sort_unstable_by_key(|p| p.rank.0);
        let mut members = HashSet::with_capacity(4);
        for (rank, p) in (1..=4).zip(&self.players) {
            if p.rank.0 != rank || !id(p.member_id) || !members.insert(p.member_id) {
                return Err(RenderError::InvalidPayload);
            }
            check_text(p.display_name, 32, mode)?;
            out.plain(format!("\n{rank}位 "));
            out.escaped(p.display_name);
            out.plain(format!(" / 銀次 {}回", p.ginji_count.0));
        }
        out.plain(format!("\nこの試合の銀次合計: {}回", self.ginji_total.0));
        if let Some(note) = self.note {
            check_text(note, 150, mode)?;
            out.plain("\nメモ:\n");
            out.escaped(note);
        }
        out.plain(format!(
            "\n試合を確認: {}",
            links.path("matches", self.match_id)?
        ));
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
        for (key, cap) in [("matches", 50), ("seasons", 16)] {
            if data
                .get(key)
                .and_then(Value::as_array)
                .is_some_and(|a| a.len() > cap)
            {
                return Err(RenderError::TooLarge);
            }
        }
    }
    let mut data = Snapshot::deserialize(data).map_err(|_error| RenderError::InvalidPayload)?;
    if !id(data.game_title_id)
        || !data.current_analysis.valid()
        || data.previous_analysis.as_ref().is_some_and(|x| !x.valid())
        || (data.disposition == Disposition::Reused
            && data.previous_analysis.as_ref() != Some(&data.current_analysis))
    {
        return Err(RenderError::InvalidPayload);
    }
    check_text(data.game_title_name, 256, mode)?;
    let mut out = Text::default();
    out.plain(match data.disposition {
        Disposition::Published => "分析完了",
        Disposition::Reused => "分析完了（既存分析を再利用）",
    });
    out.plain("\n作品: ");
    out.escaped(data.game_title_name);
    out.plain(format!("\n通知の基準日時: {occurred}\n本文はこの時点の結果です。分析のリンク先には最新の結果を表示します。\n\n作品通算（全マップ）: 前回成功分析 → 今回\n"));
    ranks(&mut out, &data.overall, mode)?;
    out.plain("\n\n");
    let mut season_ids = HashSet::new();
    for season in &data.seasons {
        if !id(season.season_id) || !season_ids.insert(season.season_id) {
            return Err(RenderError::InvalidPayload);
        }
        check_text(season.season_name, 256, mode)?;
        out.plain("シーズン通算（全マップ）: ");
        out.escaped(season.season_name);
        out.plain("\n");
        ranks(&mut out, &season.ranks, mode)?;
        out.plain("\n\n");
    }
    let count = data.matches.len();
    if count == 0 {
        out.plain("追加・変更試合: なし");
    } else {
        out.plain(format!("追加・変更試合: {count}試合"));
        if data.matches.iter().all(|m| m.ginji_total.0 == 0) {
            out.plain("\n今回の対象試合は銀次なし（全員0回）");
        }
    }
    let mut match_ids = HashSet::new();
    for (index, game) in data.matches.iter_mut().enumerate() {
        if !match_ids.insert(game.match_id) {
            return Err(RenderError::InvalidPayload);
        }
        out.plain(format!("\n\n掲載試合 {}/{count}\n", index + 1));
        game.append(&mut out, links, mode)?;
    }
    out.plain(format!(
        "\n\n最新の分析を確認: {}",
        links.series(data.game_title_id)?
    ));
    out.finish(match mode {
        RenderMode::New => NEW_PART_LIMIT,
        RenderMode::Stored => STORED_PART_LIMIT,
    })
}
