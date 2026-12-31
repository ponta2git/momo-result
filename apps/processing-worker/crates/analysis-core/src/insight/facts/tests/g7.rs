//! G7 exercises the completed reading, including its action, scope and
//! cited matches. Only the confirmed results change between readings.
use super::{
    AnalysisInput, EvidenceUse, Prepared, Test, Value, fixture, json, player, schedule, source,
};
use crate::insight::{Metric, Reading};

fn render(p: &Prepared, reference: &str, layout: &str) -> Test<Reading> {
    let selected = p.first_choice(reference);
    let raw = json!({"ref":selected, "presentation":layout});
    let reading = p
        .validate(p.binding(), &raw)
        .map_err(|r| format!("valid {reference} reading failed: {r:?}"))?;
    let evidence = source(p, reference)?;
    assert_eq!(
        reading.citations.as_slice(),
        std::slice::from_ref(&evidence.citation)
    );
    if layout == "branch" {
        // Each alternative must retain the playable condition offered
        // for this particular topic, even when another topic also fits.
        let (_, key) = selected.split_once('/').ok_or("missing plan")?;
        let options = p
            .request
            .input
            .pointer(&format!("/knowledge/plans/{key}/options"))
            .and_then(Value::as_array)
            .ok_or("unoffered plan")?;
        let moves = reading
            .answer
            .get("actions")
            .and_then(Value::as_array)
            .ok_or("missing actions")?;
        assert_eq!(moves.len(), options.len());
        for (action, option) in moves.iter().zip(options) {
            assert_eq!(
                &json!([action.get("when"), action.get("goal"), action.get("choose")]),
                option
            );
        }
    }
    Ok(reading)
}

// Both topics share the schedule. A alternates first and fourth, the
// other three places rotate. Only the eighth event contradicts the
// expected direction. This guarantees real support AND counterexamples.
fn topical(shop: bool) -> AnalysisInput {
    let mut input = fixture(8, 4);
    for (n, game) in (0..).zip(input.player_matches.as_chunks_mut::<4>().0.iter_mut()) {
        let event = n / 4;
        let slot = n % 4;
        let ahead = slot % 2 == 0;
        let high = ahead != (event == 7);
        for (p, row) in (0..4).zip(game) {
            row.rank = match (p, ahead) {
                (0, true) => 1,
                (0, false) => 4,
                _ => 1 + i32::from(ahead) + (p - 1 + event + slot) % 3,
            };
            row.total_assets_man_yen = 1000 - row.rank * 100;
            row.revenue_man_yen = match (shop, p, high) {
                (false, 0, true) => 400,
                (false, 0, false) => 100,
                _ => 200,
            };
            row.incidents.card_shop = 2 * i32::from(shop && high == (p == 0));
        }
    }
    input
}

#[test]
fn topical_samples_have_support_and_counterexamples_for_every_allowed_choice() -> Test {
    for (shop, metric) in [(true, Metric::Shop), (false, Metric::Revenue)] {
        let p = player(&topical(shop), 0)?;
        let (choices, contrast, values) = if shop {
            (&["N-S", "P-S"][..], 1.5, [2.0, 0.0, 0.0, 2.0])
        } else {
            (&["X-R", "Y-R", "Z-R"][..], 3.0, [1.0, 4.0, 4.0, 1.0])
        };
        assert_eq!(p.choices, choices);
        for id in &p.choices {
            let f = source(&p, id)?;
            assert_eq!(f.metric, Some(metric));
            assert_eq!(f.usage, EvidenceUse::Action);
            assert_eq!(f.input.get("counts"), Some(&json!([16, 16])));
            assert_eq!(f.input.get("contrast"), Some(&json!(contrast)));
            if !shop {
                assert_eq!(f.input.get("parts"), Some(&json!([2.25, -0.75])));
            }
            let reading = render(&p, id, "branch")?;
            let observation = prose(&reading.answer, "observation")?;
            assert!(observation.contains("提案に残った指標は"));
            assert!(observation.contains(if shop {
                "平均停車回数の差が逆転しなかった"
            } else {
                "本人の平均が相手の平均より大きく変わった"
            }));
            let examples = reading
                .citations
                .first()
                .and_then(|c| c.get("examples"))
                .and_then(Value::as_array)
                .ok_or("missing examples")?;
            assert_eq!(examples.len(), 4);
            let expected = [
                ("support", 1),
                ("support", 4),
                ("counter", 1),
                ("counter", 4),
            ];
            for (item, ((kind, rank), value)) in
                examples.iter().zip(expected.into_iter().zip(values))
            {
                assert_eq!(item.get("kind"), Some(&json!(kind)));
                assert_eq!(item.get("rank"), Some(&json!(rank)));
                assert_eq!(item.get("value"), Some(&json!(value)));
                let index = item
                    .get("matchIndex")
                    .and_then(Value::as_u64)
                    .ok_or("match")?;
                assert_eq!(index > 28, kind == "counter");
            }
        }
    }
    Ok(())
}

