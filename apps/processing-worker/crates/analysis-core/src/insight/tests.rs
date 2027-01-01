#![expect(
    clippy::panic_in_result_fn,
    reason = "test setup propagates fixture errors while assertions identify the failing public contract"
)]

mod knowledge;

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
    scenario(false)
}

fn matches_for(hold: bool) -> AnalysisInput {
    // The subject and a third player tie for revenue. Reverse the trend
    // on the last two games to provide a real counterexample.
    let player_matches = (0..8)
        .flat_map(|game| {
            let top_two = game % 2 == 0;
            let aligned = top_two != (game >= 6);
            (0..4).map(move |player| {
                let rank = match player {
                    0 if top_two => 1,
                    0 => 4,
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
                    revenue_man_yen: if hold { 100 } else { revenue },
                    incidents: IncidentCounts {
                        card_shop: i32::from(!hold && player == 0 && top_two),
                        destination: if hold {
                            0
                        } else {
                            match player {
                                0 => i32::from(top_two),
                                1 => (game / 2) % 2,
                                _ => 0,
                            }
                        },
                        ..IncidentCounts::default()
                    },
                }
            })
        })
        .collect();
    AnalysisInput {
        game_title_id: "local-title".into(),
        input_revision: 7,
        player_matches,
    }
}

