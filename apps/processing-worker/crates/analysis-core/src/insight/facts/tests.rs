#![expect(
    clippy::panic_in_result_fn,
    reason = "propagate invalid fixture setup separately from assertions on the observed reading"
)]

use crate::model::{AnalysisInput, IncidentCounts, PlayerMatchInput};

mod g7;

/// A balanced schedule. Each player rotates through the ranks and turns,
/// with the two maps exchanged after the first four events.
pub(in crate::insight) fn fixture(events: i32, games: i32) -> AnalysisInput {
    let player_matches = (0..events)
        .flat_map(|e| {
            (0..games).flat_map(move |g| {
                (0..4).map(move |p| {
                    let rank = 1 + ((p + g + e) % 4);
                    let map = if (g + e / 4) % 2 == 0 { "east" } else { "west" };
                    PlayerMatchInput {
                        match_id: format!("match-{e}-{g}"),
                        match_revision: 1,
                        played_at: format!("2026-01-{:02}T00:00:00.000000Z", e + 1),
                        held_event_id: format!("event-{e}"),
                        match_no_in_event: g + 1,
                        season_master_id: "season-0".into(),
                        map_master_id: map.into(),
                        owner_member_id: "member-0".into(),
                        member_id: format!("member-{p}"),
                        play_order: 1 + ((p + g + 2 * e) % 4),
                        rank,
                        total_assets_man_yen: 1000 - rank * 100,
                        revenue_man_yen: 100,
                        incidents: IncidentCounts::default(),
                    }
                })
            })
        })
        .collect();
    AnalysisInput {
        game_title_id: "title".into(),
        input_revision: 7,
        player_matches,
    }
}

use crate::insight::{EvidenceUse, HoldPriority, Prepared, Source, audit::synthetic};
use serde_json::{Value, json};

type Test<T = ()> = Result<T, Box<dyn std::error::Error>>;
const NAMES: [&str; 4] = ["甲", "乙", "丙", "丁"];

fn player(input: &AnalysisInput, index: usize) -> Test<Prepared> {
    synthetic(input, &format!("member-{index}"), NAMES)
}

fn source<'a>(p: &'a Prepared, key: &str) -> Test<&'a Source> {
    p.sources.get(key).ok_or_else(|| "missing source".into())
}

fn comparison_text(fact: &Source) -> Test<(&str, &str)> {
    fact.citation
        .get("comparison")
        .and_then(Value::as_str)
        .and_then(|text| text.split_once("\n\n"))
        .ok_or_else(|| "missing comparison or disclosure boundary".into())
}

// These tests observe the worker's final permission and validated reading.
// A hold can cite a non-actionable result, but never turn it into a proposal.
fn assert_permission(p: &Prepared, id: &str, allowed: bool) -> Test {
    let evidence = source(p, id)?;
    assert_eq!(
        evidence.usage == EvidenceUse::Action,
        allowed,
        "unexpected eligibility for {id}"
    );
    assert_eq!(evidence.input.get("use"), Some(&json!(allowed)));
    match p.validate(
        p.binding(),
        &json!({"ref":p.first_choice(id),"presentation":"single"}),
    ) {
        Ok(reading) => {
            let status = if allowed { "proposal" } else { "hold" };
            assert_eq!(reading.answer.get("status"), Some(&json!(status)));
            assert_eq!(reading.citations, vec![evidence.citation.clone()]);
            if allowed {
                assert!(
                    reading
                        .answer
                        .get("observation")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.starts_with(&evidence.statement))
                );
            }
        }
        Err(error) => {
            assert!(
                !allowed,
                "eligible reference {id} failed validation: {error:?}"
            );
            assert_eq!(error.code, "insufficient_evidence");
        }
    }
    Ok(())
}

fn schedule(only: Option<&str>) -> AnalysisInput {
    let mut data = fixture(8, 4);
    for row in &mut data.player_matches {
        row.incidents.card_shop =
            i32::from(row.rank <= 2 && only.is_none_or(|id| id == row.member_id));
    }
    data
}

fn swap_first_two(data: &mut AnalysisInput) {
    for row in &mut data.player_matches {
        row.member_id = match row.member_id.as_str() {
            "member-0" => "member-1".into(),
            "member-1" => "member-0".into(),
            _ => continue,
        };
    }
    for row in &mut data.player_matches {
        row.owner_member_id = "member-1".into();
    }
}

#[test]
fn s1_common_direction_and_specificity_follow_the_record() -> Test {
    let common = schedule(None);
    let selected = player(&common, 0)?;
    let shop = source(&selected, "P-S")?;
    assert_eq!(shop.input.get("contrast"), Some(&json!(1.0)));
    assert_eq!(
        shop.input.get("peers"),
        Some(&json!([[16, 16, 1.0], [16, 16, 1.0], [16, 16, 1.0]]))
    );
    assert_eq!(shop.input.get("common"), Some(&json!(true)));
    assert_eq!(shop.input.get("commonSupported"), Some(&json!(true)));
    assert!(shop.statement.contains("4人全員"));
    assert_eq!(shop.input.get("personal"), Some(&json!(false)));
    assert_permission(&selected, "P-S", true)?;

    let mut data = schedule(Some("member-0"));
    for owner in [0, 1] {
        if owner == 1 {
            swap_first_two(&mut data);
        }
        for index in 0..4 {
            let selection = player(&data, index)?;
            let own = source(&selection, "P-S")?;
            let has_effect = index == owner;
            let expected = if has_effect { 1.0 } else { 0.0 };
            assert_eq!(own.input.get("contrast"), Some(&json!(expected)));
            assert_eq!(own.input.get("personal"), Some(&json!(has_effect)));
            assert_eq!(own.input.get("common"), Some(&json!(false)));
            if !has_effect {
                assert!(own.statement.contains("入賞と下位"));
                assert!(
                    own.statement
                        .contains("カード売り場への平均停車回数に差がありません")
                );
            }
            assert_permission(&selection, "P-S", has_effect)?;
        }
    }
    Ok(())
}

