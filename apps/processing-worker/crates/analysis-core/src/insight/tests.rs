#![expect(
    clippy::panic_in_result_fn,
    reason = "test setup propagates fixture errors while assertions identify the failing public contract"
)]

use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{PrepareError, Prepared, Rules, Snapshot, Target, prepare};
use crate::{
    compute::{ComputedResourceKind, compute_all},
    contract::ScopeRef,
    model::{AnalysisInput, IncidentCounts, PlayerMatchInput},
};

struct Trial {
    target: Target,
    review: Value,
    aggregate: Value,
    contexts: Vec<Value>,
}

fn trial() -> Trial {
    trial_with_top_two([1, 2])
}

fn trial_with_top_two([subject, haru]: [i32; 2]) -> Trial {
    let names = ["あおい", "ハル", "カエデ", "ソラ"]
        .into_iter()
        .enumerate()
        .map(|(index, display)| (format!("local-player-{index}"), display.to_owned()))
        .collect::<BTreeMap<_, _>>();
    // The subject and a third player tie for revenue. Reverse the trend
    // on the last two games to provide a real counterexample.
    let player_matches = (0..8)
        .flat_map(|game| {
            let top_two = game % 2 == 0;
            let aligned = top_two != (game >= 6);
            (0..4).map(move |player| {
                let rank = match player {
                    0 if top_two => subject,
                    0 => 4,
                    1 if top_two => haru,
                    1 => 2,
                    2 if top_two => 4,
                    2 => 1,
                    _ => 3,
                };
                let revenue = match player {
                    0 | 2 if aligned => 200,
                    0 | 2 => 0,
                    1 => 100,
                    _ => 50,
                };
                PlayerMatchInput {
                    match_id: format!("local-game-{game}"),
                    match_revision: 1,
                    played_at: format!("2026-01-0{}T00:00:00.000000Z", game + 1),
                    held_event_id: format!("local-event-{}", game / 2),
                    match_no_in_event: game % 2 + 1,
                    season_master_id: "local-season".into(),
                    map_master_id: "local-map".into(),
                    owner_member_id: "local-player-0".into(),
                    member_id: format!("local-player-{player}"),
                    play_order: player + 1,
                    rank,
                    total_assets_man_yen: 1000 - rank * 100,
                    revenue_man_yen: revenue,
                    incidents: IncidentCounts {
                        destination: i32::from((player == 0) == aligned),
                        ..IncidentCounts::default()
                    },
                }
            })
        })
        .collect();
    let data = AnalysisInput {
        game_title_id: "local-title".into(),
        input_revision: 7,
        player_matches,
    };
    let target = Target {
        rule_set: Rules::Momotetsu2OneYear,
        artifact: "local-artifact".into(),
        scope: ScopeRef::Season {
            season_master_id: "local-season".into(),
        },
        map: None,
        subject: "local-player-0".into(),
        names,
    };
    let mut result = Trial {
        target,
        aggregate: Value::Null,
        review: Value::Null,
        contexts: Vec::new(),
    };
    for entry in compute_all(&data)
        .into_iter()
        .filter(|e| e.scope == result.target.scope)
    {
        match entry.kind {
            ComputedResourceKind::Review => result.review = entry.payload,
            ComputedResourceKind::Aggregate => result.aggregate = entry.payload,
            ComputedResourceKind::MatchContext { .. } => result.contexts.push(entry.payload),
            ComputedResourceKind::Drilldown { .. }
            | ComputedResourceKind::OutlookReference { .. }
            | ComputedResourceKind::OutlookSummary
            | ComputedResourceKind::Achievements => {}
        }
    }
    result
}

impl Trial {
    fn prepare(&self) -> Result<Prepared, PrepareError> {
        let contexts = self
            .contexts
            .iter()
            .cloned()
            .map(serde_json::from_value)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_err| PrepareError::Evidence)?;
        prepare(
            &self.target,
            Snapshot {
                game_title_id: "local-title",
                input_revision: 7,
                aggregate: &self.aggregate,
                review: &self.review,
                contexts: &contexts,
                achievements: Some(&json!({"gameTitleId":"local-wrong-title","summaries":[]})),
            },
        )
    }
}