fn prose<'a>(answer: &'a Value, field: &str) -> Test<&'a str> {
    answer
        .get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("missing {field}").into())
}

// Compare the reason and both alternatives, not just the reference or status.
fn proposal(p: &Prepared, id: &str) -> Test<Value> {
    let answer = render(p, id, "branch")?.answer;
    assert_eq!(answer.get("status"), Some(&json!("proposal")));
    assert_eq!(answer.get("evidence"), Some(&json!([id])));
    assert!(prose(&answer, "observation")?.contains("カード売り場への平均停車回数が多め"));
    assert!(prose(&answer, "reasoning")?.contains("先着"));
    assert!(prose(&answer, "check")?.contains("カード売り場停車回数"));
    let actions = answer
        .get("actions")
        .and_then(Value::as_array)
        .ok_or("missing actions")?;
    let [first, second] = actions.as_slice() else {
        return Err("branch lost its alternative".into());
    };
    for action in [first, second] {
        assert_eq!(action.get("refs"), Some(&json!([id])));
    }
    assert_ne!(prose(first, "when")?, prose(second, "when")?);
    assert!(prose(first, "choose")?.contains("売り場"));
    assert!(prose(first, "choose")?.contains("見送"));
    assert!(prose(second, "choose")?.contains("直行"));
    assert!(prose(second, "choose")?.contains("見送"));
    Ok(answer)
}

fn hold(p: &Prepared, id: &str, reason: &str) -> Test {
    let answer = render(p, id, "single")?.answer;
    assert_eq!(answer.get("status"), Some(&json!("hold")));
    assert_eq!(answer.get("holdRefs"), Some(&json!([id])));
    assert!(prose(&answer, "hold")?.contains(reason));
    assert!(prose(&answer, "check")?.contains("カード売り場停車回数"));
    for field in [
        "actions",
        "reasoning",
        "mechanism",
        "alternative",
        "headline",
    ] {
        assert!(
            answer.get(field).is_none(),
            "hold leaked a proposal's {field}"
        );
    }
    Ok(())
}

#[test]
fn reversal_and_disappearance_withdraw_the_move_for_different_reasons() -> Test {
    let original = schedule(Some("member-0"));
    let initial = player(&original, 0)?;
    let supported = proposal(&initial, "P-S")?;
    assert!(prose(&supported, "observation")?.contains("選択範囲全体"));
    let restricted = proposal(&initial, "N-S")?;
    assert!(prose(&restricted, "observation")?.contains("目的地に着かなかった試合"));
    for key in [
        "headline",
        "question",
        "mechanism",
        "reasoning",
        "alternative",
    ] {
        assert_ne!(restricted.get(key), supported.get(key));
    }
    assert_ne!(
        restricted.pointer("/actions/0/choose"),
        supported.pointer("/actions/0/choose")
    );
    assert_ne!(restricted.get("check"), supported.get("check"));
    for (reverse, contrast, why) in [(true, -1.0, "少なめ"), (false, 0.0, "差がありません")]
    {
        let mut variant = original.clone();
        for row in &mut variant.player_matches {
            if row.member_id == "member-0" {
                row.incidents.card_shop = i32::from(reverse && row.rank > 2);
            }
        }
        let after = player(&variant, 0)?;
        for id in ["P-S", "N-S"] {
            assert_eq!(
                source(&after, id)?.input.get("contrast"),
                Some(&json!(contrast))
            );
            hold(&after, id, why)?;
            let response = json!({"ref":initial.first_choice(id),"presentation":"branch"});
            assert!(
                after
                    .validate(after.binding(), &response)
                    .is_err_and(|r| r.code == "invalid_hold")
            );
            assert!(
                after
                    .validate(initial.binding(), &response)
                    .is_err_and(|r| r.code == "stale_source")
            );
        }
    }
    Ok(())
}