// Rank ahead/behind every opponent. Other players each keep a distinct rank
// and play order; assets follow the recorded ranks unless explicitly varied.
fn paired(
    events: i32,
    games: i32,
    mut edit: impl FnMut(i32, i32, &mut PlayerMatchInput) -> bool,
) -> AnalysisInput {
    let mut data = fixture(events, games);
    for (number, match_rows) in (0..).zip(data.player_matches.as_chunks_mut::<4>().0.iter_mut()) {
        for (p, row) in (0..4).zip(match_rows) {
            let upper = edit(number / games, number % games, row);
            row.rank = match (p, upper) {
                (0, true) | (3, false) => 1,
                (0, false) | (3, true) => 4,
                (1, _) => 2,
                _ => 3,
            };
            row.play_order = p + 1;
            row.total_assets_man_yen = 1000 - row.rank * 100;
        }
    }
    data
}

#[test]
fn s2_removing_any_event_preserves_the_pooled_gap_but_each_map_reverses() -> Test {
    for copies in [1, 3] {
        let data = paired(5 * copies, 4, |event, game, row| {
            let east = game < 2;
            row.map_master_id = if east { "east".into() } else { "west".into() };
            let usual = event % 5 != 4;
            if row.member_id == "member-0" {
                row.incidents.card_shop = match (east, usual) {
                    (true, true) => 3,
                    (false, true) => 1,
                    (true, false) => 4,
                    (false, false) => 0,
                };
            }
            east == usual
        });
        let selected = player(&data, 0)?;
        for id in ["X-S", "Y-S", "Z-S"] {
            let fact = source(&selected, id)?;
            assert_eq!(fact.input.get("contrast"), Some(&json!(0.8)));
            assert_eq!(fact.input.get("omit"), Some(&json!([5 * copies, 0, 0, 0])));
            let interval = if copies == 1 {
                [0.5, 2.0]
            } else {
                [5.0 / 7.0, 8.0 / 7.0]
            };
            assert_eq!(fact.input.get("omitRange"), Some(&json!(interval)));
            for path in ["/slices/0/3", "/slices/1/3"] {
                assert_eq!(fact.input.pointer(path), Some(&json!(-1.0)));
            }
            if copies == 1 {
                assert_eq!(fact.input.pointer("/axes/0/3"), Some(&json!(2)));
                assert_eq!(fact.input.get("reason"), Some(&json!("weak")));
                let (_, detail) = comparison_text(fact)?;
                assert!(detail.contains("試合数の少ない東日本"));
                assert!(!fact.statement.contains("逆"));
            } else {
                assert_eq!(fact.input.get("reason"), Some(&json!("slice")));
                assert_eq!(fact.usage, EvidenceUse::Hold(HoldPriority::Reversal));
                let first = selected
                    .request()
                    .input
                    .pointer("/priority/0")
                    .and_then(Value::as_array)
                    .ok_or("missing priorities")?;
                assert!(
                    first.contains(&json!(id)),
                    "reversal must be in the first hold group"
                );
                let (all, east) = fact.statement.split_once("東日本").ok_or("missing area")?;
                assert!(all.contains("本人は多め") && east.contains("本人は少なめ"));
                assert!(all.contains("相手は同じ") && east.contains("相手は同じ"));
                assert_eq!(fact.input.pointer("/axes/0/2"), Some(&json!(2)));
                assert_permission(&selected, id, false)?;
            }
        }
    }
    Ok(())
}

#[test]
fn s3_opponent_change_missing_group_reference_and_tie_are_different() -> Test {
    for (upper, tie, reason) in [
        (6, false, "opponent"),
        (0, false, "missing"),
        (1, false, "small"),
        (2, false, "small"),
        (6, true, "tied"),
    ] {
        let data = paired(3, 4, |event, game, row| {
            // The middle event straddles the cut when there are six ahead.
            let ahead = event * 4 + game < upper;
            row.incidents.destination = if row.member_id == "member-1" && !tie {
                if ahead { 0 } else { 2 }
            } else {
                1
            };
            // Fewer arrivals and more minus stops have the very same
            // oriented score. The raw observations must still differ.
            row.incidents.minus_station = 2 - row.incidents.destination;
            ahead
        });
        let selection = player(&data, 0)?;
        let arrival = source(&selection, "X-D")?;
        assert_eq!(arrival.input.get("reason"), Some(&json!(reason)));
        let rank = if upper == 0 {
            HoldPriority::Unmeasured
        } else {
            HoldPriority::Measured
        };
        assert_eq!(arrival.usage, EvidenceUse::Hold(rank));
        assert_permission(&selection, "X-D", false)?;
        let (summary, detail) = comparison_text(arrival)?;
        assert_eq!(summary.contains("平均差を比較できません"), upper == 0);
        assert_eq!(summary.contains("上位の平均は"), upper != 0);
        assert_eq!(summary.contains("平均差は同じ"), tie);
        assert!(!detail.contains("上位の平均は"));
        if reason == "opponent" {
            assert_eq!(arrival.input.get("contrast"), Some(&json!(2.0)));
            assert_eq!(arrival.input.get("parts"), Some(&json!([0.0, -2.0])));
            assert_eq!(arrival.input.get("within"), Some(&json!([1, 0, 0, 2])));
            assert!(arrival.statement.contains("本人は同じ、相手は少なめ"));
            assert!(summary.contains("本人が1.00回、相手が0.00回"));
            assert!(summary.contains("本人が1.00回、相手が2.00回"));
            assert!(!detail.contains("本人が1.00回"));
            let minus = source(&selection, "X-M")?;
            assert_eq!(minus.input.get("parts"), arrival.input.get("parts"));
            assert!(minus.statement.contains("本人は同じ、相手は多め"));
        }
    }
    Ok(())
}