fn scenario(hold: bool) -> Trial {
    let names = ["あおい", "ハル", "カエデ", "ソラ"]
        .into_iter()
        .enumerate()
        .map(|(index, display)| (format!("local-player-{index}"), display.to_owned()))
        .collect::<BTreeMap<_, _>>();
    let data = matches_for(hold);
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
            ComputedResourceKind::MatchContext { .. } => {
                let mut context = entry.payload;
                let game = context.get_mut("match").and_then(Value::as_object_mut);
                if let Some(game) = game {
                    game.insert("map".into(), json!("東日本"));
                    game.insert("seasonIndex".into(), json!(1));
                    game.insert(
                        "matchNoInEvent".into(),
                        json!(1 + result.contexts.len() % 2),
                    );
                }
                result.contexts.push(context);
            }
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
fn wrong_scope_tampered_examples_and_stale_artifacts_are_rejected() -> Result<(), PrepareError> {
    let mut scenario = trial();
    let original = scenario.prepare()?;
    scenario.target.artifact = "other-artifact".into();
    let next = scenario.prepare()?;
    assert_eq!(
        next.validate(
            original.binding(),
            &json!({"ref":"X-D/race","presentation":"single"})
        )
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
    assert!(
        revised
            .validate(
                original.binding(),
                &json!({"ref":"X-D/race","presentation":"single"})
            )
            .is_err()
    );
    Ok(())
}

#[test]
fn s5_inconsistent_rank_order_layer_or_means_cannot_reach_a_reading() -> Result<(), PrepareError> {
    let bad = PrepareError::Evidence;
    for (path, replacement) in [
        ("/match/players/2/rank", json!(1)),
        ("/match/players/2/playOrder", json!(1)),
        ("/match/players/2/revenueRank", json!(1.7)),
    ] {
        let mut t = trial();
        *t.contexts
            .first_mut()
            .and_then(|m| m.pointer_mut(path))
            .ok_or(bad)? = replacement;
        assert_eq!(t.prepare().err(), Some(bad), "{path}");
    }
    let change = |value: &mut Value| -> Result<(), PrepareError> {
        *value = json!(value.as_f64().ok_or(bad)? + 0.5);
        Ok(())
    };
    let mut layer = trial();
    change(
        layer
            .aggregate
            .pointer_mut("/expectedRankGap/layers/0/expectedRank")
            .ok_or(bad)?,
    )?;
    assert_eq!(layer.prepare().err(), Some(bad), "published layer");
    for path in [
        "ahead/subjectMean",
        "behind/opponentMean",
        "ahead/gapMean",
        "contrast",
    ] {
        let mut t = trial();
        change(
            t.review
                .pointer_mut(&format!("/opponentComparisons/0/metrics/0/{path}"))
                .ok_or(bad)?,
        )?;
        assert_eq!(t.prepare().err(), Some(bad), "{path}");
    }
    for key in ["positiveMean", "negativeMean"] {
        let mut t = trial();
        let chosen = t
            .review
            .pointer_mut("/playbookByPlayer/0/comparisons")
            .and_then(Value::as_array_mut)
            .ok_or(bad)?
            .iter_mut()
            .filter_map(|v| v.get_mut("metrics").and_then(Value::as_array_mut))
            .flatten()
            .find(|m| m.get("decision").is_some_and(|d| d == "selected"))
            .ok_or(bad)?;
        change(chosen.get_mut(key).ok_or(bad)?)?;
        assert_eq!(t.prepare().err(), Some(bad), "{key}");
    }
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
fn only_allowed_facts_cross_the_generation_boundary() -> Result<(), PrepareError> {
    let mut fixture = trial();
    let original = fixture.prepare()?;
    fixture
        .aggregate
        .as_object_mut()
        .ok_or(PrepareError::Evidence)?
        .insert("hasMemo".into(), json!("local-notes"));
    let p = fixture.prepare()?;
    assert_eq!(original.binding(), p.binding());
    let wire = json!(p.request()).to_string();
    for forbidden in [
        "local-",
        "2026-01-",
        "matchId",
        "sourceMatchRevision",
        "hasMemo",
        "owner",
        "playedAt",
        "noteUpdatedAt",
    ] {
        assert!(!wire.contains(forbidden), "{forbidden}");
    }
    assert_eq!(
        p.request().input.pointer("/scope/peers"),
        Some(&json!({"X":"ハル","Y":"カエデ","Z":"ソラ"}))
    );
    // The first two games share an event. Revenue is tied for first;
    // the destination and shop columns surround the zero minus count.
    let input = &p.request().input;
    assert_eq!(
        input.pointer("/history/recent/0"),
        Some(&json!([1, 1, 1, 1.5, 1, 0, 1]))
    );
    assert_eq!(
        input.pointer("/history/recent/1"),
        Some(&json!([1, 1, 4, 3.5, 0, 0, 0]))
    );
    assert_eq!(
        input.pointer("/history/byOrder/0"),
        Some(&json!([8, 2.5, 0.5]))
    );
    assert_eq!(
        input.pointer("/history/byOrder/1"),
        Some(&json!([0, null, null]))
    );
    assert_eq!(
        input.pointer("/scope/outcomes"),
        Some(&json!([8, 4, [4, 0.5], [0, 0.0], [4, 0.5]]))
    );
    let h1 = p.sources.get("H1").ok_or(PrepareError::Evidence)?;
    assert_eq!(h1.input.get("quality"), Some(&json!("reference")));
    assert!(
        h1.citation
            .get("comparison")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("8戦未満"))
    );
    assert_eq!(
        p.request().input.pointer("/history/achievements"),
        Some(&Value::Null)
    );
    assert_eq!(p.sources.len(), 22);
    let material = p
        .request()
        .input
        .get("evidence")
        .and_then(Value::as_object)
        .ok_or(PrepareError::Evidence)?;
    assert_eq!(p.choices.len(), material.len());
    for (id, evidence) in material {
        assert!(p.choices.contains(id));
        assert_eq!(evidence.pointer("/facts/use"), Some(&json!(true)));
    }
    assert!(p.request().input.get("standard").is_none());
    assert!(p.request().input.get("opponents").is_none());
    assert_eq!(
        p.sources.get("H3").and_then(|s| s.citation.get("label")),
        Some(&json!("総資産が本人の下位25%水準以下"))
    );
    Ok(())
}

#[test]
fn s5_directed_comparison_is_bound_to_one_verified_decision() -> Result<(), PrepareError> {
    let p = trial().prepare()?;
    let raw = json!({"ref":"X-D/race","presentation":"branch"});
    let reading = p
        .validate(p.binding(), &raw)
        .map_err(|_err| PrepareError::Evidence)?;
    let citation = reading.citations.first().ok_or(PrepareError::Evidence)?;
    assert_eq!(citation.pointer("/groups/0/mean"), Some(&json!(0.5)));
    assert_eq!(citation.pointer("/groups/1/mean"), Some(&json!(-0.5)));
    assert_eq!(
        citation.get("label"),
        Some(&json!("ハルとの目的地到着回数の差"))
    );
    assert_eq!(citation.get("unit"), Some(&json!("差（回）")));
    let (summary, detail) = citation
        .get("comparison")
        .and_then(Value::as_str)
        .and_then(|text| text.split_once("\n\n"))
        .ok_or(PrepareError::Evidence)?;
    assert!(summary.contains("最終順位") && summary.contains("多ければ＋"));
    assert!(!summary.contains("開催"));
    assert!(detail.contains("同じ開催内") && detail.contains("開催を一つずつ除いて"));
    assert!(
        reading
            .answer
            .get("observation")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("ハル") && s.contains("到着") && s.contains("多"))
    );
    assert_eq!(
        reading.answer.pointer("/actions/1/refs"),
        Some(&json!(["X-D"]))
    );
    for (key, value) in [
        ("observation", json!("到着回数の差は逆に不利でした。")),
        ("opponent", json!("カエデ")),
        ("unit", json!("万円")),
        ("groups", json!(["入賞", "下位"])),
        ("evidence", json!(["Y-D"])),
        ("sourceMatchRevision", json!("2")),
        ("hold", json!("差はありません。")),
    ] {
        let mut modified = raw.clone();
        modified
            .as_object_mut()
            .ok_or(PrepareError::Evidence)?
            .insert(key.to_owned(), value);
        assert!(p.validate(p.binding(), &modified).is_err());
    }
    for id in ["X-M", "H5", "unknown"] {
        assert!(
            p.validate(p.binding(), &json!({"ref":id,"presentation":"branch"}))
                .is_err()
        );
    }
    Ok(())
}

#[test]
fn s6_unrecorded_purchases_order_and_circular_actions_are_never_published()
-> Result<(), PrepareError> {
    let mut fixture = trial();
    let p = fixture.prepare()?;
    let raw = json!({"ref":"P-S/detour","presentation":"single"});
    let reading = p
        .validate(p.binding(), &raw)
        .map_err(|_err| PrepareError::Evidence)?;
    assert!(
        reading
            .answer
            .get("observation")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("売り場") && !s.contains("購入"))
    );
    assert!(
        reading
            .answer
            .get("limitations")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("順序"))
    );
    for time in ["先着前", "先着後"] {
        for context in &mut fixture.contexts {
            context
                .get_mut("match")
                .and_then(Value::as_object_mut)
                .ok_or(PrepareError::Evidence)?
                .insert("unobserved".into(), json!(time));
        }
        let other = fixture.prepare()?;
        assert_eq!(other.binding(), p.binding());
        assert_eq!(
            json!(other.validate(p.binding(), &raw).ok()),
            json!(p.validate(p.binding(), &raw).ok())
        );
    }
    for field in [
        "headline",
        "mechanism",
        "alternative",
        "basis",
        "reasoning",
        "actions",
        "check",
        "question",
        "reviews",
        "hold",
    ] {
        for text in [
            "先着前に売り場で買ったカードが勝因でした。",
            "カードを使いました。",
            "先着できるなら先着を狙います。",
            "冬眠カードを使います。",
        ] {
            let mut payload = raw.clone();
            payload
                .as_object_mut()
                .ok_or(PrepareError::Evidence)?
                .insert(field.to_owned(), json!(text));
            assert!(p.validate(p.binding(), &payload).is_err());
        }
    }
    assert!(
        p.validate(
            p.binding(),
            &json!({"reviews":[],"answer":{"status":"proposal","evidence":["P-S"]}})
        )
        .is_err()
    );
    Ok(())
}