#[test]
fn only_the_opponent_moves_and_the_paired_reason_no_longer_applies() -> Test {
    let original = schedule(Some("member-0"));
    let initial = player(&original, 0)?;
    let paired = proposal(&initial, "X-S")?;
    let personal = proposal(&initial, "P-S")?;
    assert!(prose(&paired, "observation")?.contains("乙より上位"));
    let mut variant = original.clone();
    for row in &mut variant.player_matches {
        if row.member_id == "member-1" {
            // B is first exactly when A finishes behind B.
            row.incidents.card_shop = 2 * i32::from(row.rank == 1);
        }
    }
    let after = player(&variant, 0)?;
    let delta = 2.0 / 3.0;
    assert_eq!(
        source(&initial, "X-S")?.input.get("parts"),
        Some(&json!([delta, 0.0]))
    );
    let changed = source(&after, "X-S")?;
    assert_eq!(changed.input.get("parts"), Some(&json!([delta, -2.0])));
    assert_eq!(changed.input.get("reason"), Some(&json!("opponent")));
    let response = json!({"ref":initial.first_choice("X-S"),"presentation":"branch"});
    assert!(
        after
            .validate(after.binding(), &response)
            .is_err_and(|r| r.code == "insufficient_evidence")
    );
    // A's podium comparison still stands. No advice transfers from
    // A to the stationary B by reading the original pair backwards.
    let remaining = proposal(&after, "P-S")?;
    assert!(!prose(&remaining, "observation")?.contains("ほかの3人"));
    assert_ne!(remaining.get("reasoning"), personal.get("reasoning"));
    assert_eq!(remaining.get("actions"), personal.get("actions"));
    assert!(prose(&paired, "check")?.contains("同じ相手"));
    assert!(prose(&paired, "check")?.contains("本人と相手で別々に"));
    assert!(prose(&paired, "check")?.contains("本人の平均のほうが大きく"));
    assert!(prose(&paired, "check")?.contains("到着の有無"));
    assert!(!prose(&remaining, "check")?.contains("同じ相手"));
    assert_ne!(paired.get("reasoning"), remaining.get("reasoning"));
    let stationary = player(&original, 1)?;
    assert_eq!(
        source(&stationary, "X-S")?.input.get("parts"),
        Some(&json!([0.0, -delta]))
    );
    hold(&stationary, "X-S", "本人は同じ、相手は少なめ")?;
    Ok(())
}

#[test]
fn personal_evidence_transfers_with_records_and_shared_evidence_stays_shared() -> Test {
    let original = schedule(Some("member-0"));
    let initial = proposal(&player(&original, 0)?, "P-S")?;
    assert!(prose(&initial, "observation")?.contains("ほかの3人"));
    let mut traded = original.clone();
    super::swap_first_two(&mut traded);
    hold(&player(&traded, 0)?, "P-S", "差がありません")?;
    let recipient = proposal(&player(&traded, 1)?, "P-S")?;
    assert_eq!(recipient, initial);

    let mut common = original;
    for row in &mut common.player_matches {
        row.incidents.card_shop = i32::from(row.rank <= 2);
    }
    let everyone = player(&common, 0)?;
    assert_eq!(
        everyone
            .request()
            .input
            .pointer("/evidence/P-S/facts/commonSupported"),
        Some(&json!(true))
    );
    let shared = proposal(&everyone, "P-S")?;
    assert!(prose(&shared, "observation")?.contains("4人全員"));
    assert!(prose(&shared, "reasoning")?.contains("共通"));
    assert!(!prose(&shared, "observation")?.contains("ほかの3人"));
    assert_ne!(shared.get("reasoning"), initial.get("reasoning"));
    assert_eq!(shared.get("actions"), initial.get("actions"));
    assert_eq!(shared.get("check"), initial.get("check"));
    Ok(())
}

