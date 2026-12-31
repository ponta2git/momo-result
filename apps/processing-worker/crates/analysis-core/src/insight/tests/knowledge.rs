//! Mutate the public input boundary, including plausible paraphrases outside
//! any list of banned words. These are rejected structurally, not by matching
//! a set of examples. Legality and meaning of the local prose are reviewed
//! against the synthetic positions separately.
use super::{Prepared, Rules, Value, json, scenario, trial};

type Test = Result<(), Box<dyn std::error::Error>>;

fn reading(p: &Prepared, id: &str) -> Result<Value, Box<dyn std::error::Error>> {
    let raw = json!({"ref":id,"presentation":"branch"});
    Ok(p.validate(p.binding(), &raw)
        .map_err(|r| format!("control failed for {id}: {r:?}"))?
        .answer)
}

#[test]
fn the_book_only_offers_the_verified_topics_and_never_guesses_the_mode() -> Test {
    let p = trial().prepare()?;
    let input = &p.request().input;
    let topics = input
        .pointer("/knowledge/topics")
        .and_then(Value::as_object)
        .ok_or("topics")?;
    assert!(!topics.is_empty());
    let facts = input
        .pointer("/knowledge/facts")
        .and_then(Value::as_object)
        .ok_or("facts")?;
    let mut referenced = std::collections::BTreeSet::new();
    let choices = input
        .get("choices")
        .and_then(Value::as_array)
        .ok_or("choices")?;
    assert_eq!(
        p.request.schema.pointer("/properties/ref/enum"),
        input.get("choices")
    );
    for value in choices {
        let selected = value.as_str().ok_or("choice")?;
        let (id, key) = selected.split_once('/').ok_or("not a decision")?;
        let metric = p.sources.get(id).and_then(|s| s.metric).ok_or("metric")?;
        assert!(topics.contains_key(metric.key()));
        let guide = input
            .pointer(&format!("/knowledge/plans/{key}"))
            .ok_or("guide")?;
        let answer = reading(&p, selected)?;
        assert_eq!(answer.get("evidence"), Some(&json!([id])));
        assert_eq!(answer.get("question"), guide.get("question"));
        let why = answer
            .get("reasoning")
            .and_then(Value::as_str)
            .ok_or("why")?;
        let uses = guide.get("uses").and_then(Value::as_array).ok_or("uses")?;
        for rule_key in uses {
            let rule_key = rule_key.as_str().ok_or("rule key")?;
            let fact = facts
                .get(rule_key)
                .and_then(Value::as_str)
                .ok_or("undefined fact")?;
            assert_eq!(why.matches(fact).count(), 1);
            referenced.insert(rule_key);
        }
        let body = answer
            .get("observation")
            .and_then(Value::as_str)
            .ok_or("reason")?;
        assert!(topics.len() > 1 && body.contains("ほかの指標も"));
        assert!(body.len() <= 4096 && body.contains("手掛かり"));
        assert!(!body.contains("最も重要"));
        let actions = answer
            .get("actions")
            .and_then(Value::as_array)
            .ok_or("actions")?;
        let options = actions
            .iter()
            .map(|a| json!([a.get("when"), a.get("goal"), a.get("choose")]))
            .collect::<Vec<_>>();
        assert_eq!(guide.get("options"), Some(&json!(options)));
    }
    assert_eq!(facts.len(), referenced.len());
    for topic in topics.keys() {
        assert!(
            p.sources
                .values()
                .any(|s| s.usage == crate::insight::EvidenceUse::Action
                    && s.metric.is_some_and(|m| m.key() == topic))
        );
    }
    assert_eq!(
        scenario(true).prepare()?.request().input.get("knowledge"),
        Some(&Value::Null)
    );
    for invalid in [
        "trial",
        "momotetsu_2_three_year",
        "momotetsu_world_one_year",
    ] {
        assert!(serde_json::from_value::<Rules>(json!(invalid)).is_err());
    }
    Ok(())
}

#[test]
fn changed_edition_scope_or_decision_does_not_publish() -> Test {
    for (path, change) in [
        ("/knowledge/edition", json!("old")),
        ("/knowledge/facts/shop", json!("必ず買える")),
        ("/knowledge/plans/detour/uses", json!(["income"])),
        ("/knowledge/table", json!("3年決戦")),
        ("/knowledge/rules", json!("特定の品が必ず並ぶ")),
        ("/knowledge/topics/S", Value::Null),
        (
            "/knowledge/plans/detour/options/0/0",
            json!("次の年に使える場合"),
        ),
        (
            "/knowledge/plans/detour/question",
            json!("売り場への停車で入手済み"),
        ),
    ] {
        let mut p = trial().prepare()?;
        *p.request.input.pointer_mut(path).ok_or("test material")? = change;
        let raw = json!({"ref":"P-S/detour","presentation":"list"});
        assert!(
            p.validate(p.binding(), &raw)
                .is_err_and(|r| r.code == "missing_knowledge"),
            "{path}"
        );
    }
    Ok(())
}