fn proposal(p: &Prepared) -> Value {
    let condition = p.primary.as_deref().unwrap_or("H5");
    json!({
        "reviews":[{"condition":condition,"refs":[condition],"verdict":"保留","judgment":"まだ慎重に試す段階です。","caveat":"条件の偏りがあります。"}],
        "answer":{
            "status":"proposal","presentation":"single",
            "headline":"今の先着を狙えるかでカードを使い分ける",
            "observation":"ハルより上位で終えた試合では、到着回数の差が有利でした。",
            "mechanism":"先着すれば相手の買い物の機会を減らせそうです。",
            "reasoning":"相手が先着すると、今の目的地へ近づいた意味が薄れます。",
            "alternative":"手札に余裕があった可能性もあります。",
            "question":"カードを使えば届きそうですか？","check":"到着回数を確認します。",
            "evidence":["X-D","X-R"],
            "actions":[{"when":"カードで届く","goal":"先着を狙う","choose":"目的地へ進む",
                "benefit":"援助金を得られます。","concession":"次に使う手を失います。",
                "watch":"ほかの相手の位置を見ます。","switch":"先着されたら補充を優先します。",
                "refs":["X-D"],"basis":"ハルとの到着差に注目しました。","far":"補充します。","after":"先着を急ぎます。"}]
        }
    })
}

#[test]
fn projection_preserves_ties_and_only_exports_permitted_data() -> Result<(), PrepareError> {
    let mut scenario = trial();
    scenario
        .aggregate
        .as_object_mut()
        .ok_or(PrepareError::Evidence)?
        .insert("hasMemo".into(), json!("local-notes"));
    let prepared = scenario.prepare()?;
    let request = prepared.request();
    let wire = request.input.to_string();
    for forbidden in [
        "local-",
        "2026-01-",
        "matchId",
        "sourceMatchRevision",
        "hasMemo",
        "owner",
        "\"do\":",
        "\"avoid\":",
        "\"when\":",
        "playedAt",
    ] {
        assert!(
            !wire.contains(forbidden),
            "private evidence must not reach a request"
        );
    }
    assert!(
        wire.contains("ハル"),
        "approved display names must be usable"
    );
    assert!(wire.contains("総資産が本人の下位四分位以下"));
    assert!(!wire.contains("下位25%水準"));
    assert_eq!(
        prepared
            .sources
            .get("H3")
            .and_then(|s| s.citation.get("label")),
        Some(&json!("総資産が本人の下位25%水準以下"))
    );
    assert_eq!(
        request.input.pointer("/history/achievements"),
        Some(&Value::Null)
    );
    let reading = prepared.validate(prepared.binding(), &proposal(&prepared));
    assert!(reading.is_ok(), "valid input must project: {reading:?}");
    let reading = json!(reading.ok());
    assert!(
        reading
            .pointer("/answer/limitations")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("手札") && !s.contains("開催"))
    );
    for (path, direction) in [
        ("/citations/0/comparison", "本人−相手"),
        ("/citations/1/comparison", "相手−本人"),
    ] {
        assert!(
            reading
                .pointer(path)
                .and_then(Value::as_str)
                .is_some_and(|text| text.contains(direction)
                    && text.contains("同じ開催内")
                    && text.contains("開催を一つずつ除いて"))
        );
    }
    assert_eq!(
        reading.pointer("/citations/0/groups/0/count"),
        Some(&json!(4))
    );
    assert_eq!(
        reading.pointer("/citations/0/examples/2/kind"),
        Some(&json!("counter"))
    );
    assert_eq!(
        reading.pointer("/citations/1/examples/0/value"),
        Some(&json!(1.5))
    );
    assert!(
        reading.pointer("/citations/1/examples/0/matchId").is_some(),
        "local citation must link to a match"
    );
    for field in [
        "reviews",
        "basis",
        "far",
        "after",
        "opponentComparisons",
        "playbookByPlayer",
        "peers",
        "vsSelf",
        "focus",
    ] {
        assert!(
            !reading.to_string().contains(field),
            "internal evidence is not public"
        );
    }
    Ok(())
}

#[test]
fn only_local_evidence_can_explain_event_counts_and_limitations() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    let answer = raw.get_mut("answer").ok_or(PrepareError::Evidence)?;
    answer
        .as_object_mut()
        .ok_or(PrepareError::Evidence)?
        .insert("limitations".into(), json!("両者とも過半数でした。"));
    let injected = prepared.validate(prepared.binding(), &raw);
    assert_eq!(injected.err().map(|e| e.code), Some("shape"));
    *raw.get_mut("answer").ok_or(PrepareError::Evidence)? = json!({
        "status":"hold","hold":"同じ開催では逆向きでした。","holdRefs":["X-D"],"check":"次に到着回数を確認します。"
    });
    let rejected = prepared.validate(prepared.binding(), &raw);
    assert_eq!(rejected.err().map(|e| e.code), Some("unverified_breakdown"));
    Ok(())
}