#[test]
fn fixed_shapes_and_hold_are_distinct_from_invalid_output() -> Result<(), PrepareError> {
    let p = trial().prepare()?;
    for (hint, layout, n) in [
        ("branch", "branch", 2),
        ("single", "list", 2),
        ("tradeoff", "list", 2),
        ("list", "list", 2),
        ("other", "list", 2),
    ] {
        let result = p
            .validate(p.binding(), &json!({"ref":"X-D/race","presentation":hint}))
            .map_err(|_err| PrepareError::Evidence)?;
        assert_eq!(result.answer.get("presentation"), Some(&json!(layout)));
        assert_eq!(
            result
                .answer
                .get("actions")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(n)
        );
    }
    assert!(
        p.validate(
            p.binding(),
            &json!({"ref":"X-D/race","presentation":"<tag>"})
        )
        .is_err()
    );
    let held = scenario(true).prepare()?;
    assert_eq!(held.request().input.get("hold"), Some(&json!(true)));
    assert_eq!(held.choices.len(), 22);
    assert!(
        held.validate(
            held.binding(),
            &json!({"ref":"X-M","presentation":"tradeoff"})
        )
        .is_err()
    );
    assert_eq!(
        held.request()
            .schema
            .pointer("/properties/presentation/enum"),
        Some(&json!(["single"]))
    );
    for id in ["H5", "X-M"] {
        let result = held
            .validate(held.binding(), &json!({"ref":id,"presentation":"single"}))
            .map_err(|_err| PrepareError::Evidence)?;
        assert_eq!(result.answer.get("status"), Some(&json!("hold")));
        assert_eq!(result.answer.get("holdRefs"), Some(&json!([id])));
        let detail = &held
            .sources
            .get(id)
            .ok_or(PrepareError::Evidence)?
            .statement;
        assert_eq!(
            result.answer.get("hold"),
            Some(&json!(format!(
                "今回は提案の条件を満たす指標がありません。{detail}"
            )))
        );
        assert!(result.answer.get("actions").is_none());
        if id == "H5" {
            let check = result
                .answer
                .get("check")
                .and_then(Value::as_str)
                .ok_or(PrepareError::Evidence)?;
            assert!(check.contains("銀次") && check.contains("入賞") && check.contains("下位"));
        }
    }
    assert!(
        held.validate(held.binding(), &json!({"ref":"fake"}))
            .is_err()
    );
    Ok(())
}