// The independent H5 observation in S10 must remain publishable for
// everybody. The new shop finding belongs to C, without a claim about B.
pub(super) fn s10_readings(before: &Prepared, after: &Prepared, index: usize) -> Test {
    let prior = render(before, "H5", "branch")?;
    let stable = render(after, "H5", "branch")?;
    assert_eq!(prior.answer.get("status"), Some(&json!("proposal")));
    let mut expected = prior.answer;
    if index == 2 {
        // Only this player's final pool acquires a second metric.
        let old = prose(&expected, "observation")?;
        let intro = "開催ごとの安定性も確かめた結果、提案に残った指標はマイナス駅停車回数だけです。次戦では、";
        assert!(old.contains(intro));
        let revised = old.replace(
            intro,
            "別の比較ではほかの指標も候補ですが、今回はマイナス駅停車回数を手掛かりに、",
        );
        *expected.get_mut("observation").ok_or("observation")? = json!(revised);
    }
    assert_eq!(expected, stable.answer);
    assert_eq!(prior.citations, stable.citations);
    let response = json!({"ref":"N-S/reach-property","presentation":"branch"});
    assert!(
        before
            .validate(before.binding(), &response)
            .is_err_and(|r| r.code == "insufficient_evidence")
    );
    if index == 2 {
        let reading = proposal(after, "N-S")?;
        assert!(prose(&reading, "observation")?.contains("目的地に着かなかった試合"));
        assert!(prose(&reading, "check")?.contains("目的地に着かなかった試合"));
        assert_ne!(expected.get("reasoning"), reading.get("reasoning"));
        assert_ne!(expected.get("actions"), reading.get("actions"));
        assert!(!prose(&reading, "observation")?.contains("ほかの3人"));
        assert!(!reading.to_string().contains("乙"));
    } else {
        assert_eq!(before.choices, after.choices);
        for id in &before.choices {
            let old = render(before, id, "branch")?;
            let new = render(after, id, "branch")?;
            assert_eq!(old.answer, new.answer, "changed {id} for player {index}");
            assert_eq!(
                old.citations, new.citations,
                "changed {id} for player {index}"
            );
        }
        assert!(
            after
                .validate(after.binding(), &response)
                .is_err_and(|r| r.code == "insufficient_evidence")
        );
    }
    Ok(())
}

// Changing only the form must not lose the reasons, the way to tell them
// apart, the fallback, the post-match comparison or the end of the game.
// This checks what reaches the reader, not a second tactical simulator.
#[test]
fn invalid_layout_cannot_drop_a_move_or_overwrite_its_condition() -> Test {
    for (shop, id) in [(true, "N-S"), (false, "X-R")] {
        let p = player(&topical(shop), 0)?;
        let branch = render(&p, id, "branch")?.answer;
        let moves = branch
            .get("actions")
            .and_then(Value::as_array)
            .ok_or("moves")?;
        let [first, second] = moves.as_slice() else {
            return Err("expected two alternatives".into());
        };
        assert_ne!(first.get("goal"), second.get("goal"));
        let tradeoff = render(&p, id, "tradeoff")?.answer;
        let list = render(&p, id, "list")?.answer;
        let single = render(&p, id, "single")?.answer;
        for other in [&single, &list, &tradeoff] {
            assert_eq!(other.get("presentation"), Some(&json!("list")));
            assert_eq!(other.get("actions"), branch.get("actions"));
        }
        for key in [
            "observation",
            "question",
            "mechanism",
            "reasoning",
            "alternative",
            "check",
            "limitations",
        ] {
            let body = prose(&branch, key)?;
            for variant in [&single, &tradeoff, &list] {
                assert_eq!(prose(variant, key)?, body);
            }
        }
        let why = prose(&single, "reasoning")?;
        if shop {
            assert!(why.contains("直行") && why.contains("最後の手番"));
            assert!(why.contains("先に買われ") && why.contains("物件"));
            assert!(why.contains("新しい目的地") && why.contains("全員の位置"));
            assert!(prose(&single, "headline")?.contains("物件駅"));
            assert!(prose(first, "when")?.contains("物件代"));
            assert!(prose(first, "switch")?.contains("直行"));
            assert!(prose(second, "switch")?.contains("次も動けて"));
            assert_ne!(first.get("switch"), second.get("switch"));
            assert!(!prose(second, "concession")?.contains("最後のカード"));
        } else {
            assert!(why.contains("最終手番") && why.contains("追加収益") && why.contains("決算後"));
            assert!(why.contains("同じ物件") && why.contains("駅全体"));
            assert!(!why.contains("旧目的地"));
            assert!(prose(first, "choose")?.contains("移動カードの予算"));
            assert!(prose(second, "choose")?.contains("購入資金を残し"));
            assert!(prose(first, "when")?.contains("独占を待つ利点がない"));
            assert!(prose(first, "switch")?.contains("独占"));
            assert!(prose(&single, "alternative")?.contains("手持ちだけで届く"));
        }
    }
    Ok(())
}