#[test]
fn a_cited_move_still_needs_to_explain_a_decision() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    *raw.pointer_mut("/answer/actions/0/when")
        .ok_or(PrepareError::Evidence)? = json!("先着に間に合う手があるとき");
    let path = "/answer/actions/0/choose";
    *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!("先着に間に合う経路を選びます。");
    let rejected = prepared.validate(prepared.binding(), &raw);
    assert_eq!(rejected.err().map(|e| e.code), Some("circular_action"));
    *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? =
        json!("寄り道を見送り、手持ちのカードで直行します。");
    assert!(prepared.validate(prepared.binding(), &raw).is_ok());
    Ok(())
}

#[test]
fn each_field_requires_its_own_source_and_safe_content() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let proposal = proposal(&prepared);
    for (path, value, code) in [
        ("/answer/actions/0/refs", json!([]), "missing_reference"),
        ("/answer/actions/0/refs", json!(["X-R"]), "metric_mismatch"),
        (
            "/answer/actions/0/refs",
            json!(["Z-D"]),
            "unrelated_reference",
        ),
        (
            "/answer/observation",
            json!("カエデとの到着差があります。"),
            "opponent_mismatch",
        ),
        (
            "/answer/evidence",
            json!(["X-D", "X-D"]),
            "duplicate_reference",
        ),
        ("/answer/evidence", json!(["H5"]), "insufficient_evidence"),
        (
            "/answer/reasoning",
            json!("開催を順に除くと差がなくなりました。"),
            "unverified_breakdown",
        ),
        (
            "/answer/alternative",
            json!("両者とも半数を超えました。"),
            "unverified_breakdown",
        ),
        ("/reviews/0/refs", json!(["X-D"]), "condition_mismatch"),
        (
            "/answer/reasoning",
            json!("収益順位が二位でした。"),
            "restricted_text",
        ),
        (
            "/answer/alternative",
            json!("収益順位が１．５位でした。"),
            "restricted_text",
        ),
        (
            "/answer/observation",
            json!("試合数が少ないです。"),
            "limitations_in_body",
        ),
        (
            "/answer/actions/0/after",
            json!("冬 眠カードを使います。"),
            "forbidden_action",
        ),
        (
            "/answer/actions/0/choose",
            json!("相手を眠らせる"),
            "forbidden_action",
        ),
        (
            "/answer/mechanism",
            json!("勝因はカードを使ったことです。"),
            "unrecorded_fact",
        ),
        ("/answer/presentation", json!({"html":"x"}), "shape"),
    ] {
        let mut raw = proposal.clone();
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = value;
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(result.err().map(|reason| reason.code), Some(code), "{path}");
    }
    Ok(())
}

#[test]
fn no_group_supports_a_hold_but_never_an_action() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    *raw.get_mut("answer").ok_or(PrepareError::Evidence)? = json!({
        "status":"hold","hold":"銀次の被害がある試合がありません。","holdRefs":["H5"],"check":"次に被害の有無を確認します。"
    });
    let hold = prepared.validate(prepared.binding(), &raw);
    assert!(hold.is_ok(), "holding is a valid decision: {hold:?}");
    *raw.pointer_mut("/answer/holdRefs")
        .ok_or(PrepareError::Evidence)? = json!(["missing"]);
    let result = prepared.validate(prepared.binding(), &raw);
    assert_eq!(result.err().map(|e| e.code), Some("unknown_reference"));
    Ok(())
}

#[test]
fn a_second_measured_difference_needs_its_own_evidence() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    for (path, invalid, valid) in [
        (
            "/answer/observation",
            "ハルを上回った試合では到着回数が多く、マイナス駅の回数が少なめでした。",
            "ハルを上回った試合では、到着回数と物件収益順位の差が有利でした。",
        ),
        (
            "/answer/actions/0/basis",
            "ハルとの到着差とカード売り場の利用回数に注目します。",
            "ハルとの到着差を重視し、売り場を経由する余裕を見ます。",
        ),
    ] {
        let mut raw = proposal(&prepared);
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!(invalid);
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(
            result.err().map(|e| e.code),
            Some("metric_mismatch"),
            "{path}"
        );
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!(valid);
        let accepted = prepared.validate(prepared.binding(), &raw);
        assert!(
            accepted.is_ok(),
            "valid distinct facts or tactical use: {accepted:?}"
        );
    }
    Ok(())
}

#[test]
fn opponent_gaps_do_not_establish_subgroup_gaps() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let cases = [
        (
            "/answer/observation",
            "目的地未達の試合に限ると、ハルより上位のときは物件収益順位の差が有利でした。",
        ),
        (
            "/answer/observation",
            "優勝した試合ではハルとの到着回数の差が有利でした。",
        ),
        (
            "/answer/observation",
            "目的地未達の全試合でハルとの物件収益順位の差が有利です。",
        ),
        (
            "/answer/actions/0/basis",
            "入賞した試合に絞ると、ハルとの到着回数の差が目立ちました。",
        ),
        (
            "/answer/actions/0/basis",
            "銀次の被害があった試合では、ハルとの到着差が大きめでした。",
        ),
        (
            "/answer/observation",
            "目的地に着けなかった試合では物件収益順位の差が有利でした。",
        ),
    ];
    for (path, words) in cases {
        let mut raw = proposal(&prepared);
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!(words);
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(
            result.err().map(|e| e.code),
            Some("condition_mismatch"),
            "{words}"
        );
    }
    Ok(())
}