#[test]
fn no_standard_card_still_allows_a_verified_shop_comparison()
-> Result<(), Box<dyn std::error::Error>> {
    // Alternating upper and lower finishes prevent a post-loss split.
    // Every game has the same turn order and tied revenue. H2 covers the
    // entire baseline, so its symptom relative to that baseline is zero.
    let mut data = super::facts::fixture(8, 4);
    for row in &mut data.player_matches {
        let player = row
            .member_id
            .strip_prefix("member-")
            .ok_or("id")?
            .parse::<i32>()?;
        let start = match row.match_no_in_event {
            1 => 0,
            2 => 3,
            3 => 1,
            _ => 2,
        };
        row.rank = 1 + (start + player) % 4;
        row.play_order = player + 1;
        row.total_assets_man_yen = 1000 - 100 * row.rank;
        row.incidents.card_shop = i32::from(player == 0 && row.rank <= 2);
    }
    let scope = compute_all(&data)
        .into_iter()
        .find(|r| r.scope == ScopeRef::Overall && matches!(r.kind, ComputedResourceKind::Review))
        .ok_or("review")?;
    let player = scope
        .payload
        .pointer("/playbookByPlayer/0")
        .ok_or("subject")?;
    assert_eq!(player.get("primaryCard"), Some(&Value::Null));
    assert_eq!(player.get("secondaryCards"), Some(&json!([])));
    let prepared = super::audit::synthetic(&data, "member-0", ["甲", "乙", "丙", "丁"])?;
    assert_eq!(prepared.choices.first().map(String::as_str), Some("N-S"));
    assert!(!prepared.choices.iter().any(|id| id.starts_with('H')));
    let result = prepared
        .validate(
            prepared.binding(),
            &json!({"ref":"N-S/reach-property","presentation":"branch"}),
        )
        .map_err(|error| format!("missing proposal: {error:?}"))?;
    assert_eq!(result.answer.get("status"), Some(&json!("proposal")));
    assert!(
        result
            .answer
            .get("check")
            .and_then(Value::as_str)
            .is_some_and(|s| s.contains("目的地に着かなかった") && s.contains("売り場"))
    );
    Ok(())
}