fn revenue_order(row: &mut PlayerMatchInput, [own, other, third, fourth]: [i32; 4]) {
    let rank = match row.member_id.as_str() {
        "member-0" => own,
        "member-1" => other,
        "member-2" => third,
        _ => fourth,
    };
    row.revenue_man_yen = 500 - 100 * rank;
}

#[test]
fn identical_rank_gaps_show_different_people_moving_before_the_disclosure() -> Test {
    // The two chart bars and both sample sizes are identical. Only one
    // comparison supports a move by the subject.
    for (other_moves_more, expected, parts, eligibility) in [
        (
            false,
            ["本人が1.00位、相手が2.00位", "本人が3.00位、相手が2.00位"],
            [2.0, 0.0],
            "action",
        ),
        (
            true,
            ["本人が3.00位、相手が4.00位", "本人が2.00位、相手が1.00位"],
            [-1.0, -3.0],
            "opponent",
        ),
    ] {
        let data = paired(3, 2, |_, game, row| {
            let ahead = game == 0;
            let order = match (other_moves_more, ahead) {
                (false, true) => [1, 2, 3, 4],
                (false, false) => [3, 2, 1, 4],
                (true, true) => [3, 4, 1, 2],
                (true, false) => [2, 1, 3, 4],
            };
            revenue_order(row, order);
            ahead
        });
        let prepared = player(&data, 0)?;
        let fact = source(&prepared, "X-R")?;
        assert_eq!(fact.citation.pointer("/groups/0/mean"), Some(&json!(1.0)));
        assert_eq!(fact.citation.pointer("/groups/1/mean"), Some(&json!(-1.0)));
        assert_eq!(fact.input.get("parts"), Some(&json!(parts)));
        assert_eq!(fact.input.get("reason"), Some(&json!(eligibility)));
        let (summary, details) = comparison_text(fact)?;
        for line in expected {
            assert!(summary.contains(line) && !details.contains(line));
        }
        assert_permission(&prepared, "X-R", !other_moves_more)?;
    }
    Ok(())
}

#[test]
fn a_proposal_names_the_exception_even_when_the_slice_is_small() -> Test {
    let data = paired(4, 2, |event, game, row| {
        row.map_master_id = if event == 0 { "east" } else { "west" }.into();
        if row.member_id == "member-0" {
            row.incidents.card_shop = if event == 0 { game } else { 2 * (1 - game) };
        }
        game == 0
    });
    let prepared = player(&data, 0)?;
    let fact = source(&prepared, "X-S")?;
    assert_permission(&prepared, "X-S", true)?;
    let (pooled, east) = fact
        .statement
        .split_once("試合数の少ない東日本")
        .ok_or("small exception")?;
    assert!(pooled.contains("平均差も上位") && east.contains("平均差は下位"));
    Ok(())
}

#[test]
fn a_small_reversal_of_the_gap_is_not_a_reversal_of_the_subject() -> Test {
    let data = paired(4, 2, |event, game, row| {
        row.map_master_id = if event == 0 { "east" } else { "west" }.into();
        row.incidents.card_shop = match (row.member_id.as_str(), event, game) {
            ("member-0", _, 1) | ("member-1", 0, 0) => 1,
            ("member-1", 1, 1) => 5,
            ("member-1", 2 | 3, 1) => 4,
            _ => 0,
        };
        game == 0
    });
    let prepared = player(&data, 0)?;
    let fact = source(&prepared, "X-S")?;
    assert_eq!(fact.input.get("reason"), Some(&json!("opponent")));
    assert_eq!(fact.input.get("parts"), Some(&json!([-1.0, -3.0])));
    assert_eq!(fact.input.pointer("/slices/0/4"), Some(&json!([-1.0, 1.0])));
    assert_eq!(fact.citation.pointer("/groups/0/mean"), Some(&json!(-0.25)));
    assert_eq!(fact.citation.pointer("/groups/1/mean"), Some(&json!(-2.25)));
    let (summary, detail) = comparison_text(fact)?;
    assert!(summary.contains("ゼロに近い") && !detail.contains("ゼロに近い"));
    assert!(fact.statement.contains("本人は少なめ、相手は少なめ"));
    assert!(!fact.statement.contains("逆"));
    let (all, east) = detail
        .split_once("試合数の少ない東日本")
        .ok_or("small exception")?;
    assert!(all.contains("平均差") && all.contains("全体では上位"));
    assert!(east.starts_with("では下位"));
    Ok(())
}

#[test]
fn small_holds_keep_a_reversal_relative_to_the_actual_pooled_result() -> Test {
    for reverse in [false, true] {
        let data = paired(1, 4, |_, game, row| {
            row.map_master_id = if game < 2 { "east" } else { "west" }.into();
            let stops = match game {
                1 => 1,
                2 => 3,
                _ => 0,
            };
            if row.member_id == "member-0" {
                row.incidents.card_shop = if reverse { 3 - stops } else { stops };
            }
            game % 2 == 0
        });
        let prepared = player(&data, 0)?;
        for id in ["X-S", "P-S"] {
            let fact = source(&prepared, id)?;
            let expected = if reverse { -1.0 } else { 1.0 };
            assert_eq!(fact.input.get("reason"), Some(&json!("small")));
            assert_eq!(fact.input.get("contrast"), Some(&json!(expected)));
            assert!(!fact.statement.contains("逆"));
            let (_, detail) = comparison_text(fact)?;
            let (overall, local) = detail
                .split_once("試合数の少ない東日本")
                .ok_or("small reversal")?;
            if id == "X-S" {
                let (pooled, east) = if reverse {
                    ("下位", "上位")
                } else {
                    ("上位", "下位")
                };
                assert!(overall.ends_with(&format!("全体では{pooled}の試合、")));
                assert!(local.starts_with(&format!("では{east}の試合")));
                // The other player's value is zero in every match.
                // Swapping the sign must also swap support and counter.
                for (kind, increasing) in [("support", !reverse), ("counter", reverse)] {
                    let pair = fact
                        .citation
                        .get("examples")
                        .and_then(Value::as_array)
                        .ok_or("paired examples")?
                        .iter()
                        .filter(|e| e.get("kind").is_some_and(|k| k == kind))
                        .filter_map(|e| e.get("value").and_then(Value::as_f64))
                        .collect::<Vec<_>>();
                    let [ahead, behind] = pair.as_slice() else {
                        return Err("expected two examples".into());
                    };
                    assert!(if increasing {
                        ahead > behind
                    } else {
                        ahead < behind
                    });
                }
            } else {
                let (pooled, east) = if reverse {
                    ("少なめ", "多め")
                } else {
                    ("多め", "少なめ")
                };
                assert!(overall.contains("入賞") && overall.contains("下位"));
                assert!(overall.ends_with(&format!("全体では{pooled}でしたが、")));
                assert!(local.starts_with(&format!("では{east}")));
            }
        }
    }
    Ok(())
}