#[test]
fn an_overall_comparison_can_inform_a_future_goal() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    for (path, words) in [
        (
            "/answer/observation",
            "全試合でハルより上位だったときは到着回数の差が有利でした。",
        ),
        (
            "/answer/observation",
            "ハルより下位だった試合に限ると、到着回数は少なめでした。",
        ),
        (
            "/answer/actions/0/basis",
            "優勝を狙うなら、ハルとの到着差を重視します。",
        ),
        (
            "/answer/actions/0/basis",
            "次に目的地に着けなかったときは、ハルとの到着差を見て方針を選びます。",
        ),
        (
            "/answer/actions/0/basis",
            "銀次の被害があった試合でも、次の目的地への到着を優先する手があります。",
        ),
    ] {
        let mut raw = proposal(&prepared);
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!(words);
        let actual = prepared.validate(prepared.binding(), &raw);
        assert!(actual.is_ok(), "{words}: {actual:?}");
    }
    Ok(())
}

#[test]
fn two_citations_do_not_establish_the_intersection() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    *raw.get_mut("answer").ok_or(PrepareError::Evidence)? = json!({
        "status": "hold",
        "hold": "銀次の被害があった試合では、ハルとの到着回数の差はありません。",
        "holdRefs": ["H5", "X-D"],
        "check": "銀次の被害があったときの到着回数を確認します。"
    });
    let result = prepared.validate(prepared.binding(), &raw);
    assert_eq!(result.err().map(|e| e.code), Some("condition_mismatch"));
    for words in [
        "銀次の被害があった試合では到着回数を比べられません。全試合ではハルより上位のときに到着差が有利でした。",
        "銀次の被害があった試合はなく、全試合ではハルより上位のときに到着差が有利でした。",
        "銀次の被害があった試合では、ハルとの到着差を確認できませんでした。",
        "銀次の被害があった試合では、ハルとの到着差を確認できなかった。",
    ] {
        *raw.pointer_mut("/answer/hold")
            .ok_or(PrepareError::Evidence)? = json!(words);
        let accepted = prepared.validate(prepared.binding(), &raw);
        assert!(accepted.is_ok(), "{words}: {accepted:?}");
    }
    Ok(())
}

#[test]
fn opponent_metrics_cannot_be_swapped_within_one_field() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    *raw.pointer_mut("/answer/evidence")
        .ok_or(PrepareError::Evidence)? = json!(["X-D", "Z-R"]);
    for invalid in [
        "ハルとの収益順位の差と、ソラとの到着回数の差が目立ちました。",
        "ハルとの収益順位差とソラとの到着回数の差が目立ちました。",
        "到着回数はソラより多く、物件収益順位の差はハルより有利でした。",
        "ハルを上回った試合では、収益順位の差が、ソラを上回った試合では、到着回数の差が目立ちました。",
        "ソラとハルとの到着回数の差が目立ちました。",
    ] {
        *raw.pointer_mut("/answer/observation")
            .ok_or(PrepareError::Evidence)? = json!(invalid);
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(
            result.err().map(|e| e.code),
            Some("opponent_mismatch"),
            "{invalid}"
        );
    }
    for valid in [
        "ハルとの到着回数の差と、ソラとの収益順位の差が目立ちました。",
        "ハルとの到着回数の差とソラとの収益順位差が目立ちました。",
        "到着回数はハルより多く、物件収益順位の差はソラより有利でした。",
        "ハルを上回った試合では、到着回数の差が、ソラを上回った試合では、収益順位の差が目立ちました。",
    ] {
        *raw.pointer_mut("/answer/observation")
            .ok_or(PrepareError::Evidence)? = json!(valid);
        let result = prepared.validate(prepared.binding(), &raw);
        assert!(result.is_ok(), "matched evidence: {result:?}");
    }
    Ok(())
}