#[test]
fn figure_keeps_only_pairs_and_observed_ranks_in_the_cited_condition() -> Test {
    let mut data = fixture(8, 4);
    for row in &mut data.player_matches {
        if row.member_id == "member-0" {
            row.incidents.destination = i32::from(row.rank == 1);
            row.incidents.minus_station = i32::from(row.rank == 3);
            row.incidents.card_shop = i32::from(row.rank == 4);
            row.revenue_man_yen = match row.rank {
                2 => 400,
                3 => 100,
                _ => 0,
            };
        } else if row.member_id == "member-1" && row.rank == 3 {
            // Tie the subject for first in revenue when the subject finishes second.
            row.revenue_man_yen = 400;
        }
    }
    let p = player(&data, 0)?;
    let reading = render(&p, "H2", "single")?;
    let citation = reading.citations.first().ok_or("citation")?;
    assert_eq!(
        citation.get("figure"),
        Some(&json!({
            "metrics":[
                {"metric":"R","decision":"selected","favorable":128,"tied":0,"unfavorable":0},
                {"metric":"M","decision":"weaker","favorable":64,"tied":64,"unfavorable":0},
                {"metric":"S","decision":"non_positive","favorable":0,"tied":64,"unfavorable":64}
            ],
            "revenueRanks":[
                {"rank":1.5,"counts":[0,8,0,0]},
                {"rank":2.5,"counts":[0,0,8,0]},
                {"rank":4.0,"counts":[0,0,0,8]}
            ]
        }))
    );
    let outbound = serde_json::to_string(p.request())?;
    for key in ["figure", "revenueRanks", "favorable", "unfavorable"] {
        assert!(!outbound.contains(&format!("\"{key}\"")));
    }
    for (id, source) in &p.sources {
        if !id.starts_with('H') || source.usage != EvidenceUse::Action {
            assert!(source.citation.get("figure").is_none(), "{id}");
        }
    }
    Ok(())
}

#[test]
fn figure_requires_full_sample_and_omits_ranks_for_other_metrics() -> Test {
    for (first, last) in [(3, 4), (3, 5), (2, 6)] {
        let mut data = fixture(6, 4);
        for row in &mut data.player_matches {
            if row.member_id == "member-0" {
                let event = row
                    .held_event_id
                    .strip_prefix("event-")
                    .ok_or("event")?
                    .parse::<i32>()?;
                let included = (row.rank == 2 && event < first) || (row.rank == 4 && event < last);
                row.incidents.destination = i32::from(!included);
                row.incidents.card_station = i32::from(row.rank != 4);
                row.incidents.card_shop = i32::from(row.rank == 2);
            }
        }
        let p = player(&data, 0)?;
        let h2 = source(&p, "H2")?;
        assert_eq!(h2.input.get("counts"), Some(&json!([first, last])));
        assert_eq!(
            h2.usage == EvidenceUse::Action,
            first >= 3,
            "{first} vs {last}"
        );
        assert_eq!(h2.related.is_some(), (first, last) == (3, 5));
        if (first, last) == (3, 5) {
            let answer = render(&p, "H2", "single")?.answer;
            assert!(
                prose(&answer, "observation")?
                    .contains("カード駅に停車したのは入賞した3戦中3戦、下位の5戦中0戦")
            );
            assert_eq!(
                h2.citation.pointer("/figure/revenueRanks"),
                Some(&json!([]))
            );
            assert_eq!(
                h2.citation.pointer("/figure/metrics/2/favorable"),
                Some(&json!(15))
            );
        } else {
            assert!(h2.citation.get("figure").is_none());
        }
    }
    Ok(())
}