#[test]
fn held_revenue_comparisons_keep_both_players_separate_from_the_gap() -> Test {
    // Only one in four behind games has a different revenue order.
    // None of these supports a move. Test what the reader actually sees.
    let baseline = [2, 3, 1, 4];
    for (usual, exception, parts, reason, who, size) in [
        (
            baseline,
            [3, 1, 2, 4],
            [0.25, -0.5],
            "opponent",
            "本人は上、相手は下",
            "相手の平均",
        ),
        (
            baseline,
            [3, 2, 1, 4],
            [0.25, -0.25],
            "opponent",
            "本人は上、相手は下",
            "二人とも同じ",
        ),
        (
            baseline,
            [3, 4, 1, 2],
            [0.25, 0.25],
            "tied",
            "本人は上、相手は上",
            "二人の差は変わりません",
        ),
        (
            baseline,
            [1, 4, 2, 3],
            [-0.25, 0.25],
            "reversed",
            "本人は下、相手は上",
            "二人とも同じ",
        ),
        (
            [3, 4, 1, 2],
            [2, 1, 3, 4],
            [-0.25, -0.75],
            "opponent",
            "本人は下、相手は下",
            "相手の平均",
        ),
    ] {
        let data = paired(4, 8, |_, game, row| {
            revenue_order(row, if game == 1 { exception } else { usual });
            game % 2 == 0
        });
        let prepared = player(&data, 0)?;
        let fact = source(&prepared, "X-R")?;
        assert_eq!(fact.input.get("parts"), Some(&json!(parts)));
        assert_eq!(fact.input.get("reason"), Some(&json!(reason)));
        let reading = prepared
            .validate(
                prepared.binding(),
                &json!({"ref":"X-R","presentation":"single"}),
            )
            .map_err(|error| format!("expected a hold for {parts:?}: {error:?}"))?;
        let hold = reading
            .answer
            .get("hold")
            .and_then(Value::as_str)
            .ok_or("hold")?;
        assert!(
            hold.contains(who) && hold.contains(size),
            "{parts:?}: {hold}"
        );
        assert!(hold.contains("物件収益の平均順位") && hold.contains("買い方"));
        assert!(reading.answer.get("actions").is_none());
        let comparison = fact
            .citation
            .get("comparison")
            .and_then(Value::as_str)
            .ok_or("citation")?;
        let (summary, _) = comparison.split_once("\n\n").ok_or("summary")?;
        assert!(summary.contains("最終順位") && summary.contains("上なら＋、下なら−"));
        assert!(comparison.contains("カードの売却益") && !comparison.contains("集中力"));
        assert!(!hold.contains("売却") && !hold.contains("勝因"));
    }
    Ok(())
}

#[test]
fn game_order_reversal_does_not_infer_a_cause_from_the_position_in_an_event() -> Test {
    let data = paired(6, 4, |event, game, row| {
        row.map_master_id = "east".into();
        let ahead = (event + game) % 2 == 0;
        let higher = ahead != (game == 0);
        row.revenue_man_yen = match (row.member_id.as_str(), higher) {
            ("member-0", true) | ("member-2", false) => 400,
            ("member-1", _) => 300,
            ("member-3", _) => 100,
            _ => 200,
        };
        row.incidents.card_shop = i32::from(row.member_id == "member-0" && higher);
        ahead
    });
    let prepared = player(&data, 0)?;
    for (id, upper, lower) in [
        ("X-R", "本人は上", "本人は下"),
        ("X-S", "本人は多め", "本人は少なめ"),
    ] {
        let fact = source(&prepared, id)?;
        assert_eq!(fact.input.get("reason"), Some(&json!("slice")));
        let (all, first) = fact
            .statement
            .split_once("開催内第1戦")
            .ok_or("game order")?;
        assert!(all.contains(upper) && first.contains(lower));
        let comparison = fact
            .citation
            .get("comparison")
            .and_then(Value::as_str)
            .ok_or("citation")?;
        assert_eq!(comparison.matches("集中力").count(), 1);
        assert_eq!(comparison.contains("カードの売却益"), id == "X-R");
        assert!(!fact.statement.contains("疲れ"));
        assert_permission(&prepared, id, false)?;
    }
    Ok(())
}

