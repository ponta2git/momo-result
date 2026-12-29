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
    for id in &p.choices {
        let metric = p.sources.get(id).and_then(|s| s.metric).ok_or("metric")?;
        let guide = topics.get(metric.key()).ok_or("guide")?;
        let answer = reading(&p, id)?;
        assert_eq!(answer.get("question"), guide.get("question"));
        for i in 0..2 {
            assert_eq!(
                answer.pointer(&format!("/actions/{i}/when")),
                guide.pointer(&format!("/branches/{i}"))
            );
        }
    }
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
        ("/knowledge/table", json!("3年決戦")),
        ("/knowledge/rules", json!("特定の品が必ず並ぶ")),
        ("/knowledge/topics/S", Value::Null),
        (
            "/knowledge/topics/S/branches/0",
            json!("次の年に使える場合"),
        ),
        (
            "/knowledge/topics/S/limit",
            json!("売り場への停車で入手済み"),
        ),
    ] {
        let mut p = trial().prepare()?;
        *p.request.input.pointer_mut(path).ok_or("test material")? = change;
        let raw = json!({"ref":"P-S","presentation":"list"});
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
    let valid = reading(&p, "P-S")?;
    let actions = valid
        .get("actions")
        .and_then(Value::as_array)
        .ok_or("actions")?;
    let raw = json!({"ref":"P-S","presentation":"branch"});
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
                let candidate = json!({"ref":"P-S","presentation":"branch","actions":[replaced]});
                assert!(p.validate(p.binding(), &candidate).is_err(), "{field}");
            }
        }
    }
    let safe = reading(&p, "P-S")?;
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