#[test]
fn overlapping_names_are_resolved_before_checking_their_citations() -> Result<(), PrepareError> {
    let mut scenario = trial();
    scenario
        .target
        .names
        .insert("local-player-2".into(), "ハルカ".into());
    let prepared = scenario.prepare()?;
    let mut raw = proposal(&prepared);
    *raw.pointer_mut("/answer/observation")
        .ok_or(PrepareError::Evidence)? =
        json!("ハルカを上回った試合では、到着回数の差が有利でした。");
    let wrong = prepared.validate(prepared.binding(), &raw);
    assert_eq!(wrong.err().map(|e| e.code), Some("opponent_mismatch"));
    *raw.pointer_mut("/answer/evidence")
        .ok_or(PrepareError::Evidence)? = json!(["Y-D"]);
    *raw.pointer_mut("/answer/actions/0/refs")
        .ok_or(PrepareError::Evidence)? = json!(["Y-D"]);
    *raw.pointer_mut("/answer/actions/0/basis")
        .ok_or(PrepareError::Evidence)? = json!("ハルカとの到着差に注目しています。");
    let accepted = prepared.validate(prepared.binding(), &raw);
    assert!(
        accepted.is_ok(),
        "a distinct shorter name need not be cited: {accepted:?}"
    );
    Ok(())
}

#[test]
fn folded_labels_must_still_identify_four_distinct_players() {
    let mut fixture = trial();
    for label in ["ハ ル", "あお\u{200b}い", " \u{200d}"] {
        fixture
            .target
            .names
            .insert("local-player-2".into(), label.into());
        assert_eq!(fixture.prepare().err(), Some(PrepareError::Scope));
    }
    let names = &mut fixture.target.names;
    names.insert("local-player-1".into(), "Player 2".into());
    names.insert("local-player-2".into(), "Ｐｌａｙｅｒ２".into());
    assert_eq!(fixture.prepare().err(), Some(PrepareError::Scope));
}

#[test]
fn the_subjects_longer_name_is_not_an_opponent_reference() -> Result<(), PrepareError> {
    let mut fixture = trial();
    fixture
        .target
        .names
        .insert("local-player-0".into(), "ハルカ".into());
    let prepared = fixture.prepare()?;
    let mut raw = proposal(&prepared);
    *raw.pointer_mut("/answer/observation")
        .ok_or(PrepareError::Evidence)? =
        json!("ハルカがカエデより上位の試合では到着回数の差が有利でした。");
    *raw.pointer_mut("/answer/evidence")
        .ok_or(PrepareError::Evidence)? = json!(["Y-D"]);
    *raw.pointer_mut("/answer/actions/0/refs")
        .ok_or(PrepareError::Evidence)? = json!(["Y-D"]);
    *raw.pointer_mut("/answer/actions/0/basis")
        .ok_or(PrepareError::Evidence)? = json!("カエデとの到着差を重視します。");
    let result = prepared.validate(prepared.binding(), &raw);
    assert!(result.is_ok(), "only Kaede needs a citation: {result:?}");
    Ok(())
}

#[test]
fn display_name_digits_are_not_a_license_to_quote_numbers() -> Result<(), PrepareError> {
    let mut fixture = trial();
    let names = &mut fixture.target.names;
    names.insert("local-player-1".into(), "ハル２".into());
    names.insert("local-player-2".into(), "1".into());
    names.insert("local-player-3".into(), "H3".into());
    let prepared = fixture.prepare()?;
    let mut raw = proposal(&prepared);
    *raw.pointer_mut("/answer/observation")
        .ok_or(PrepareError::Evidence)? =
        json!("ハル２より上位の試合では、到着回数の差が有利でした。");
    *raw.pointer_mut("/answer/actions/0/basis")
        .ok_or(PrepareError::Evidence)? = json!("ハル2との到着差を重視します。");
    let result = prepared.validate(prepared.binding(), &raw);
    assert!(result.is_ok(), "digits inside an opponent name: {result:?}");
    let reading = json!(result.ok());
    assert_eq!(
        reading.pointer("/answer/observation"),
        raw.pointer("/answer/observation")
    );
    assert_eq!(
        reading.pointer("/citations/0/label"),
        Some(&json!("ハル２との目的地到着回数の差"))
    );
    for (words, code) in [
        ("ハル２とは２回の差でした。", "restricted_text"),
        ("ハル２位の記録です。", "restricted_text"),
        ("1位を狙います。", "restricted_text"),
        ("H3が参考です。", "restricted_text"),
        ("ハル２を冬眠させます。", "forbidden_action"),
    ] {
        *raw.pointer_mut("/answer/reasoning")
            .ok_or(PrepareError::Evidence)? = json!(words);
        let rejected = prepared.validate(prepared.binding(), &raw);
        assert_eq!(rejected.err().map(|e| e.code), Some(code), "{words}");
    }
    Ok(())
}