#[test]
fn s4_ties_use_distinct_rank_conventions_and_invalid_assets_do_not_change_results() -> Test {
    let mut data = fixture(1, 4);
    for row in &mut data.player_matches {
        let own = row.member_id == "member-0";
        let other = row.member_id.as_str();
        row.revenue_man_yen = if own {
            500
        } else {
            match (row.match_no_in_event, other) {
                (1, "member-1") | (2, "member-1" | "member-2") => 500,
                (3, "member-1" | "member-2") | (4, _) => 450,
                _ => 100,
            }
        };
        if row.match_no_in_event == 1 {
            row.incidents.destination = i32::from(own);
            if row.rank == 2 {
                row.total_assets_man_yen = 900;
            }
        } else if row.match_no_in_event == 2 && row.rank == 1 {
            row.total_assets_man_yen = 700;
        }
    }
    let p = player(&data, 0)?;
    let lead = &source(&p, "H1")?.input;
    assert_eq!(lead.get("counts"), Some(&json!([1, 2])));
    assert_eq!(
        lead.pointer("/money/wins/amounts"),
        Some(&json!([1, 0.0, 0.0, 0.0]))
    );
    assert_eq!(
        lead.pointer("/money/nonWins/amounts"),
        Some(&json!([2, 50.0, 50.0, 50.0]))
    );
    assert_eq!(
        lead.pointer("/money/nonWins/leaders"),
        Some(&json!({"XY":1,"XYZ":1}))
    );
    assert_eq!(
        lead.pointer("/money/assets"),
        Some(&json!({"total":4,"excluded":1,
        "lead":[3,-200.0,-300.0,0.0],"podium":[3,-100.0,-200.0,200.0]}))
    );
    let shop = &p.request().input;
    for id in ["N-S", "P-S"] {
        let facts = shop
            .pointer(&format!("/evidence/{id}/facts"))
            .ok_or("missing shop facts")?;
        assert!(
            facts.get("shop").is_none(),
            "send the shared table only once"
        );
    }
    // The average ranks used by H1 are 1.5 and 2. Both revenue ties
    // belong to the top layer (2 + 3 + 1 + 1 records after merging).
    assert_eq!(
        p.request().input.pointer("/history/recent/0/3"),
        Some(&json!(1.5))
    );
    assert_eq!(
        p.request().input.pointer("/history/recent/1/3"),
        Some(&json!(2.0))
    );
    assert_eq!(
        shop.pointer("/shop/layers/0"),
        Some(&json!([1, [0, 1], 7, 19.0 / 7.0]))
    );
    assert_eq!(shop.pointer("/shop/cells/0/0/2"), Some(&json!([0, null])));
    assert_eq!(shop.pointer("/shop/cells/0/1"), Some(&Value::Null));
    assert_eq!(
        shop.pointer("/shop/cells/1/1"),
        Some(&json!(19.0 / 7.0 - 1.0))
    );
    Ok(())
}

#[test]
fn s7_winning_more_and_finishing_in_the_bottom_more_can_both_be_true() -> Test {
    let mut data = fixture(5, 4);
    let present = [1, 1, 1, 1, 2, 3, 3, 4, 4, 4];
    let absent = [1, 1, 2, 2, 2, 2, 2, 3, 3, 4];
    let schedule = present
        .into_iter()
        .zip(absent)
        .flat_map(|(a, b)| [(a, 1), (b, 0)]);
    for ((rank, ginji), players) in
        schedule.zip(data.player_matches.as_chunks_mut::<4>().0.iter_mut())
    {
        for (player_id, row) in (0..4).zip(players) {
            row.rank = 1 + (rank - 1 + player_id) % 4;
            row.total_assets_man_yen = 1000 - row.rank * 100;
            row.incidents.suri_no_ginji = ginji;
            row.incidents.card_shop = ginji;
        }
    }
    let p = player(&data, 0)?;
    let fact = source(&p, "H5")?;
    assert_eq!(
        fact.input.get("outcomes"),
        Some(&json!([10, 5, [4, 0.4], [1, 0.1], [5, 0.5]]))
    );
    assert_eq!(
        fact.input.get("outside"),
        Some(&json!([10, 5, [2, 0.2], [5, 0.5], [3, 0.3]]))
    );
    assert_eq!(
        source(&p, "P-S")?.input.get("outcomes"),
        Some(&json!([20, 5, [6, 0.3], [6, 0.3], [8, 0.4]]))
    );
    let detail = fact
        .citation
        .get("comparison")
        .and_then(Value::as_str)
        .ok_or("comparison")?;
    assert!(detail.contains("優勝率も下位率も高く"));
    assert!(detail.contains("該当分を含む"));
    for id in ["N-S", "P-S"] {
        let shop = source(&p, id)?;
        assert!(
            shop.citation
                .get("comparison")
                .and_then(Value::as_str)
                .is_some_and(|s| s
                    .contains("売り場に停車した試合は、しなかった試合より優勝率も下位率も高く"))
        );
        assert_eq!(
            p.request().input.pointer("/shop/cells/2/0"),
            fact.input.get("outcomes")
        );
        assert_eq!(
            p.request().input.pointer("/shop/cells/3/0"),
            fact.input.get("outside")
        );
    }
    Ok(())
}

fn same_selection(a: &Prepared, b: &Prepared) -> Test {
    assert_eq!(a.choices, b.choices);
    for field in ["priority", "choices"] {
        assert_eq!(a.request().input.get(field), b.request().input.get(field));
    }
    assert_eq!(a.request().schema, b.request().schema);
    for (id, old) in &a.sources {
        let new = source(b, id)?;
        assert_eq!(old.input, new.input, "{id}");
        assert_eq!(old.usage, new.usage, "{id}");
    }
    Ok(())
}

#[test]
fn s8_input_order_names_and_a_later_event_cannot_change_the_evidence_at_a_cut() -> Test {
    let mut data = schedule(Some("member-0"));
    let original = player(&data, 0)?;
    same_selection(
        &original,
        &synthetic(&data, "member-0", ["梅", "桃", "桜", "菫"])?,
    )?;
    data.player_matches.reverse();
    same_selection(&original, &player(&data, 0)?)?;
    let prefix = |mut input: AnalysisInput| {
        input
            .player_matches
            .retain(|row| row.held_event_id != "event-7");
        player(&input, 0)
    };
    let before = prefix(data.clone())?;
    for row in &mut data.player_matches {
        if row.held_event_id == "event-7" {
            row.incidents.card_shop = 9;
            row.total_assets_man_yen -= 10000;
            row.map_master_id = "east".into();
        }
    }
    same_selection(&before, &prefix(data)?)?;
    Ok(())
}