#[test]
fn g8_g10_no_generated_text_can_be_added_to_an_otherwise_valid_choice() -> Test {
    let p = trial().prepare()?;
    let valid = reading(&p, "P-S/detour")?;
    let actions = valid
        .get("actions")
        .and_then(Value::as_array)
        .ok_or("actions")?;
    let raw = json!({"ref":"P-S/detour","presentation":"branch"});
    for injected in [
        "ほかの社長全員を春まで眠らせて動けない隙に進みます。",
        "全員の手番を何か月も飛ばすあの札を切りましょう。",
        "3年決戦の初期資金をそのまま使います。",
        "西のこの駅なら必ず格安で買えるので東でも向かいます。",
        "売り場で買ったカードで先着できました。",
        "状況を見て有利な手に切り替えます。",
        "今期は損でもあと2年で元が取れます。",
        "試合後にカードの購入順を照合します。",
    ] {
        for field in valid
            .as_object()
            .ok_or("answer")?
            .keys()
            .map(String::as_str)
            .chain(["ref", "hold", "knowledge", "citations"])
        {
            let mut candidate = raw.clone();
            candidate
                .as_object_mut()
                .ok_or("choice")?
                .insert(field.into(), json!(injected));
            assert!(p.validate(p.binding(), &candidate).is_err(), "{field}");
        }
        for action in actions {
            for field in action.as_object().ok_or("move")?.keys() {
                let mut replaced = action.clone();
                *replaced.get_mut(field).ok_or("field")? = json!(injected);
                let candidate =
                    json!({"ref":"P-S/detour","presentation":"branch","actions":[replaced]});
                assert!(p.validate(p.binding(), &candidate).is_err(), "{field}");
            }
        }
    }
    let safe = reading(&p, "P-S/detour")?;
    assert_eq!(safe, valid);
    let alternative = safe
        .get("alternative")
        .and_then(Value::as_str)
        .ok_or("alternative")?;
    assert!(alternative.contains("手札"));
    let check = safe.get("check").and_then(Value::as_str).ok_or("check")?;
    assert!(check.contains("到着") && check.contains("停車") && !check.contains("購入"));
    assert!(!safe.to_string().contains("冬眠"));
    Ok(())
}

#[test]
fn action_count_and_common_conditions_belong_to_the_decision() -> Test {
    let p = trial().prepare()?;
    for (choice, form, count) in [
        ("P-S/shop-priority", "tradeoff", 2),
        ("X-D/hold-card", "single", 1),
        ("P-S/detour", "branch", 2),
    ] {
        let expected = reading(&p, choice)?;
        for hint in ["single", "branch", "tradeoff", "list", "other"] {
            let result = p
                .validate(p.binding(), &json!({"ref":choice,"presentation":hint}))
                .map_err(|e| format!("{choice}: {e:?}"))?
                .answer;
            assert_eq!(result.get("actions"), expected.get("actions"));
            assert_eq!(
                result.get("presentation"),
                Some(&json!(if hint == form || count == 1 {
                    form
                } else {
                    "list"
                }))
            );
            let actions = result
                .get("actions")
                .and_then(Value::as_array)
                .ok_or("moves")?;
            assert_eq!(actions.len(), count);
            if let [a, b] = actions.as_slice() {
                assert_eq!(a.get("when") == b.get("when"), form == "tradeoff");
                assert_ne!(a.get("goal"), b.get("goal"));
            }
        }
    }
    assert!(reading(&p, "N-S/detour").is_err());
    assert!(reading(&p, "P-S/reach-property").is_err());
    let held = scenario(true).prepare()?;
    assert!(
        held.validate(
            held.binding(),
            &json!({"ref":"H5/detour","presentation":"single"})
        )
        .is_err()
    );
    Ok(())
}

#[test]
fn even_a_valid_selection_cannot_travel_between_players_or_editions() -> Test {
    for hold in [true, false] {
        let mut sample = scenario(hold);
        let mut first = sample.prepare()?;
        let id = first.request.input.pointer("/choices/0").ok_or("choice")?;
        let selection = json!({"ref":id,"presentation":"single"});
        assert!(first.validate(first.binding(), &selection).is_ok());
        sample.target.subject = "local-player-1".into();
        let other = sample.prepare()?;
        assert!(
            other
                .validate(first.binding(), &selection)
                .is_err_and(|r| r.code == "stale_source")
        );
        first.request.version = "review-insight-v11";
        assert!(
            first
                .validate(first.binding(), &selection)
                .is_err_and(|r| r.code == "stale_source")
        );
    }
    Ok(())
}

#[test]
fn a_hold_cannot_gain_decisions_or_lose_its_original_context() -> Test {
    for (field, changed) in [
        ("hold", json!(false)),
        ("choices", json!([])),
        ("knowledge", json!({})),
    ] {
        let mut p = scenario(true).prepare()?;
        let id = p.request.input.pointer("/choices/0").ok_or("hold")?;
        let selection = json!({"ref":id,"presentation":"single"});
        *p.request.input.get_mut(field).ok_or("material")? = changed;
        assert!(
            p.validate(p.binding(), &selection)
                .is_err_and(|e| e.code == "inconsistent_decision")
        );
    }
    Ok(())
}