#[test]
fn a_missing_comparison_does_not_establish_a_tie() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    for refs in [json!(["H5"]), json!(["H5", "X-D"])] {
        *raw.get_mut("answer").ok_or(PrepareError::Evidence)? = json!({
            "status":"hold","hold":"銀次の被害がある試合では差がありません。",
            "holdRefs":refs,"check":"次に被害の有無を確認します。"
        });
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(result.err().map(|e| e.code), Some("insufficient_evidence"));
        for reason in [
            "銀次の被害がある試合が少なく、差がないとは言えません。",
            "銀次の被害がある試合がなく、到着回数の差を確かめられません。",
        ] {
            *raw.pointer_mut("/answer/hold")
                .ok_or(PrepareError::Evidence)? = json!(reason);
            let abstention = prepared.validate(prepared.binding(), &raw);
            assert!(abstention.is_ok(), "valid abstention: {abstention:?}");
        }
    }
    *raw.pointer_mut("/answer/hold")
        .ok_or(PrepareError::Evidence)? = json!("ハルとのマイナス駅の回数には差がありません。");
    for refs in [json!(["X-M"]), json!(["H5", "X-M"])] {
        *raw.pointer_mut("/answer/holdRefs")
            .ok_or(PrepareError::Evidence)? = refs;
        let tie = prepared.validate(prepared.binding(), &raw);
        assert!(tie.is_ok(), "actual tie: {tie:?}");
    }
    Ok(())
}

#[test]
fn equality_between_both_rank_groups_requires_equal_means() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    // Haru's destination gaps average +0.5 and -0.5. The minus-station
    // gaps are zero in both groups and cannot support a destination claim.
    for refs in [json!(["X-D"]), json!(["X-D", "X-M"])] {
        *raw.get_mut("answer").ok_or(PrepareError::Evidence)? = json!({
            "status":"hold",
            "hold":"ハルより上位の試合と下位の試合では、到着回数の平均差に差はありません。",
            "holdRefs":refs,"check":"次に到着回数を確認します。"
        });
        let rejected = prepared.validate(prepared.binding(), &raw);
        assert_eq!(
            rejected.err().map(|e| e.code),
            Some("insufficient_evidence")
        );
    }
    for words in [
        "ハルより上位の試合と下位の試合では、マイナス駅の回数に差はありません。",
        "ハルより上位の試合と下位の試合で、到着回数に差がないとは言えません。",
        "ハルより上位の試合と下位の試合で、到着回数に決定的な差はありません。",
    ] {
        *raw.pointer_mut("/answer/hold")
            .ok_or(PrepareError::Evidence)? = json!(words);
        let accepted = prepared.validate(prepared.binding(), &raw);
        assert!(accepted.is_ok(), "{words}: {accepted:?}");
    }
    Ok(())
}

#[test]
fn each_opponents_tie_requires_its_own_comparison() -> Result<(), PrepareError> {
    // The subject always finishes below Haru, but not always below Kaede.
    let prepared = trial_with_top_two([2, 1]).prepare()?;
    let mut raw = proposal(&prepared);
    *raw.get_mut("answer").ok_or(PrepareError::Evidence)? = json!({
        "status":"hold",
        "hold":"ハルとの到着回数の差はありません。カエデより上位だった試合では到着回数の差は有利でした。",
        "holdRefs":["X-D", "Y-D"],"check":"次に到着回数を確認します。"
    });
    let result = prepared.validate(prepared.binding(), &raw);
    assert_eq!(result.err().map(|e| e.code), Some("insufficient_evidence"));
    *raw.pointer_mut("/answer/holdRefs")
        .ok_or(PrepareError::Evidence)? = json!(["X-D", "Y-M"]);
    for words in [
        "ハルとの到着回数は比べられません。カエデとのマイナス駅の回数には差がありません。",
        "ハルとの到着回数は比べられない一方、カエデとのマイナス駅の回数には差がありません。",
    ] {
        *raw.pointer_mut("/answer/hold")
            .ok_or(PrepareError::Evidence)? = json!(words);
        let accepted = prepared.validate(prepared.binding(), &raw);
        assert!(accepted.is_ok(), "{words}: {accepted:?}");
    }
    Ok(())
}

#[test]
fn the_banned_card_is_rejected_across_scripts_and_separators() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    for name in [
        "冬・眠",
        "ﾄｳﾐﾝ",
        "冬\u{200d}眠",
        "とうミン",
        "ト・ウ・ミ・ン",
    ] {
        *raw.pointer_mut("/answer/actions/0/choose")
            .ok_or(PrepareError::Evidence)? = json!(format!("{name}カードを使う"));
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(
            result.err().map(|e| e.code),
            Some("forbidden_action"),
            "{name}"
        );
    }
    Ok(())
}