#[test]
fn s9_scope_and_who_moves_more_are_independent_from_the_sign() -> Test {
    let data = paired(4, 4, |_, game, row| {
        row.map_master_id = "east".into();
        if row.member_id == "member-0" {
            row.incidents.destination = i32::from(game == 0 || game == 3);
            row.incidents.card_shop = match game {
                0 => 3,
                1 => 1,
                2 => 2,
                _ => 0,
            };
        }
        game < 2
    });
    let selected = player(&data, 0)?;
    assert_permission(&selected, "X-S", true)?;
    let overall = source(&selected, "X-S")?;
    assert_eq!(overall.input.get("contrast"), Some(&json!(1.0)));
    assert!(!overall.statement.contains("着かなかった"));
    let limited = source(&selected, "N-S")?;
    assert_eq!(limited.input.get("contrast"), Some(&json!(-1.0)));
    assert_eq!(
        limited.citation.pointer("/examples/0/value"),
        Some(&json!(1.0))
    );
    assert_eq!(
        limited.citation.pointer("/examples/1/value"),
        Some(&json!(2.0))
    );
    assert_permission(&selected, "N-S", false)?;

    let split = paired(4, 4, |_, game, row| {
        row.map_master_id = if game < 2 {
            "east".into()
        } else {
            "west".into()
        };
        row.incidents.card_shop = match (row.member_id.as_str(), game) {
            ("member-0", 0) => 3,
            ("member-0", 2) => 1,
            ("member-1", 3) => 2,
            _ => 0,
        };
        game % 2 == 0
    });
    let by_map = player(&split, 0)?;
    let pair = &source(&by_map, "X-S")?.input;
    assert_eq!(pair.get("parts"), Some(&json!([2.0, -1.0])));
    assert_eq!(
        pair.pointer("/slices/0"),
        Some(&json!(["東日本", 4, 4, 3.0, [3.0, 0.0]]))
    );
    assert_eq!(
        pair.pointer("/slices/1"),
        Some(&json!(["西日本", 4, 4, 3.0, [1.0, -2.0]]))
    );
    assert_eq!(pair.get("reason"), Some(&json!("attribution")));
    let (pooled, west) = source(&by_map, "X-S")?
        .statement
        .split_once("西日本")
        .ok_or("missing attribution split")?;
    assert!(pooled.contains("本人の平均") && west.contains("相手の平均"));
    assert!(west.contains("本人は多め、相手は少なめ"));
    assert_permission(&by_map, "X-S", false)?;
    Ok(())
}

#[test]
fn s10_a_peer_missing_from_the_condition_prevents_claiming_uniqueness() -> Test {
    let mut baseline = fixture(8, 4);
    for row in &mut baseline.player_matches {
        row.incidents.destination = i32::from(row.member_id == "member-1");
        // A separate direction shared by everyone, independent of shop stops.
        row.incidents.suri_no_ginji = i32::from(row.rank != 2);
        row.incidents.minus_station = i32::from(row.rank > 2);
    }
    let mut changed = baseline.clone();
    for row in &mut changed.player_matches {
        row.incidents.card_shop = i32::from(row.member_id == "member-2" && row.rank <= 2);
    }
    for index in 0..4 {
        let before = player(&baseline, index)?;
        let after = player(&changed, index)?;
        let common = &source(&before, "H5")?.input;
        assert_eq!(common.get("common"), Some(&json!(true)));
        assert_eq!(common, &source(&after, "H5")?.input);
        let old = source(&before, "N-S")?;
        let new = source(&after, "N-S")?;
        let initial = if index == 1 { Value::Null } else { json!(0.0) };
        assert_eq!(old.input.get("contrast"), Some(&initial));
        let expected = if index == 2 { json!(1.0) } else { initial };
        assert_eq!(new.input.get("contrast"), Some(&expected));
        assert_eq!(new.input.get("personal"), Some(&json!(false)));
        assert!(!new.statement.contains("ほかの3人"));
        let pooled = source(&after, "P-S")?;
        assert_eq!(pooled.input.get("personal"), Some(&json!(false)));
        assert!(!pooled.statement.contains("ほかの3人"));
        assert_permission(&before, "N-S", false)?;
        assert_permission(&after, "N-S", index == 2)?;
        g7::s10_readings(&before, &after, index)?;
    }
    Ok(())
}

#[test]
fn three_shared_signs_stay_with_the_observed_people_and_reverse_signs_also_count() -> Test {
    let mut data = schedule(None);
    for row in &mut data.player_matches {
        if row.member_id == "member-3" {
            row.incidents.card_shop = 0;
        }
    }
    let three = player(&data, 0)?;
    let partial = source(&three, "P-S")?;
    assert_eq!(partial.input.get("common"), Some(&json!(false)));
    assert!(
        partial
            .citation
            .get("comparison")
            .and_then(Value::as_str)
            .is_some_and(|s| s
                .contains("平均の差がプラスになったのは本人と「同方向」と記した2人です")
                && s.contains("乙 +1.00回（16戦／16戦・同方向）")
                && s.contains("丙 +1.00回（16戦／16戦・同方向）")
                && s.contains("丁 0回（16戦／16戦）"))
    );
    assert!(!partial.statement.contains("全員"));
    for row in &mut data.player_matches {
        row.incidents.card_shop = i32::from(row.rank > 2);
    }
    let opposite = player(&data, 0)?;
    let reversed = source(&opposite, "P-S")?;
    assert_eq!(reversed.input.get("common"), Some(&json!(true)));
    assert!(
        reversed
            .citation
            .get("comparison")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("平均の差がマイナスになったのは4人全員です"))
    );
    assert_permission(&opposite, "P-S", false)?;
    Ok(())
}

