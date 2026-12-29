//! The presentation is chosen after the moves. It can never remove a
//! condition, turn two different opportunities into one, or invent a move.
use super::{Metric, Source, Value, json};
use crate::insight::knowledge::{self, Guide, Move};
use std::cmp::Ordering;

fn render(action: &Move, id: &str) -> Value {
    json!({"when":action.when,"goal":action.goal,"choose":action.choose,
        "benefit":action.benefit,"concession":action.concession,
        "watch":action.watch,"switch":action.switch,"refs":[id]})
}

const RACE: &str = "誰かが実際に先着したら、旧目的地は追いません。自分の手番が残るときだけ、新しい目的地と全員の位置を見直します。";

// These are descriptions of the same cited subset. Neither the count nor
// the order of these two results determines the player's objective.
fn finishes(id: &str, source: &Source) -> Option<&'static str> {
    if source.metric != Some(Metric::Revenue) || !matches!(id, "H2" | "H7" | "H8") {
        return None;
    }
    let count = |path| source.input.pointer(path).and_then(Value::as_u64);
    let (wins, seconds) = (count("/outcomes/2/0")?, count("/outcomes/3/0")?);
    match (wins, seconds) {
        (0, 0) => None,
        (0, _) => Some("この条件で入賞した試合はすべて2位でした。"),
        (_, 0) => Some("この条件で入賞した試合はすべて優勝でした。"),
        _ => Some(match wins.cmp(&seconds) {
            Ordering::Greater => "この条件では2位よりも優勝が多く見られました。",
            Ordering::Equal => "この条件では優勝と2位が同数でした。",
            Ordering::Less => "この条件では優勝よりも2位が多く見られました。",
        }),
    }
}

pub(super) fn proposal(
    metric: Metric,
    guide: &Guide,
    id: &str,
    source: &Source,
    hint: &str,
    check: &str,
) -> Value {
    let form = guide.form();
    let presentation = if form == "single" || hint == form {
        form
    } else {
        "list"
    };
    let actions = guide
        .moves()
        .iter()
        .map(|m| render(m, id))
        .collect::<Vec<_>>();
    let mut observation = source.statement.clone();
    if let Some(outcomes) = finishes(id, source) {
        observation.push_str(outcomes);
    }
    let scope = if source.input.get("personal") == Some(&Value::Bool(true)) {
        "ほかの3人と違う点なので、まず自分の選び方を確かめます。"
    } else if source.input.get("commonSupported") == Some(&Value::Bool(true)) {
        "自分にも表れた卓共通の傾向です。"
    } else {
        ""
    };
    let reasoning = format!(
        "{scope}{}{}{RACE}",
        guide.reasoning,
        knowledge::note(metric)
    );
    json!({"status":"proposal","presentation":presentation,"headline":guide.headline,
        "observation":observation,"mechanism":guide.mechanism,"reasoning":reasoning,
        "alternative":guide.alternative,"question":guide.question,"check":check,
        "actions":actions,"evidence":[id],
        "limitations":"途中の位置や手札、購入・使用の有無や順序、カードの売却益は記録されていません。経路や値段は盤面で確認してください。記録の変化から、選んだ手や勝因は特定できません。"})
}
