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

const SHOP_REVIEW: &str = "相手が動くたびに見直します。一人が離れても、ほかに届きそうな人がいれば急ぎます。競っていた全員が離れ、補充後も動けるなら寄り道を再検討します。";

const SHOP: Decision = Decision {
    headline: "先を越されそうなら、補充より直行を優先します",
    mechanism: "補充したカードで物件駅にも届き、先着を逃しても今期の収益を増やせたのかもしれません。",
    reasoning: "次に自分が動く前に一人でも先着しそうなら、手持ちで届くうちに直行します。援助金を狙え、最遠も避けやすいからです。最後の手番なら後で使うための補充は見送り、今期の総資産が増える手だけを比べます。",
    alternative: "もともと手札に余裕があって寄れただけかもしれません。今の手札と補充後で届く駅を比べ、候補が同じなら、全員が遠くても寄り道を省きます。",
    moves: [
        Move {
            goal: "優勝争いを続ける手札を残す",
            choose: "経路、品ぞろえ、値段と空き枠を確かめられたら、直行を見送り、売り場で行き先を増やせる移動カードを買います。",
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
    headline: "移動費を残して、今期の収益を取りに行きます",
    mechanism: "現金を使い切らずに物件を持てたことで、先着を狙いながら決算でも総資産を伸ばせたのかもしれません。",
    reasoning: "通常価格で現金が同額の物件に替わるなら、購入額は損益に含めません。最終手番に独占や他の収支がなければ、総資産の差は今期の追加収益だけです。ゼロなら差はなく、マイナスなら不利です。決算後に収益を足し直しません。",
    alternative: "先に手札がそろい、補充に使わずに済んだ現金で物件を増やせた可能性もあります。今の手札で次の行き先に届くなら、補充費を取り分けずに購入を再検討します。",
    moves: [
        Move {
            goal: "決算で収益を上積みして優勝を狙う",
            choose: "独占の成否も含め、3月末に受け取る収益が増える物件を買います。移動費を切り崩す追加購入は見送ります。",
            benefit: "決算まで持ち続ければ、残る手番がなくても今期の収益を得られます。",
            concession: "現金が減り、相手が先着して進路が変わると、新たな移動費を出しにくくなります。",
            watch: "残金と、追加で買った場合に今期の収益がさらに増えるかを確かめます。",
            switch: "今期の収益が増えないか、次に使える移動カードの予算を割るなら、購入を見送ります。",
        },
        Move {
            goal: "現金不足で動けなくなるのを防ぎ下位を避ける",
            choose: "今の物件を見送り、次に使える移動カードの購入資金を残します。",
            benefit: "先着を争える間に移動を補えます。",
            concession: "今期の収益を逃し、戻る前に相手に物件を買われるかもしれません。",
            watch: "相手が動いたら、目当ての物件が残っているか、まだ移動費が要るかを見ます。",
            switch: "先着されて行き先が替わったら、必要な移動費を見直します。次に買える時点で余裕ができ、今期の収益が増えるなら購入に戻ります。",
        },
    ],
};
const MINUS: Decision = Decision {
    headline: "近道で赤マスに止まる前に、残したい現金を決めます",
    mechanism: "赤マスの出費を避けた分、到着までの移動手段や物件に現金を回せたのかもしれません。",
    reasoning: "次に自分が動く前に3人のうち一人でも届きそうなら、迂回で譲る先着の機会が大きくなります。最終手番で近づくだけなら、赤マスを避けます。",
    alternative: "そもそも目的地への近道に赤マスが少なかったのかもしれません。実際に止まれる駅を比べ、遠回りでも同じ出費を避けられないなら近道に戻します。",
    moves: [
        Move {
            goal: "優勝争いに必要な現金を残す",
            choose: "近道を見送り、少し遠くても赤マスの出費を避けられる駅を選びます。",
            benefit: "次の買い物に回せる現金を守れます。",
            concession: "急ぐ相手に先着を譲り、到着時に自分だけが最遠なら通常は貧乏神がつきます。",
            watch: "相手が動くたびに、先着しそうな人と自分が最遠になる危険を確かめます。",
            switch: "先着されると自分が最遠になりそうなら、出費を抑えるより距離を詰める手を優先します。",
        },
        Move {
            goal: "先着を争い、最遠での下位転落を避ける",
            choose: "迂回を見送り、赤マスに止まってでも近道で目的地へ近づきます。",
            benefit: "相手に先を越される前に先着を争えます。",
            concession: "出費のうえ先着を逃すと、買い物に回す現金が減ったままです。",
            watch: "残金と、先を争う3人がそれぞれどこまで近づいたかを確かめます。",
            switch: "一人が離れてもほかに届きそうな人がいれば急ぎます。競っていた全員が離れ、迂回しても間に合うなら出費を避けます。",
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
            "到着できた試合でも、赤マスに止まる回数に差がありました。援助金を狙う途中で次の買い物を諦めずに済むかが焦点です。"
        }
        ("H7", _) => "到着した試合にも下位があります。援助金だけで安心せず、次に残る手を比べます。",
        ("H8", Metric::Revenue) => {
            "銀次や赤マスがあっても、入賞と下位で収益順位が違います。現金が減ったら、買うと失う移動の機会を先に見積もります。"
        }
        ("H8", _) => {
            "銀次や赤マスがあっても入賞しています。出費があれば残金で選べる進路を見比べます。"
        }
        ("P-S", _) => {
            "入賞した試合に多い立ち寄りが、先着の機会を一度譲っても見合うのはどんなときかを考えます。"
        }
        (_, Metric::Revenue) => {
            "相手より自分の収益順位の方が大きく動いています。同じ物件を相手も狙えるなら、先に買っても動けるかを見ます。"
        }
        (_, Metric::Destination) => {
            "到着回数は相手より自分の方が大きく変わりました。その相手に先を越される前に使える手札を見ます。"
        }
        (_, Metric::Shop) => {
            "相手より自分の停車回数の変化が大きいので、その相手と競るときに寄り道で譲る時間を見ます。"
        }
        (_, Metric::Minus) => {
            "相手より自分の停車回数の変化が大きいので、その相手が近道を選んだ場合に、どこまで迂回できるかを見ます。"
        }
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
        "次も動けるなら、先に動く3人のうち誰が先着しそうかを見て、行き先が替わる分の余裕も考えます。"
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
        "limitations":"終局の記録からは途中の位置や手札、購入・使用の有無や順序は分かりません。経路や値段は実際のマップで確認してください。指標が動いても、手を試した証明にはなりません。"})
}