#[test]
fn practical_difference_boundary_is_signed_and_independent_of_display_rounding() -> Test {
    // Each contrast changes by exactly one occurrence (or one tied
    // half-rank). The opposite direction must never authorize a proposal.
    for (active, reversed) in [(4, false), (3, false), (4, true)] {
        let data = paired(8, 2, |event, game, row| {
            let upper = game == 0;
            row.map_master_id = "east".into();
            let moves = event < active;
            let preferred = upper != reversed;
            if row.member_id == "member-0" {
                row.incidents.destination = i32::from(preferred && moves);
                row.incidents.card_shop = row.incidents.destination;
                row.incidents.minus_station = i32::from(!preferred && moves);
                row.revenue_man_yen = if preferred && event < 2 * active {
                    300
                } else {
                    200
                };
            } else {
                row.revenue_man_yen = match row.member_id.as_str() {
                    "member-1" => 100,
                    "member-2" => 200,
                    _ => 50,
                };
            }
            upper
        });
        let selection = player(&data, 0)?;
        for id in ["X-D", "X-S", "X-M", "X-R", "P-S"] {
            let observed = source(&selection, id)?;
            let expected = if reversed {
                -0.5
            } else {
                f64::from(active) / 8.0
            };
            assert_eq!(
                observed.input.get("contrast"),
                Some(&json!(expected)),
                "{id}"
            );
            assert_permission(&selection, id, active == 4 && !reversed)?;
        }
    }
    Ok(())
}

#[test]
#[ignore = "requires a fresh post-freeze seed and an unused output file"]
fn randomized_schedule() -> Test {
    use crate::expected_rank_gap::EventShuffle;
    use std::{env, fs::OpenOptions, io::Write};
    let seed = env::var("MOMO_FACTS_SEED")?.parse::<u64>()?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(env::var("MOMO_FACTS_OUTPUT")?)?;
    let mut rng = EventShuffle::new(seed);
    let owners = rng.shuffle().ok_or("owner permutation")?;
    let axes = rng.shuffle().ok_or("axis permutation")?;
    for (owner, axis) in owners.into_iter().zip(axes) {
        for reverse in [false, true] {
            let [amplitude, phase, position, side] =
                rng.shuffle().ok_or("schedule")?.map(i32::try_from);
            let (amount, start, slot, last) =
                (amplitude? + 4, phase?, position? + 1, side? % 2 == 1);
            let width = 3 + start % 2;
            let cutoff = if last { 8 - width } else { width };
            let subject = format!("member-{owner}");
            // Every event has two matches from each outcome group. Each map
            // has eight per group, each turn or game number has four. Values
            // within a reversing slice are 1 vs 2, elsewhere amount vs 0.
            let reversed_count = if reverse {
                match axis {
                    0 => 8,
                    1 => 2 * width,
                    _ => 4,
                }
            } else {
                0
            };
            let expected = f64::from((16 - reversed_count) * amount - reversed_count) / 16.0;
            let mut data = fixture(8, 4);
            for (event, games) in (0..).zip(data.player_matches.as_chunks_mut::<16>().0.iter_mut())
            {
                for row in games {
                    let west = (row.match_no_in_event + event + start) % 2 == 1;
                    row.season_master_id = if event < cutoff {
                        "early".into()
                    } else {
                        "late".into()
                    };
                    row.map_master_id = if west { "west".into() } else { "east".into() };
                    if row.member_id != subject {
                        continue;
                    }
                    let exception = reverse
                        && match axis {
                            0 => west == last,
                            1 => (event >= cutoff) == last,
                            2 => row.play_order == slot,
                            _ => row.match_no_in_event == slot,
                        };
                    row.incidents.card_shop = match (exception, row.rank <= 2) {
                        (true, true) => 1,
                        (true, false) => 2,
                        (false, true) => amount,
                        (false, false) => 0,
                    };
                }
            }
            if last {
                data.player_matches.reverse();
            }
            let names = rng
                .shuffle()
                .ok_or("name permutation")?
                .map(|index| format!("選手{index}"));
            // Persist all inputs and expected results before invoking the worker.
            writeln!(
                output,
                "{}",
                json!({"seed":seed,"owner":owner,"axis":axis,"names":names,
                "expected":{"contrast":expected,"personal":!reverse,"use":!reverse},"input":data})
            )?;
            let selected = synthetic(&data, &subject, names.each_ref().map(String::as_str))?;
            let observed = source(&selected, "P-S")?;
            writeln!(
                output,
                "{}",
                json!({"observed":observed.input,"choices":selected.choices})
            )?;
            assert_eq!(observed.input.get("contrast"), Some(&json!(expected)));
            assert_eq!(observed.input.get("personal"), Some(&json!(!reverse)));
            if reverse {
                assert_eq!(
                    observed.input.pointer(&format!("/axes/{axis}/2")),
                    Some(&json!(1))
                );
                assert_eq!(observed.input.get("reason"), Some(&json!("slice")));
            }
            assert_permission(&selected, "P-S", !reverse)?;
        }
    }
    Ok(())
}