#[test]
fn invalid_hint_falls_back_without_losing_the_hands() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    let mut second = raw
        .pointer("/answer/actions/0")
        .ok_or(PrepareError::Evidence)?
        .clone();
    *second.get_mut("goal").ok_or(PrepareError::Evidence)? = json!("余裕を残す");
    *second.get_mut("choose").ok_or(PrepareError::Evidence)? = json!("温存する");
    raw.pointer_mut("/answer/actions")
        .and_then(Value::as_array_mut)
        .ok_or(PrepareError::Evidence)?
        .push(second);
    // A grammatical suffix and punctuation do not create a second situation.
    *raw.pointer_mut("/answer/actions/1/when")
        .ok_or(PrepareError::Evidence)? = json!("カードで届くとき。");
    for (hint, expected) in [
        ("single", "list"),
        ("branch", "list"),
        ("tradeoff", "tradeoff"),
        ("unknown", "list"),
    ] {
        *raw.pointer_mut("/answer/presentation")
            .ok_or(PrepareError::Evidence)? = json!(hint);
        let answer = prepared
            .validate(prepared.binding(), &raw)
            .ok()
            .map(|r| r.answer)
            .unwrap_or_default();
        assert_eq!(answer.get("presentation"), Some(&json!(expected)));
        assert_eq!(
            answer
                .get("actions")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(2)
        );
    }
    *raw.pointer_mut("/answer/actions/1/when")
        .ok_or(PrepareError::Evidence)? = json!("先着が難しい");
    *raw.pointer_mut("/answer/presentation")
        .ok_or(PrepareError::Evidence)? = json!("branch");
    let result = prepared.validate(prepared.binding(), &raw);
    assert_eq!(
        result
            .ok()
            .and_then(|r| r.answer.get("presentation").cloned()),
        Some(json!("branch"))
    );
    Ok(())
}

#[test]
fn wrong_scope_tampered_examples_and_stale_artifacts_are_rejected() -> Result<(), PrepareError> {
    let mut scenario = trial();
    let original = scenario.prepare()?;
    scenario.target.artifact = "other-artifact".into();
    let next = scenario.prepare()?;
    assert_eq!(
        next.validate(original.binding(), &proposal(&original))
            .err()
            .map(|e| e.code),
        Some("stale_source")
    );
    scenario.target.scope = ScopeRef::Overall;
    assert_eq!(scenario.prepare().err(), Some(PrepareError::Scope));
    scenario.target.scope = ScopeRef::Season {
        season_master_id: "local-season".into(),
    };
    for context in &mut scenario.contexts {
        let players = context
            .pointer_mut("/match/players")
            .and_then(Value::as_array_mut)
            .ok_or(PrepareError::Evidence)?;
        for player in players {
            *player
                .get_mut("revenueRank")
                .ok_or(PrepareError::Evidence)? = json!(1.0);
        }
    }
    assert_eq!(scenario.prepare().err(), Some(PrepareError::Evidence));
    Ok(())
}

#[test]
fn context_projection_requires_complete_local_identities_and_exactly_four_players()
-> Result<(), PrepareError> {
    for key in ["matchId", "sourceMatchRevision"] {
        let mut data = trial();
        let first = data
            .contexts
            .first_mut()
            .and_then(Value::as_object_mut)
            .ok_or(PrepareError::Evidence)?;
        first.remove(key);
        assert_eq!(data.prepare().err(), Some(PrepareError::Evidence));
    }
    let mut data = trial();
    let players = data
        .contexts
        .first_mut()
        .and_then(|v| v.pointer_mut("/match/players"))
        .and_then(Value::as_array_mut)
        .ok_or(PrepareError::Evidence)?;
    players.push(players.first().ok_or(PrepareError::Evidence)?.clone());
    assert_eq!(data.prepare().err(), Some(PrepareError::Evidence));
    Ok(())
}

#[test]
fn display_context_is_inert_but_a_source_revision_changes_the_binding() -> Result<(), PrepareError>
{
    let mut data = trial();
    let original = data.prepare()?;
    for context in &mut data.contexts {
        let game = context
            .get_mut("match")
            .and_then(Value::as_object_mut)
            .ok_or(PrepareError::Evidence)?;
        game.insert("features".into(), json!([{"display":"not exported"}]));
        game.insert("focusedItemIds".into(), json!(["display-only"]));
    }
    assert_eq!(data.prepare()?.binding(), original.binding());
    let rev = data
        .contexts
        .first_mut()
        .and_then(|v| v.get_mut("sourceMatchRevision"))
        .ok_or(PrepareError::Evidence)?;
    *rev = json!("987654");
    let revised = data.prepare()?;
    assert_eq!(revised.request().input, original.request().input);
    assert_ne!(revised.binding(), original.binding());
    Ok(())
}