// Second place vs third/fourth among the games in which the subject
// never arrived. An arrival reward cannot explain either historical group.
#[test]
fn revenue_without_arriving_cannot_be_explained_by_a_first_arrival_reward() -> Test {
    let mut data = fixture(8, 4);
    for row in &mut data.player_matches {
        if row.member_id == "member-0" {
            row.incidents.destination = i32::from(row.rank == 1);
            row.revenue_man_yen = if row.rank == 2 { 400 } else { 0 };
        }
    }
    let p = player(&data, 0)?;
    let f = source(&p, "H2")?;
    assert_eq!(f.input.get("counts"), Some(&json!([8, 16])));
    assert_eq!(f.metric, Some(Metric::Revenue));
    assert_eq!(f.usage, EvidenceUse::Action);
    let answer = render(&p, "H2", "branch")?.answer;
    assert!(prose(&answer, "observation")?.contains("目的地に着かなかった試合"));
    assert!(prose(&answer, "alternative")?.contains("手札"));
    let why = prose(&answer, "reasoning")?;
    assert!(why.contains("カード代を引き") && why.contains("品ぞろえ"));
    assert!(!why.contains("独占") && !why.contains("旧目的地"));
    let own = p
        .validate(
            p.binding(),
            &json!({"ref":"H2/r-place","presentation":"branch"}),
        )
        .map_err(|e| format!("{e:?}"))?
        .answer;
    let other = prose(&own, "reasoning")?;
    assert!(other.contains("駅全体") && !other.contains("品ぞろえ"));
    assert_eq!(answer.get("observation"), own.get("observation"));
    for key in ["mechanism", "alternative"] {
        assert!(!prose(&answer, key)?.contains("援助金"), "{key}");
    }
    Ok(())
}

#[test]
fn another_player_in_range_neither_guarantees_a_race_nor_sets_our_deadline() -> Test {
    let mut data = topical(false);
    for row in &mut data.player_matches {
        row.incidents.destination = i32::from(row.revenue_man_yen == 400);
        row.revenue_man_yen = 200;
    }
    let p = player(&data, 0)?;
    let branch = render(&p, "X-D", "branch")?.answer;
    let spend = branch.pointer("/actions/0").ok_or("spend")?;
    let save = branch.pointer("/actions/1").ok_or("save")?;
    let why = prose(&branch, "reasoning")?;
    assert!(why.contains("ぴったり") && why.contains("回り込める"));
    assert!(why.contains("手札でも間に合わない") && why.contains("最終手番"));
    let race = prose(spend, "switch")?;
    assert!(race.contains("自分も") && race.contains("間に合わない"));
    let deadline = prose(save, "switch")?;
    assert!(deadline.contains("最終手番") && deadline.contains("先を越されそう"));
    let single = render(&p, "X-D", "single")?.answer;
    assert_eq!(single.pointer("/actions/0"), Some(spend));
    assert_eq!(prose(&single, "reasoning")?, why);
    Ok(())
}