#[test]
fn swapped_valid_results_cannot_be_reused_in_the_wrong_groups() -> Result<(), PrepareError> {
    let mut switched = trial();
    let pair = switched
        .review
        .get_mut("opponentComparisons")
        .and_then(Value::as_array_mut)
        .ok_or(PrepareError::Evidence)?
        .iter_mut()
        .filter_map(|row| row.get_mut("metrics").and_then(Value::as_array_mut))
        .flatten()
        .find_map(|m| m.get_mut("support").and_then(Value::as_object_mut))
        .ok_or(PrepareError::Evidence)?;
    let ahead = pair.remove("ahead").ok_or(PrepareError::Evidence)?;
    let behind = pair
        .insert("behind".to_owned(), ahead)
        .ok_or(PrepareError::Evidence)?;
    pair.insert("ahead".to_owned(), behind);
    assert_eq!(switched.prepare().err(), Some(PrepareError::Evidence));
    Ok(())
}

#[test]
fn win_split_keeps_the_supporting_move_and_follow_up_aligned()
-> Result<(), Box<dyn std::error::Error>> {
    for shop in [true, false] {
        let mut input = super::facts::fixture(8, 4);
        for row in &mut input.player_matches {
            if row.member_id == "member-0" {
                row.revenue_man_yen = if row.rank % 2 == 1 { 200 } else { 0 };
                row.incidents.card_shop = i32::from(shop && row.rank == 1);
                row.incidents.minus_station = i32::from(!shop && row.rank != 1);
                row.incidents.destination = i32::from(!shop && row.rank == 3);
            }
        }
        let p = super::audit::synthetic(&input, "member-0", ["甲", "乙", "丙", "丁"])?;
        let metric = if shop { "売り場" } else { "マイナス駅" };
        for layout in ["single", "branch", "tradeoff", "list"] {
            let answer = p
                .validate(
                    p.binding(),
                    &json!({"ref":p.first_choice("H1"),"presentation":layout}),
                )
                .map_err(|e| format!("{metric}: {e:?}"))?
                .answer;
            let text = |path| {
                answer
                    .pointer(path)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
            };
            assert!(text("/observation").contains(metric));
            assert!(text("/check").contains(metric) && text("/check").contains("優勝を逃した"));
            assert!(text("/actions/0/goal").contains("優勝"));
            let when = text("/actions/0/when");
            if shop {
                assert!(when.contains("手番も残り"));
            } else {
                assert!(
                    text("/observation")
                        .contains("目的地に到着したのは優勝した8戦中0戦、優勝以外の8戦中8戦")
                );
                // Avoiding a pointless expense can also be the last move.
                // A shortcut only pays off if we still get a chance to arrive.
                assert!(when.contains("最終手番で近づくだけ"));
                assert!(text("/actions/0/switch").contains("次に先着を争え"));
            }
            assert!(text("/actions/1/goal").contains(if shop { "首位" } else { "優勝" }));
            assert_ne!(text("/actions/0/when"), text("/actions/1/when"));
        }
    }
    Ok(())
}