#[test]
fn every_tied_revenue_leader_is_retained_with_long_display_names() -> Test {
    // All seven nonempty sets of leading opponents appear both when
    // winning and losing. A long name must not be repeated per tie set.
    let data = paired(8, 4, |event, game, row| {
        let upper = game % 2 == 0;
        let subset = 1 + (event + (game / 2)) % 7;
        let bit = match row.member_id.as_str() {
            "member-1" => 1,
            "member-2" => 2,
            _ => 4,
        };
        if row.member_id == "member-0" {
            row.revenue_man_yen = if game == 3 { 50 } else { 400 };
            row.incidents.destination = i32::from(upper);
        } else {
            row.revenue_man_yen = if subset & bit == 0 { 100 } else { 300 };
        }
        upper
    });
    let labels = ["🟢", "🟣", "🔴", "💠"].map(|name| name.repeat(64));
    let p = synthetic(&data, "member-0", labels.each_ref().map(String::as_str))?;
    let upper = source(&p, "H1")?;
    for path in ["/money/wins/leaders", "/money/nonWins/leaders"] {
        assert_eq!(
            upper
                .input
                .pointer(path)
                .and_then(Value::as_object)
                .map(serde_json::Map::len),
            Some(7)
        );
    }
    for fact in p.sources.values() {
        let comparison = fact
            .citation
            .get("comparison")
            .and_then(Value::as_str)
            .ok_or("no explanation")?;
        assert!(comparison.len() <= 4096);
    }
    Ok(())
}

#[test]
fn a_missing_map_cannot_make_a_shop_contrast_personal() -> Test {
    for missing in ["member-0", "member-1"] {
        let mut data = schedule(Some("member-0"));
        for row in &mut data.player_matches {
            row.incidents.destination =
                i32::from(row.map_master_id == "west" && row.member_id == missing);
        }
        let prepared = player(&data, 0)?;
        let fact = source(&prepared, "N-S")?;
        assert_eq!(fact.input.get("personal"), Some(&json!(false)));
        if missing == "member-0" {
            assert_eq!(fact.input.pointer("/axes/0/4"), Some(&json!(1)));
            assert_eq!(
                fact.input.pointer("/slices/1"),
                Some(&json!(["西日本", 0, 0, null, null]))
            );
        }
        assert_permission(&prepared, "N-S", true)?;
    }
    Ok(())
}

#[test]
fn tiny_shared_contrasts_do_not_support_a_tablewide_recommendation() -> Test {
    let mut data = schedule(None);
    for row in &mut data.player_matches {
        if row.member_id != "member-0" && row.held_event_id != "event-0" {
            row.incidents.card_shop = 0;
        }
    }
    let prepared = player(&data, 0)?;
    let shop = source(&prepared, "P-S")?;
    assert_eq!(shop.input.get("common"), Some(&json!(true)));
    assert_eq!(shop.input.get("commonSupported"), Some(&json!(false)));
    assert!(!shop.statement.contains("4人全員"));
    assert_permission(&prepared, "P-S", true)?;
    Ok(())
}

#[test]
fn a_paired_gap_cannot_make_a_small_or_outlier_driven_own_change_actionable() -> Test {
    let tiny = paired(10, 2, |event, game, row| {
        row.map_master_id = "east".into();
        row.incidents.destination = 1 + i32::from(match row.member_id.as_str() {
            "member-0" => game == 0 && event < 3,
            "member-1" => game == 1 && event < 2,
            _ => false,
        });
        game == 0
    });
    let prepared = player(&tiny, 0)?;
    let small = source(&prepared, "X-D")?;
    assert_eq!(small.input.get("contrast"), Some(&json!(0.5)));
    assert_eq!(small.input.get("parts"), Some(&json!([0.3, -0.2])));
    assert_eq!(small.input.get("reason"), Some(&json!("weak")));
    assert_permission(&prepared, "X-D", false)?;
    let spikes = paired(2, 8, |_, game, row| {
        row.map_master_id = "east".into();
        row.incidents.card_shop = 5 * i32::from(game == 0 && row.member_id == "member-0");
        game < 4
    });
    let outliers = player(&spikes, 0)?;
    for id in ["X-S", "P-S"] {
        let spike = source(&outliers, id)?;
        assert_eq!(spike.input.get("contrast"), Some(&json!(1.25)));
        assert_eq!(spike.input.get("reason"), Some(&json!("weak")));
        assert_permission(&outliers, id, false)?;
    }
    Ok(())
}

#[test]
fn zero_comparable_events_are_not_a_tied_direction_vote() -> Test {
    let data = paired(8, 1, |event, _, row| {
        row.incidents.card_shop = i32::from(event % 2 == 0 && row.member_id == "member-0");
        event % 2 == 0
    });
    let prepared = player(&data, 0)?;
    for id in ["X-S", "P-S"] {
        let fact = source(&prepared, id)?;
        assert_eq!(fact.input.get("within"), Some(&json!([0, 0, 0, 8])));
        assert_eq!(fact.input.get("omit"), Some(&json!([8, 0, 0, 0])));
        assert_eq!(fact.input.get("reason"), Some(&json!("no_event")));
        assert!(fact.statement.contains("同じ開催内では比較できません"));
        assert_permission(&prepared, id, false)?;
    }
    Ok(())
}

#[test]
fn signed_labels_preserve_direction_and_the_practical_threshold() {
    use super::comparison::signed;
    for (value, text) in [
        (0.0, "0"),
        (-0.0, "0"),
        (-0.004, "-0.004"),
        (0.004, "+0.004"),
        (0.4999, "+0.4999"),
        (-0.5001, "-0.5001"),
    ] {
        assert_eq!(signed(value), text);
    }
}

#[test]
fn a_reversed_shop_contrast_keeps_the_actual_win_or_podium_split() {
    use super::{Candidate, Decision, Metric, Peers};

    // A player with 0, 4, 0 stops when first, second and third has a
    // negative win contrast but a positive podium contrast. Check the
    // wording even if standard selection would exclude that driver first.
    for (id, positive, wrong) in [("H1", "優勝", "入賞"), ("N-S", "入賞", "優勝")] {
        let candidate = Candidate {
            id,
            label: "売り場",
            metric: Some(Metric::Shop),
            opponent: None,
            order: None,
            published: None,
        };
        let statement = Decision::Reversed.statement(&candidate, &Peers::default(), None);
        assert!(statement.contains(positive) && statement.contains("少なめ"));
        assert!(!statement.contains(wrong));
    }
}
