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

fn observation(metric: Metric, id: &str, source: &Source, other_metrics: bool) -> String {
    let mut observation = source.statement.clone();
    if let Some(outcomes) = finishes(id, source) {
        observation.push_str(outcomes);
    }
    let focus = match metric {
        Metric::Revenue => "物件収益を伸ばすための資金の使い方",
        Metric::Destination => "目的地への先着を狙うタイミング",
        Metric::Shop => "カード売り場に立ち寄るタイミング",
        Metric::Minus => "赤マスの出費を引き受けて近道をするかどうか",
    };
    let name = metric.label();
    if other_metrics {
        observation.push_str("別の比較ではほかの指標も候補ですが、今回は");
        observation.push_str(name);
        observation.push_str("を手掛かりに、");
    } else {
        observation.push_str("開催ごとの安定性も確かめた結果、提案に残った指標は");
        observation.push_str(name);
        observation.push_str("だけです。次戦では、");
    }
    observation.push_str(focus);
    observation.push_str("を考えます。");
    if let Some(related) = &source.related {
        related.append(&mut observation);
    }
    observation
}

pub(super) fn proposal(
    metric: Metric,
    guide: &Guide,
    id: &str,
    source: &Source,
    hint: &str,
    check: &str,
    other_metrics: bool,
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
    let observation = observation(metric, id, source, other_metrics);
    let scope = if source.input.get("personal") == Some(&Value::Bool(true)) {
        "まずは自分の選び方を振り返ってみましょう。"
    } else if source.input.get("commonSupported") == Some(&Value::Bool(true)) {
        "卓に共通する傾向なので、自分だけの特徴とは限りません。"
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
