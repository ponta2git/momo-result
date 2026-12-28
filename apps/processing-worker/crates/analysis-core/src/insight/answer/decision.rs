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
    fn render(&self, id: &str, when: &str, goal: &str) -> Value {
        json!({"when":when,"goal":goal,"choose":self.choose,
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

const SHOP: Decision = Decision {
    headline: "売り場へ寄る前に、先を越せる人が残っていないか見ます",
    mechanism: "補充で届く物件駅が増え、先着を逃しても収益を取りに行けたのかもしれません。",
    reasoning: "次の自分の手番までに3人のうち一人でも先着しそうなら、今の手札で狙えるうちに直行します。自分の最終手番にも、後で使うための購入は見送ります。",
    alternative: "もともと手札に余裕があって寄れただけかもしれません。今の手札と補充後で届く駅を比べ、候補が同じなら、全員が遠くても寄り道を省きます。",
    moves: [
        Move {
            goal: "次の行き先を残して下位を避ける",
            choose: "直行を見送り、行ける売り場で品ぞろえと所持枠を確認します。予算内で新たな駅へ届く移動カードだけを買います。",
            benefit: "先着を逃しても、次の手で収益を狙える駅へ向かえます。",
            concession: "今の先着機会を一度譲ります。相手が着いたときに自分が最遠なら、通常は貧乏神がつきます。",
            watch: "相手が一人動くたびに、残る人の進路と、買ったカードを使える手番を確かめます。",
            switch: "相手が先着圏に入ったら、まだ誰も着いていないうちに、次の寄り道をやめて直行を優先します。",
        },
        Move {
            goal: "今の先着で援助金を得て優勝を狙う",
            choose: "売り場を見送り、手持ちの移動カードで今の目的地へ直行します。",
            benefit: "先に動けるうちに援助金を狙い、最遠で取り残される危険も減らせます。",
            concession: "最後のカードを使い切って先着を逃すと、次の行き先を選びにくくなります。",
            watch: "相手が動いたら、実際に着いた人がいるか、ほかに届きそうな人がいるかを確かめます。",
            switch: "一人が離れても、ほかに届きそうな人が残る間は急ぎます。全員が遠ざかり、補充後にも動けるなら寄り道を再検討します。",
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
            switch: "一人が離れても、ほかに届きそうな人がいれば先着を急ぎます。全員が遠く通常の移動でも競えるなら、追加のカードは残します。",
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
    headline: "今期の収益と引き換えに、次の移動費まで使うかを考えます",
    mechanism: "移動費を残して収益を上積みできれば、先着を狙いながら決算で総資産の差を縮められたのかもしれません。",
    reasoning: "通常価格で同額の物件に替わるなら、購入額は損益に含めません。最終手番で独占や他の収支がなければ、総資産の差は今期の追加収益だけです。ゼロなら買う利点はなく、決算後に収益を足し直しません。",
    alternative: "先着の援助金などで現金に余裕ができ、後から物件を買えた可能性もあります。まだ得ていない援助金を当てにしないと移動費が足りないなら、購入を見送ります。",
    moves: [
        Move {
            goal: "決算で収益を上積みして優勝を狙う",
            choose: "独占の成否も含め、3月末に受け取る収益が増える物件を買います。移動費を切り崩す追加購入は見送ります。",
            benefit: "決算まで持ち続ければ、残る手番がなくても今期の収益を得られます。",
            concession: "現金が減り、相手が先着して進路が変わると、新たな移動費を出しにくくなります。",
            watch: "残金と、追加で買った場合に今期の収益がさらに増えるかを確かめます。",
            switch: "収益が増えないか、実際に使える次の移動手段を失うなら、そこで買うのをやめます。",
        },
        Move {
            goal: "現金不足で動けなくなるのを防ぎ下位を避ける",
            choose: "今の物件を見送り、次に使える移動カードの購入資金を残します。",
            benefit: "先着を争える間に移動を補えます。",
            concession: "今期の収益を譲り、戻る前に相手が同じ物件を買う機会を残します。",
            watch: "次の自分の手番までに3人の誰が目的地や物件駅に届きそうかを見ます。",
            switch: "先着されて行き先が替わったら必要な予算も変わります。次に買える時点で移動費が浮き、今期の収益が増えるなら購入に戻ります。",
        },
    ],
};
const MINUS: Decision = Decision {
    headline: "近道で赤マスに止まる前に、残したい現金を決めます",
    mechanism: "赤マスの出費を避けた分、到着までの移動手段や物件に現金を回せたのかもしれません。",
    reasoning: "青マスの収入も赤マスの支出も回数だけで金額は決まりません。次の自分の手番までに3人のうち一人でも届きそうなら、迂回で譲る先着の機会も大きくなります。",
    alternative: "そもそも目的地への近道に赤マスが少なかったのかもしれません。実際に止まれる駅を比べ、遠回りでも同じ出費を避けられないなら近道に戻します。",
    moves: [
        Move {
            goal: "手元の現金を守って下位を避ける",
            choose: "近道を見送り、少し遠くても赤マスの出費を避けられる駅を選びます。",
            benefit: "次の買い物に回せる現金を守れます。",
            concession: "急ぐ相手に先着を譲り、到着時に自分が最遠なら通常は貧乏神がつきます。",
            watch: "相手が動くたびに、先着しそうな人と自分が最遠になる危険を確かめます。",
            switch: "先着されると自分が最遠になりそうなら、出費を抑えるより距離を詰める手を優先します。",
        },
        Move {
            goal: "先着の援助金で優勝を狙う",
            choose: "迂回を見送り、赤マスに止まってでも近道で目的地へ近づきます。",
            benefit: "相手に先を越される前に先着を争えます。",
            concession: "出費のうえ先着を逃すと、買い物に回す現金が減ったままです。",
            watch: "残金と、先を争う3人がそれぞれどこまで近づいたかを確かめます。",
            switch: "一人が離れても競合が残れば急ぎます。全員が遠ざかり、迂回しても間に合うなら出費を避けます。",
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
            "先着できなかった試合にも停車の差があります。補充で目的地以外に届く駅が増えるかが手掛かりです。"
        }
        ("H2", _) => {
            "到着なしでも入賞と下位に分かれました。援助金が入らなくても選べる手に注目します。"
        }
        ("H3", _) => {
            "総資産が伸びなかった試合でも入賞の余地がありました。手元の現金と次の出費を見比べます。"
        }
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
            "出費のある試合で収益順位に差が出ました。手元が減ったときこそ、買うと失う移動の機会を先に見積もります。"
        }
        ("H8", _) => "出費のある試合でも入賞できています。出費の後に選べる進路を見比べます。",
        ("P-S", _) => {
            "入賞した試合に多い立ち寄りが、先着の機会を一度譲っても見合うのはどんなときかを考えます。"
        }
        (_, Metric::Revenue) => {
            "相手との収益順位の差は、自分の順位の動きのほうが大きい比較です。その相手が同じ物件駅に届く前に、買っても動けるかを確かめます。"
        }
        (_, Metric::Destination) => {
            "相手の到着回数の変化より、自分の変化が大きい比較です。その相手に先を越される前に使える手札を見ます。"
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
    let [a, b] = match (id, metric) {
        ("H1", Metric::Shop) => [
            "補充して次の先着で優勝を狙う",
            "今の先着で援助金を狙い下位を避ける",
        ],
        ("H1", Metric::Minus) => [
            "出費を抑え優勝争いに備える",
            "先着の機会を残して下位を避ける",
        ],
        _ => [first.goal, second.goal],
    };
    let (presentation, actions) = match hint {
        "single" => {
            let goal = if id.starts_with(['X', 'Y', 'Z']) {
                "この相手より上の順位を狙う"
            } else {
                a
            };
            ("single", vec![first.render(id, one, goal)])
        }
        "tradeoff" => (
            "tradeoff",
            vec![
                first.render(id, guide.tradeoff, a),
                second.render(id, guide.tradeoff, b),
            ],
        ),
        _ => (
            if hint == "branch" { "branch" } else { "list" },
            vec![first.render(id, one, a), second.render(id, two, b)],
        ),
    };

    let review = if metric == Metric::Revenue {
        "次に動けるなら、相手3人が先に着くと必要な移動費が変わるかも見ます。"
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