#[test]
fn matching_negative_slices_are_not_reversals() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = super::facts::fixture(8, 4);
    for row in &mut input.player_matches {
        row.incidents.card_shop = i32::from(row.member_id == "member-0" && row.rank > 2);
    }
    let p = super::audit::synthetic(&input, "member-0", ["甲", "乙", "丙", "丁"])?;
    let fact = p.sources.get("P-S").ok_or("shop")?;
    assert_eq!(fact.input.get("contrast"), Some(&json!(-1.0)));
    let detail = fact
        .citation
        .get("comparison")
        .and_then(Value::as_str)
        .ok_or("detail")?;
    assert!(!detail.contains("逆転") && !detail.contains("全体と逆"));
    assert!(detail.contains("負8") && detail.contains("-1.00回"));
    assert!(fact.statement.contains("少なめ") && fact.statement.contains("見送ります"));
    Ok(())
}

#[test]
fn priority_partitions_exactly_the_permitted_evidence_before_plan_expansion()
-> Result<(), Box<dyn std::error::Error>> {
    for hold in [false, true] {
        let p = scenario(hold).prepare()?;
        let request = p.request();
        let input = &request.input;
        let groups: Vec<Vec<String>> =
            serde_json::from_value(input.get("priority").ok_or("missing priorities")?.clone())?;
        assert!(groups.iter().all(|g| !g.is_empty()));
        let ordered = groups.into_iter().flatten().collect::<Vec<_>>();
        assert_eq!(ordered, p.choices);
        let evidence = input
            .get("evidence")
            .and_then(Value::as_object)
            .ok_or("missing evidence")?;
        let mut keys = ordered.clone();
        keys.sort();
        assert!(keys.iter().eq(evidence.keys()));
        let refs: Vec<String> =
            serde_json::from_value(input.get("choices").ok_or("missing choices")?.clone())?;
        assert_eq!(
            input.get("choices"),
            request.schema.pointer("/properties/ref/enum")
        );
        let mut expanded = refs
            .iter()
            .map(|key| key.split_once('/').map_or(key.as_str(), |(id, _)| id))
            .collect::<Vec<_>>();
        expanded.dedup();
        assert_eq!(expanded, ordered);
    }
    Ok(())
}

#[test]
fn final_text_limit_includes_the_explanation_in_utf8_bytes() -> Result<(), PrepareError> {
    for (hold, id) in [(false, "X-D"), (true, "H5")] {
        let mut p = scenario(hold).prepare()?;
        let raw = json!({"ref":p.first_choice(id),"presentation":"single"});
        let field = if hold { "hold" } else { "observation" };
        let read = |data: &Prepared| data.validate(data.binding(), &raw);
        if !hold {
            let result = read(&p).map_err(|_err| PrepareError::Evidence)?;
            let full = result
                .answer
                .get(field)
                .and_then(Value::as_str)
                .ok_or(PrepareError::Evidence)?;
            assert!(full.contains("カード売り場に停車したのは"));
            let source = p.sources.get_mut(id).ok_or(PrepareError::Evidence)?;
            let pad = super::MAX_TEXT_BYTES
                .checked_sub(full.len())
                .ok_or(PrepareError::Evidence)?;
            source.statement.push_str(&"a".repeat(pad + 1));
            let short = read(&p).map_err(|_err| PrepareError::Evidence)?;
            assert!(
                short
                    .answer
                    .get(field)
                    .and_then(Value::as_str)
                    .is_some_and(|text| !text.contains("カード売り場に停車したのは"))
            );
        }
        let result = read(&p).map_err(|_err| PrepareError::Evidence)?;
        let size = result
            .answer
            .get(field)
            .and_then(Value::as_str)
            .ok_or(PrepareError::Evidence)?
            .len();
        let pad = super::MAX_TEXT_BYTES
            .checked_sub(size)
            .ok_or(PrepareError::Evidence)?;
        p.sources
            .get_mut(id)
            .ok_or(PrepareError::Evidence)?
            .statement
            .push_str(&"x".repeat(pad));
        assert!(read(&p).is_ok());
        p.sources
            .get_mut(id)
            .ok_or(PrepareError::Evidence)?
            .statement
            .push('差');
        assert!(read(&p).is_err_and(|r| r.field == field && r.code == "length"));
    }
    Ok(())
}