#[test]
fn arrival_does_not_always_justify_paying_for_a_shortcut() -> Test {
    let mut data = fixture(8, 4);
    for row in &mut data.player_matches {
        if row.member_id == "member-0" {
            // Keep non-arrivals as a distinct baseline and both finishes among arrivals.
            row.incidents.destination = i32::from(row.rank < 4);
            row.incidents.minus_station = i32::from(row.rank > 2);
        }
    }
    let p = player(&data, 0)?;
    assert_eq!(source(&p, "H7")?.metric, Some(Metric::Minus));
    let branch = render(&p, "H7", "branch")?.answer;
    let avoid = branch.pointer("/actions/0").ok_or("avoid")?;
    let rush = branch.pointer("/actions/1").ok_or("rush")?;
    assert!(prose(avoid, "when")?.contains("最終手番"));
    assert!(prose(avoid, "when")?.contains("近道でも先着できそうにない"));
    assert!(prose(avoid, "choose")?.contains("近道を見送り"));
    assert!(prose(avoid, "switch")?.contains("援助金が必要"));
    let condition = prose(rush, "when")?;
    assert!(
        condition.contains("次の手番も残り")
            && condition.contains("下位回避")
            && condition.contains("逆転優勝")
    );
    assert!(condition.contains("援助金が必要") && condition.contains("移動費"));
    let stop = prose(rush, "switch")?;
    for change in [
        "援助金が要らなくなったら",
        "遠回りで間に合う",
        "近道でも先着できそうにない",
        "移動費や次の手番",
    ] {
        assert!(stop.contains(change), "missing stop condition: {change}");
    }
    let trade = render(&p, "H7", "tradeoff")?.answer;
    assert_eq!(trade.get("actions"), branch.get("actions"));
    assert_eq!(trade.get("presentation"), Some(&json!("list")));
    // Available cash or a rival's position can change even at constant revenue.
    let switch = prose(avoid, "switch")?;
    assert!(switch.contains("移動費を残せて") && switch.contains("近道でしか"));
    assert!(!switch.contains("収益が減って"));
    let single = render(&p, "H7", "single")?.answer;
    assert_eq!(single.pointer("/actions/0"), Some(avoid));
    let why = prose(&single, "reasoning")?;
    assert!(why.contains("下位") && why.contains("夏より冬") && why.contains("止まると支出"));
    assert!(prose(&branch, "check")?.contains("到着しなかった試合"));
    assert!(prose(&branch, "reasoning")?.contains("旧目的地は追いません"));
    Ok(())
}

#[test]
fn post_match_checks_keep_the_original_split_and_metric() -> Test {
    let mut data = fixture(8, 4);
    let no_metric = player(&data, 0)?;
    let both = source(&no_metric, "H2")?;
    assert_eq!(both.metric, None);
    assert_eq!(both.input.get("reason"), Some(&json!("excluded")));
    assert_eq!(both.input.get("counts"), Some(&json!([16, 16])));
    let hold = render(&no_metric, "H2", "single")?.answer;
    let recheck = prose(&hold, "check")?;
    assert!(recheck.contains("目的地に着かなかった試合") && recheck.contains("平均順位"));
    assert!(!recheck.contains("何戦あるか"));

    for row in &mut data.player_matches {
        if row.member_id == "member-0" {
            row.incidents.minus_station = 2 * i32::from(row.rank > 2);
        }
    }
    let p = player(&data, 0)?;
    let minus = render(&p, "X-M", "branch")?.answer;
    let check = prose(&minus, "check")?;
    assert!(check.contains("同じ相手より上位") && check.contains("停車回数が少ない"));
    Ok(())
}

#[test]
fn same_metric_can_lead_to_different_questions_without_changing_the_proof() -> Test {
    let mut data = fixture(8, 4);
    for row in &mut data.player_matches {
        if row.member_id == "member-0" {
            row.incidents.destination = i32::from(row.rank == 1);
            row.incidents.suri_no_ginji = i32::from(row.rank != 2);
            row.revenue_man_yen = if row.rank <= 2 { 400 } else { 0 };
        }
    }
    let p = player(&data, 0)?;
    let play = |choice: &str| {
        p.validate(p.binding(), &json!({"ref":choice,"presentation":"branch"}))
            .map_err(|e| format!("{choice}: {e:?}"))
    };
    let win = play("H2/r-win")?;
    let place = play("H2/r-place")?;
    let rival = play("Y-R/r-rival")?;
    assert_eq!(win.citations, place.citations);
    let body = prose(&win.answer, "observation")?;
    assert_eq!(body, prose(&place.answer, "observation")?);
    assert!(body.contains("物件収益順位を手掛かりに") || body.contains("物件収益順位だけです"));
    assert!(body.contains("マイナス駅停車回数") && body.contains("カード売り場停車回数"));
    assert_ne!(rival.citations, place.citations);
    assert_eq!(win.answer.get("check"), place.answer.get("check"));
    assert_ne!(rival.answer.get("check"), place.answer.get("check"));
    assert!(prose(&win.answer, "question")?.contains("首位"));
    assert!(prose(&place.answer, "observation")?.contains("すべて2位"));
    for other in [&place, &rival] {
        for field in ["question", "headline", "mechanism", "alternative"] {
            assert_ne!(prose(&win.answer, field)?, prose(&other.answer, field)?);
        }
        assert_ne!(
            win.answer.pointer("/actions/0/when"),
            other.answer.pointer("/actions/0/when")
        );
        assert_ne!(
            win.answer.pointer("/actions/0/choose"),
            other.answer.pointer("/actions/0/choose")
        );
    }
    for mixed in [
        "H2",
        "H2/r-rival",
        "Y-R/r-place",
        "Y-R/r-win",
        "H2/r-win/other",
    ] {
        assert!(play(mixed).is_err(), "{mixed}");
    }
    Ok(())
}

