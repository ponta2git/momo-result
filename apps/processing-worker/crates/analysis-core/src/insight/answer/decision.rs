//! Reject clear restatements without scoring vocabulary overlap. A good
//! decision often names the same card or station in both halves.
use serde_json::Value;

use super::{Result, invalid, label};

fn without_ending<'a>(text: &'a str, endings: &[&str]) -> &'a str {
    endings
        .iter()
        .find_map(|ending| text.strip_suffix(ending))
        .unwrap_or(text)
}

// A bare outcome may be phrased as a choice of route. Keep any qualifier
// that distinguishes a real option (e.g. the shortest route or a detour).
fn restates_condition(when: &str, choice: &str) -> bool {
    let condition = without_ending(
        without_ending(when, &["なら"]),
        &["手がある", "道がある", "経路がある", "ルートがある"],
    );
    let action = without_ending(
        choice,
        &[
            "手を選びます",
            "道を選びます",
            "経路を選びます",
            "ルートを選びます",
        ],
    );
    if condition == action {
        return true;
    }
    let opportunity = without_ending(
        condition,
        &[
            "できそうな",
            "できそう",
            "できる",
            "を狙える",
            "に間に合う",
            "が可能な",
        ],
    );
    let goal = without_ending(
        action,
        &["を狙います", "を目指します", "を優先します", "します"],
    );
    if opportunity == goal {
        return true;
    }
    // Reject only the same object and predicate. "I can use a card" does
    // not explain when to use it, but "I can arrive by card" can.
    for (possible, perform) in [
        ("使える", "使います"),
        ("買える", "買います"),
        ("寄れる", "寄ります"),
        ("上げられる", "上げます"),
        ("避けられる", "避けます"),
    ] {
        if let Some(subject) = condition.strip_suffix(possible)
            && action.strip_suffix(perform) == Some(subject)
        {
            return true;
        }
    }
    matches!(
        opportunity,
        "先着" | "到着" | "目的地" | "目的地に先着" | "目的地に着ける"
    ) && matches!(
        goal,
        "先着" | "到着" | "目的地" | "目的地に先着" | "目的地への先着" | "目的地へ進みます"
    )
}

pub(super) fn check(action: &Value, choice: &str) -> Result<()> {
    let when = label(action, "when");
    if matches!(
        when.as_str(),
        "" | "必要な" | "状況に応じて" | "チャンスがある"
    ) {
        return Err(invalid("when", "missing_decision"));
    }
    let goal = label(action, "goal");
    // A concrete condition alone cannot turn "aim for the goal" into a move.
    let aim = without_ending(&goal, &["を狙う", "を目指す", "を優先する"]);
    let chosen = without_ending(choice, &["を狙います", "を目指します", "を優先します"]);
    if restates_condition(&when, choice)
        || (!aim.is_empty() && aim == chosen)
        || matches!(choice, "" | "最善の手を選びます" | "状況に応じて判断します")
    {
        return Err(invalid("choose", "circular_action"));
    }
    let benefit = label(action, "benefit");
    let concession = label(action, "concession");
    if benefit.is_empty()
        || concession.is_empty()
        || benefit == choice
        || concession == choice
        || benefit == concession
    {
        return Err(invalid("benefit", "missing_tradeoff"));
    }
    let watch = label(action, "watch");
    if watch == choice || matches!(watch.as_str(), "" | "状況を見ます" | "様子を見ます")
    {
        return Err(invalid("watch", "missing_signal"));
    }
    let switch = label(action, "switch");
    if switch.is_empty() || switch == choice || switch == when || switch == watch {
        return Err(invalid("switch", "missing_trigger"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{check, label};

    #[test]
    fn changing_the_verb_or_wrapping_a_goal_in_a_route_does_not_add_a_decision() {
        for (when, choose) in [
            (
                "先着に間に合う手があるとき",
                "先着に間に合う経路を選びます。",
            ),
            ("先着できるとき", "目的地への先着を狙います。"),
            ("目的地に着ける場合", "先着を優先します。"),
            ("物件収益順位を上げられるとき", "物件収益順位を上げます。"),
            ("カード売り場に寄れるとき", "カード売り場に寄ります。"),
            ("マイナス駅を避けられるとき", "マイナス駅を避けます。"),
            ("カードを使えるとき", "カードを　使います！"),
        ] {
            let action = json!({"when":when, "choose":choose});
            let result = check(&action, &label(&action, "choose"));
            assert_eq!(
                result.err().map(|e| e.code),
                Some("circular_action"),
                "{when} / {choose}"
            );
        }
    }

    #[test]
    fn stating_the_objective_again_leaves_the_move_unspecified() {
        let mut action = json!({"when":"次の相手が目的地に届きそうなとき","goal":"目的地への先着",
            "choose":"目的地への先着を狙います。","benefit":"援助金を得られます。",
            "concession":"カードの補充を見送ります。","watch":"直後の相手の位置を見ます。",
            "switch":"先着されたら、売り場に向かいます。"});
        assert_eq!(
            check(&action, &label(&action, "choose"))
                .err()
                .map(|e| e.code),
            Some("circular_action")
        );
        if let Some(choice) = action.get_mut("choose") {
            *choice = json!("移動カードで目的地への先着を狙います。");
        }
        assert_eq!(check(&action, &label(&action, "choose")), Ok(()));
    }

    #[test]
    fn concrete_means_and_deliberate_passes_can_share_words_with_the_condition() {
        for (when, choose) in [
            (
                "先着に間に合う手があるとき",
                "移動カードを使って先着を狙います。",
            ),
            ("相手が届く前に動けるとき", "先着を狙います。"),
            (
                "カードを使っても目的地に届かないとき",
                "カードを使わずに進みます。",
            ),
            ("今の物件なら現金を残せるとき", "今の物件を買います。"),
            (
                "カード売り場に寄れるとき",
                "寄り道を見送り、手持ちで直行します。",
            ),
        ] {
            let action = json!({"when":when, "choose":choose,
                "benefit":"次の移動に手を残せます。","concession":"寄り道の機会を失います。",
                "watch":"次の相手の位置を見ます。","switch":"先着されたら、売り場に向かいます。"});
            assert_eq!(
                check(&action, &label(&action, "choose")),
                Ok(()),
                "{when} / {choose}"
            );
        }
    }

    #[test]
    fn generic_signals_and_repeated_details_are_rejected_in_their_own_fields() {
        let when = "次の人が届きそうなとき";
        let watch = "次の人の位置を見ます。";
        let cost = "カードの補充を見送ります。";
        for (condition, concession, signal, expected) in [
            ("必要なとき", cost, watch, "missing_decision"),
            (when, "先着を狙えます！", watch, "missing_tradeoff"),
            (when, cost, "状況を見ます。", "missing_signal"),
            (when, cost, watch, "missing_trigger"),
        ] {
            let action = json!({"when":condition,"choose":"近道を選びます。",
                "benefit":"先着を狙えます。","concession":concession,
                "watch":signal,"switch":watch});
            let result = check(&action, &label(&action, "choose"));
            assert_eq!(result.err().map(|e| e.code), Some(expected));
        }
    }
}
