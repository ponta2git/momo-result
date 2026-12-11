//! The retained analysis Discord message, including headings for resumed multipart posts.

use std::collections::HashSet;

use super::{Comparison, Disposition, ListedMatch, Rank, Sample, Snapshot, check_text};
use crate::{
    payload_limits::analysis::{
        MAXIMUM_DISPLAY_NAME_CODE_POINTS, MAXIMUM_NAME_CODE_POINTS, MAXIMUM_NOTE_CODE_POINTS,
    },
    render::{
        Links, NEW_PART_LIMIT, RenderError, RenderMode, STORED_PART_LIMIT,
        chunks::{Chunks, Text},
        timestamp,
        wire::id,
    },
};

pub(in crate::render) const RENDERER_VERSION: i32 = 1;
const TITLE: &str = "分析完了";
/// Season label frozen into a new analysis snapshot when the season has been deleted.
pub const DELETED_SEASON_NAME: &str = "削除済みシーズン";

pub(in crate::render) fn part_heading(number: usize, total: usize) -> String {
    let continuation = if number == 1 { "" } else { "（続き）" };
    format!("{TITLE} {number}/{total}{continuation}\n")
}

pub(super) fn render<'a>(
    mut data: Snapshot<'a>,
    occurred: &str,
    links: &Links,
    mode: RenderMode,
) -> Result<Chunks<'a>, RenderError> {
    let mut out = Text::default();
    out.plain(TITLE);
    if data.disposition == Disposition::Reused {
        out.plain("（既存分析を再利用）");
    }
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
        check_text(season.season_name, MAXIMUM_NAME_CODE_POINTS, mode)?;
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
        append_match(game, &mut out, links, mode)?;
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

fn append_match<'a>(
    game: &mut ListedMatch<'a>,
    out: &mut Text<'a>,
    links: &Links,
    mode: RenderMode,
) -> Result<(), RenderError> {
    game.validate_context(mode)?;
    out.plain(format!(
        "開催日: {} / 第{}試合\nプレイ日時: {}\nマップ: ",
        game.held_date_iso,
        game.match_no_in_event.0,
        timestamp(game.played_at)?
    ));
    out.escaped(game.map_name);
    out.plain(" / シーズン: ");
    out.escaped(game.season_name);
    out.plain("\nオーナー: ");
    out.escaped(game.owner_name);
    game.players.sort_unstable_by_key(|p| p.rank.0);
    let mut members = HashSet::with_capacity(4);
    for (rank, p) in (1..=4).zip(&game.players) {
        if p.rank.0 != rank || !id(p.member_id) || !members.insert(p.member_id) {
            return Err(RenderError::InvalidPayload);
        }
        check_text(p.display_name, MAXIMUM_DISPLAY_NAME_CODE_POINTS, mode)?;
        out.plain(format!("\n{rank}位 "));
        out.escaped(p.display_name);
        out.plain(format!(" / 銀次 {}回", p.ginji_count.0));
    }
    out.plain(format!("\nこの試合の銀次合計: {}回", game.ginji_total.0));
    if let Some(note) = game.note {
        check_text(note, MAXIMUM_NOTE_CODE_POINTS, mode)?;
        out.plain("\nメモ:\n");
        out.escaped(note);
    }
    out.plain(format!(
        "\n試合を確認: {}",
        links.path("matches", game.match_id)?
    ));
    Ok(())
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
        check_text(rank.display_name, MAXIMUM_DISPLAY_NAME_CODE_POINTS, mode)?;
        out.escaped(rank.display_name);
        let before = rank
            .before
            .map_or_else(|| "前回なし".to_owned(), sample_text);
        out.plain(format!(
            ": {before} → {} / {}",
            sample_text(rank.after),
            rank_label(rank)?
        ));
    }
    Ok(())
}

fn rank_label(rank: &Rank<'_>) -> Result<String, RenderError> {
    let zero_delta = rank.delta == Some(0.0);
    rank.validate_samples()?;
    let label = match rank.comparison {
        Comparison::Comparable
            if rank.before.is_some_and(|s| s.match_count.0 > 0) && rank.after.match_count.0 > 0 =>
        {
            let delta = rank.delta.ok_or(RenderError::InvalidPayload)?;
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
        Comparison::Initial if rank.before.is_none() && rank.delta.is_none() => "初回",
        Comparison::Empty if rank.delta.is_none() => "対象なし",
        Comparison::Incomparable if rank.delta.is_none() => "比較不可",
        Comparison::Reused
            if rank.before == Some(rank.after) && (zero_delta || rank.after.match_count.0 == 0) =>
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

fn sample_text(sample: Sample) -> String {
    let count = sample.match_count.0;
    sample.average_rank.map_or_else(
        || format!("対象なし（{count}試合）"),
        |v| format!("{}位（{count}試合）", fixed_two(v)),
    )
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