#[test]
fn the_turn_to_watch_follows_the_condition_not_the_players_identity() -> Test {
    for seat in [2, 3] {
        let mut input = topical(false);
        for (n, game) in (0..).zip(input.player_matches.as_chunks_mut::<4>().0.iter_mut()) {
            // Only the third game in each event puts this player in the
            // other seat. It always ends in first for this fixture.
            let first = if n % 4 == 2 { 1 } else { seat };
            for (i, row) in (0..4).zip(game) {
                row.play_order = 1 + (first - 1 + i) % 4;
            }
        }
        let p = player(&input, 0)?;
        let reading = render(&p, "H4", "branch")?;
        let turn = format!("{seat}番手");
        assert!(prose(&reading.answer, "observation")?.contains(&turn));
        assert!(
            reading
                .citations
                .first()
                .and_then(|c| c.get("label"))
                .and_then(Value::as_str)
                .is_some_and(|s| s.contains(&turn))
        );
    }
    Ok(())
}

#[test]
fn only_the_selected_split_is_rendered_and_only_totals_are_sent() -> Test {
    let mut input = topical(true);
    let baseline = player(&input, 0)?;
    assert!(source(&baseline, "N-S")?.related.is_none());
    for row in &mut input.player_matches {
        // Repeat stops in one game, and give every peer stops in every game.
        row.incidents.card_station = if row.member_id != "member-0" || row.match_no_in_event == 1 {
            3
        } else {
            0
        };
    }
    let p = player(&input, 0)?;
    for key in ["choices", "priority"] {
        assert_eq!(baseline.request.input.get(key), p.request.input.get(key));
    }
    assert!(
        p.request
            .input
            .pointer("/evidence/N-S/facts/related")
            .is_none()
    );
    assert_eq!(
        p.request.input.pointer("/evidence/P-S/facts/related"),
        Some(&json!(["カード駅に停車", 8, 32]))
    );
    let answer = proposal(&p, "N-S")?;
    let text = prose(&answer, "observation")?;
    assert!(text.contains("カード駅に停車したのは入賞した16戦中8戦、下位の16戦中0戦"));
    assert_eq!(text.matches("カード駅に停車したのは").count(), 1);
    assert!(
        p.sources
            .values()
            .filter(|s| s.usage != EvidenceUse::Action)
            .all(|s| s.related.is_none() && s.input.get("related").is_none())
    );
    for row in &mut input.player_matches {
        row.incidents.card_station = 1;
    }
    let constant = player(&input, 0)?;
    assert_eq!(proposal(&constant, "N-S")?, proposal(&baseline, "N-S")?);
    assert!(source(&constant, "N-S")?.related.is_none());
    Ok(())
}

#[test]
fn equal_related_frequencies_are_not_an_extra_vote_for_a_paired_claim() -> Test {
    let mut input = topical(false);
    for row in &mut input.player_matches {
        row.incidents.card_shop =
            i32::from(row.member_id == "member-0" && row.match_no_in_event <= 2);
    }
    let p = player(&input, 0)?;
    let answer = render(&p, "X-R", "single")?.answer;
    assert!(
        prose(&answer, "observation")?
            .contains("カード売り場に停車したのは相手より上位の16戦中8戦、相手より下位の16戦中8戦")
    );
    assert!(
        p.request
            .input
            .pointer("/evidence/X-R/facts/related")
            .is_none()
    );
    Ok(())
}
