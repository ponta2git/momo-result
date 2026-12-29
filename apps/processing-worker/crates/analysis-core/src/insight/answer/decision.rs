//! Conditional tactics. No state of the board is inferred from a result.
//! A layout may change how we compare the moves, never which observations,
//! playable options or deadlines they depend on.
use super::{Metric, Source, Value, json};
use crate::insight::knowledge::{Guide, Move};

fn render(action: &Move, id: &str, shared: Option<&str>) -> Value {
    json!({"when":shared.unwrap_or(action.when),"goal":action.goal,"choose":action.choose,
        "benefit":action.benefit,"concession":action.concession,
        "watch":action.watch,"switch":action.switch,"refs":[id]})
}

const RACE: &str = "誰かが実際に着いたら、旧目的地は追いません。自分の手番が残るときだけ、新しい目的地と全員の位置を見直します。";

// Start with the actual split. Final outcomes may motivate a question,
// but are never a trigger the reader must anticipate during play.
fn focus(id: &str, metric: Metric, source: &Source) -> String {
    let scope = if source.input.get("personal") == Some(&Value::Bool(true)) {
        "ほかの3人と違う点なので、まず自分の選び方を確かめます。"
    } else if source.input.get("commonSupported") == Some(&Value::Bool(true)) {
        "自分にも表れた卓共通の傾向です。"
    } else {
        ""
    };
    let why = match (id, metric) {
        ("H1", _) => {
            "物件収益で上位に入っても優勝を逃した試合があります。収益以外に差がつく一手を探します。"
        }
        ("N-S" | "H2", Metric::Shop) => {
            "到着なしの入賞に注目して、目的地以外でも補充が生きるかを見ます。"
        }
        ("H2", _) => {
            "到着なしでも入賞と下位に分かれました。援助金が入らなくても選べる手に注目します。"
        }
        ("H3", _) => "総資産が低い試合でも入賞できています。手元の現金と次の出費を見比べます。",
        ("H4", _) => {
            "苦戦した番手でも結果が分かれました。同じ番手を引いたら、自分より早く動ける人を盤面で確かめます。"
        }
        ("H5", _) => {
            "銀次の被害があっても入賞した試合があります。被害後に手元の現金でどこまで動けるかに注目します。"
        }
        ("H6", _) => {
            "下位の次の試合で結果が分かれました。取り返そうと急ぐ前に、次の一手に残せるものを見ます。"
        }
        ("H7", Metric::Minus) => {
            "到着した試合でも下位になることがあります。急ぐことで、次の移動費まで失わないかが焦点です。"
        }
        ("H7", _) => "到着した試合にも下位があります。援助金だけで安心せず、次に残る手を比べます。",
        ("H8", Metric::Revenue) => {
            "銀次や赤マスで現金が減ったら、物件と移動カードのどちらに先にお金を回すか考えます。"
        }
        ("H8", _) => {
            "銀次や赤マスがあっても入賞しています。出費があれば残金で選べる進路を見比べます。"
        }
        ("P-S", _) => {
            "入賞した試合に多い立ち寄りが、先着の機会を一度譲っても見合うのはどんなときかを考えます。"
        }
        _ if super::paired(id) => match metric {
            Metric::Revenue => {
                "収益順位は相手より自分の方が大きく変わりました。物件を取ると、次にどの駅へ行けなくなるかを見ます。"
            }
            Metric::Destination => {
                "到着回数は相手より自分の方が大きく変わりました。3人のうち先に届きそうな人を見て、手札を切るか決めます。"
            }
            Metric::Shop => {
                "停車回数は相手より自分の方が大きく変わりました。寄り道の間に3人の誰が先着できるかを見ます。"
            }
            Metric::Minus => {
                "停車回数は相手より自分の方が大きく変わりました。3人のうち誰かが近道を選んだとき、迂回できる余裕を見ます。"
            }
        },
        _ => "",
    };
    format!("{scope}{why}")
}

pub(super) fn proposal(
    metric: Metric,
    guide: &Guide,
    id: &str,
    source: &Source,
    hint: &str,
    check: &str,
) -> Value {
    let (presentation, count, shared) = match hint {
        "single" => ("single", 1, None),
        "tradeoff" => ("tradeoff", 2, Some(guide.tradeoff)),
        "branch" => ("branch", 2, None),
        _ => ("list", 2, None),
    };
    let actions = guide
        .moves
        .iter()
        .take(count)
        .map(|action| render(action, id, shared))
        .collect::<Vec<_>>();

    let review = if metric == Metric::Revenue {
        "次も動けるなら、その前に誰が同じ物件を買えそうかを見ます。先に買われそうでも移動費や独占に残す予算は守ります。誰かが先着したら、手番が残る場合だけ新しい目的地と全員の位置から移動費を見直します。"
    } else {
        RACE
    };
    let reasoning = format!("{}{}{review}", focus(id, metric, source), guide.reasoning);
    json!({"status":"proposal","presentation":presentation,"headline":guide.headline,
        "observation":source.statement,"mechanism":guide.mechanism,"reasoning":reasoning,
        "alternative":guide.alternative,"question":guide.question,"check":check,
        "actions":actions,"evidence":[id],
        "limitations":"途中の位置や手札、購入・使用の有無や順序、カードの売却益は記録されていません。経路や値段は盤面で確認してください。記録の変化から、選んだ手や勝因は特定できません。"})
}