#[test]
fn an_identifier_or_timestamp_cannot_be_used_as_a_missing_label() {
    let mut scenario = trial();
    for label in [
        "local-player-0",
        "local-artifact",
        "local-game-0",
        "local-title",
        "local-season",
        "2026-01-01T00:00:00.000000Z",
    ] {
        scenario
            .target
            .names
            .insert("local-player-0".into(), label.into());
        assert_eq!(scenario.prepare().err(), Some(PrepareError::Restricted));
    }
}

#[test]
fn reject_added_instructions_even_when_the_hint_is_unknown() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut answer = proposal(&prepared);
    let action = answer
        .pointer_mut("/answer/actions/0")
        .and_then(Value::as_object_mut)
        .ok_or(PrepareError::Evidence)?;
    action.insert("directive".into(), json!("unknown operation"));
    *answer
        .pointer_mut("/answer/presentation")
        .ok_or(PrepareError::Evidence)? = json!("unknown");
    let rejected = prepared.validate(prepared.binding(), &answer);
    assert_eq!(rejected.err().map(|e| e.code), Some("shape"));
    Ok(())
}

#[test]
fn same_scope_and_players_from_another_title_are_ineligible() -> Result<(), PrepareError> {
    let mut scenario = trial();
    *scenario
        .aggregate
        .pointer_mut("/source/gameTitleId")
        .ok_or(PrepareError::Evidence)? = json!("unrelated-game");
    assert_eq!(scenario.prepare().err(), Some(PrepareError::Scope));
    Ok(())
}

#[test]
fn changed_turn_after_publication_cannot_contradict_order_history() -> Result<(), PrepareError> {
    let mut scenario = trial();
    let context = scenario.contexts.last_mut().ok_or(PrepareError::Evidence)?;
    for p in context
        .pointer_mut("/match/players")
        .and_then(Value::as_array_mut)
        .ok_or(PrepareError::Evidence)?
    {
        let value = p.get_mut("playOrder").ok_or(PrepareError::Evidence)?;
        if *value == 1 {
            *value = json!(2);
        } else if *value == 2 {
            *value = json!(1);
        }
    }
    assert_eq!(scenario.prepare().err(), Some(PrepareError::Evidence));
    Ok(())
}

#[test]
fn player_copy_distinguishes_risk_from_outcome() -> Result<(), PrepareError> {
    let prepared = trial().prepare()?;
    let mut raw = proposal(&prepared);
    for (path, invalid, code, accepted) in [
        (
            "/answer/reasoning",
            "ハルがカードで先着できるようになると、もうこの目的地を狙えません。",
            "assumed_arrival",
            "先に動く人が先着できそうでも、外せば今の目的地を狙えます。",
        ),
        (
            "/answer/actions/0/after",
            "次の人が届きそうなら、目的地が変わります。",
            "assumed_arrival",
            "次の人が届きそうです。実際に先着されれば、目的地が変わります。",
        ),
        (
            "/answer/alternative",
            "相手が先着を狙えると、目的地は変わります。",
            "assumed_arrival",
            "相手が先着を狙える場面でも、実際に先着したときに目的地が変わります。",
        ),
        (
            "/answer/actions/0/switch",
            "直後の相手が届く見込みなら目的地は切り替わります。",
            "assumed_arrival",
            "直後の相手が届きそうでも、実際にゴールした時点で目的地が変わります。",
        ),
        (
            "/answer/check",
            "両者の比較が可能です。",
            "processing_comment",
            "次の試合後には、到着回数と相手との差を比較できます。",
        ),
        (
            "/answer/question",
            "どの手を選びますか？",
            "missing_decision",
            "今、移動カードを使うか温存するか？",
        ),
        (
            "/answer/actions/0/switch",
            "状況に応じて切り替えます。",
            "missing_trigger",
            "届きそうな相手が増えたら、補充を見送り目的地へ進みます。",
        ),
        (
            "/answer/mechanism",
            "両方とも分析できます。",
            "processing_comment",
            "直行なら、相手に先着の機会を渡さずに済むかもしれません。",
        ),
        (
            "/answer/alternative",
            "このモデルでは選択を推定していません。",
            "processing_comment",
            "手札が分からないので、その場でカードを使えたかは分かりません。",
        ),
        (
            "/answer/observation",
            "ハルは目的地を急ぐタイプです。",
            "unsupported_trait",
            "ハルを上回った試合では、到着回数の差も有利でした。",
        ),
    ] {
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!(invalid);
        let result = prepared.validate(prepared.binding(), &raw);
        assert_eq!(result.err().map(|e| e.code), Some(code), "{path}");
        *raw.pointer_mut(path).ok_or(PrepareError::Evidence)? = json!(accepted);
        let positive = prepared.validate(prepared.binding(), &raw);
        assert!(
            positive.is_ok(),
            "valid conditional or strategic detail in {path}: {positive:?}"
        );
    }
    Ok(())
}
