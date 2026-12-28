//! Conditional tactics. No state of the board is inferred from a result.
//! A layout may change how we compare the moves, never which observations,
//! playable options or deadlines they depend on.
use super::{Metric, Source, Value, json};
use crate::insight::knowledge::Guide;

struct Move {
    goal: &'static str,
    choose: &'static str,
    benefit: &'static str,
    concession: &'static str,
    watch: &'static str,
    switch: &'static str,
}

impl Move {
    fn render(&self, id: &str, when: &str) -> Value {
        json!({"when":when,"goal":self.goal,"choose":self.choose,
            "benefit":self.benefit,"concession":self.concession,
            "watch":self.watch,"switch":self.switch,"refs":[id]})
    }
}

struct Decision {
    headline: &'static str,
    mechanism: &'static str,
    reasoning: &'static str,
    alternative: &'static str,
    moves: [Move; 2],
}

const RACE: &str = "誰かが実際に着いたら、旧目的地は追いません。自分の手番が残るときだけ、新しい目的地と全員の位置を見直します。";

const SHOP_REVIEW: &str = "相手が動くたびに見直し、一人が離れても、ほかに届きそうな人がいれば直行を優先します。3人とも遠ざかり、補充後も自分が動けるなら寄り道を再検討します。";

const SHOP: Decision = Decision {
    headline: "先を越されそうなら、補充より直行を優先します",
    mechanism: "補充したカードで物件駅にも届き、先着を逃しても今期の収益を増やせたのかもしれません。",
    reasoning: "次に自分が動く前に一人でも先着しそうなら、手持ちで届くうちに直行します。援助金を狙え、最遠も避けやすいからです。最後の手番なら後で使うための補充は見送り、今期の総資産が増える手だけを比べます。",
    alternative: "もともと手札に余裕があって寄れたのかもしれません。行ける駅が増えても、目当ての物件駅には今の手札だけで同じ手番に届くなら、寄り道を省きます。",
    moves: [
        Move {
            goal: "優勝争いを続ける手札を残す",
            choose: "経路と品ぞろえ、予算と空き枠を先に確かめます。買えるなら直行を見送り、売り場で行き先を増やせる移動カードを補充します。",
            benefit: "補充できれば、目的地が変わっても別の駅を狙えます。",
            concession: "今の先着機会を一度譲ります。相手が着いたとき自分だけが最遠なら、通常は貧乏神がつきます。",
            watch: "補充した手札で新たに届く駅と、先に動ける人の進路を確かめます。",
            switch: SHOP_REVIEW,
        },
        Move {
            goal: "今の先着で援助金を狙い、最遠での下位転落を避ける",
            choose: "売り場を見送り、手持ちの移動カードで今の目的地へ直行します。",
            benefit: "相手に手番を渡す前に、今の目的地を狙えます。",
            concession: "最後のカードを使い切って先着を逃すと、手番が残っていても次の移動に困ります。",
            watch: "相手が動いたら、実際に着いた人がいるか、ほかに届きそうな人がいるかを確かめます。",
            switch: SHOP_REVIEW,
        },
    ],
};
const DESTINATION: Decision = Decision {
    headline: "相手に先を越される前に、最後の移動カードを切るか決めます",
    mechanism: "通常の移動では届きにくい距離を手札で埋め、先着の援助金を得る機会が増えたのかもしれません。",
    reasoning: "次の自分の手番までに3人のうち一人でも届きそうなら、今カードで縮められる距離を重く見ます。最終手番は温存しても次に使えません。",
    alternative: "新しい目的地が近く、移動カードに頼らず着けた可能性もあります。普通のサイコロでも十分に届きそうで、後に難所が残るなら温存します。",
    moves: [
        Move {
            goal: "先着の援助金で優勝を狙う",
            choose: "途中の買い物を見送り、移動カードを使って今の目的地を狙います。",
            benefit: "相手が動く前に、先着できる経路を増やせます。",
            concession: "届かなくてもカードを失い、次の移動手段が減ります。",
            watch: "移動後の距離と手札、続いて動ける相手を確かめます。",
            switch: "一人が離れても、ほかに届きそうな人がいれば急ぎます。競っていた全員が離れ、普通のサイコロでも競えるなら追加のカードは残します。",
        },
        Move {
            goal: "次の移動手段を残して下位を避ける",
            choose: "移動カードの使用を見送り、普通のサイコロで近づきます。",
            benefit: "進路が変わっても、必要なときに距離を稼げます。",
            concession: "出目次第で、相手が先に動ける時間を渡します。",
            watch: "自分の出目で残った距離と、相手が動くたびに変わる先着の見込みを見ます。",
            switch: "まだ誰も着かず、待つと先を越されそうなら、次に動けるときにカードを使う価値が上がります。",
        },
    ],
};
const REVENUE: Decision = Decision {
    headline: "移動カードの予算を先に決めて、物件を選びます",
    mechanism: "移動費を残して物件を買えたことで、先着を狙いつつ決算でも総資産を伸ばせたのかもしれません。",
    reasoning: "通常価格で現金が同額の物件に替わるなら、購入額は損益に含めません。最終手番に独占や他の収支がなければ、総資産の差は今期の追加収益だけです。ゼロなら差はなく、マイナスなら不利です。決算後に収益を足し直しません。",
    alternative: "手札が先にそろい、余った現金で独占を狙えた可能性もあります。移動費が残っても、今買うと次の手番で狙える独占を逃し、今期の増収が小さくなるなら、現金を残します。",
    moves: [
        Move {
            goal: "決算で収益を上積みして優勝を狙う",
            choose: "移動カードの予算を先に確保します。余裕がある分は現金で残さず、独占も含めて3月末の収益が増える物件を買います。",
            benefit: "決算まで持ち続ければ、残る手番がなくても今期の収益を得られます。",
            concession: "現金が減り、相手が先着して進路が変わると、新たな移動費を出しにくくなります。",
            watch: "残金を確かめます。次も動けるなら、相手の進路を見て必要な移動費を見直します。",
            switch: "今期の収益が増えないか、次に使える移動カードの予算を割るなら、購入を見送ります。",
        },
        Move {
            goal: "現金不足で動けなくなるのを防ぎ下位を避ける",
            choose: "今の物件を見送り、次に使える移動カードの購入資金を残します。",
            benefit: "目的地が替わっても、次に使う移動手段を選べます。",
            concession: "今期の収益を逃し、戻る前に相手に物件を買われるかもしれません。",
            watch: "相手が動いたら、目当ての物件が残っているか、まだ移動費が要るかを見ます。",
            switch: "次に買える時点で移動費に余裕ができ、今期の収益が増えるなら購入に戻ります。",
        },
    ],
};
const MINUS: Decision = Decision {
    headline: "下位を避けるために、赤マスの近道が必要か見極めます",
    mechanism: "赤マスの出費を避けた分、到着までの移動手段や物件に現金を回せたのかもしれません。",
    reasoning: "決算までの収入を見積もり、次に自分が動く前に相手の誰が届きそうかを見ます。近道でも先着を争えないなら、援助金を当てにしません。最終手番で近づくだけなら、赤マスを避けます。",
    alternative: "もともと近道にも赤マスが少なかったのかもしれません。実際に止まれる駅を比べ、遠回りでも同じ出費を避けられないなら、距離を縮める方を選びます。",
    moves: [
        Move {
            goal: "優勝争いに必要な現金を残す",
            choose: "近道を見送り、遠回りでも赤マスの出費を避けられる駅を選びます。",
            benefit: "現金が減りにくく、手番が残れば買い物に回せます。",
            concession: "急ぐ相手に先着を譲り、到着時に自分だけが最遠なら通常は貧乏神がつきます。",
            watch: "相手が動くたびに、先着しそうな人と自分が最遠になる危険を確かめます。",
            switch: "下位を避けるのに援助金が必要で、近道でしか次に先着を争えないなら、移動費が残る範囲で急ぎます。",
        },
        Move {
            goal: "援助金を得て下位への転落を防ぐ",
            choose: "遠回りを見送り、赤マスに止まってでも近道を選びます。",
            benefit: "先着できれば、援助金で手元の現金を増やせます。",
            concession: "出費のうえ先着を逃すと、買い物に回す現金が減ったままです。",
            watch: "残金と3人の進路を見て、誰かが着いたときに自分だけが最遠になりそうか確かめます。",
            switch: "一人が離れても、ほかに届きそうな人がいれば急ぎます。援助金が要らなくなったら、赤マスを避ける道に戻します。",
        },
    ],
};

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
            "出費の後、手元の現金で物件と移動カードの片方しか買えないときが分かれ目です。"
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
    let decision = match metric {
        Metric::Shop => &SHOP,
        Metric::Destination => &DESTINATION,
        Metric::Revenue => &REVENUE,
        Metric::Minus => &MINUS,
    };
    let [first, second] = &decision.moves;
    let [one, two] = guide.branches;
    let (presentation, actions) = match hint {
        "single" => ("single", vec![first.render(id, one)]),
        "tradeoff" => (
            "tradeoff",
            vec![
                first.render(id, guide.tradeoff),
                second.render(id, guide.tradeoff),
            ],
        ),
        _ => (
            if hint == "branch" { "branch" } else { "list" },
            vec![first.render(id, one), second.render(id, two)],
        ),
    };

    let review = if metric == Metric::Revenue {
        "次も動けるなら、その前に誰が同じ物件を買えそうかを見ます。先に買われそうなら、移動費を残して今期の収益を増やせるときに購入を急ぎます。誰かが先着したら、新しい目的地と全員の位置から移動費を見直します。"
    } else {
        RACE
    };
    let reasoning = format!(
        "{}{}{review}",
        focus(id, metric, source),
        decision.reasoning
    );
    json!({"status":"proposal","presentation":presentation,"headline":decision.headline,
        "observation":source.statement,"mechanism":decision.mechanism,"reasoning":reasoning,
        "alternative":decision.alternative,"question":guide.question,"check":check,
        "actions":actions,"evidence":[id],
        "limitations":"途中の位置や手札、購入・使用の順序やカードの売却益は記録されていません。物件収益だけで勝因は決められません。経路や値段は盤面で確認してください。成績が変わっても、手を試した証明にはなりません。"})
}
