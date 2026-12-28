//! Each family describes a possible future position, not reconstructed play.
//! The two moves are alternatives. A layout hint only selects an approved
//! framing of those moves, never a different observation or objective.
use super::{Metric, Value, json};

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
        let when = format!("次の自分の手番も残り、{when}");
        json!({"when":when,"goal":goal,"choose":self.choose,
            "benefit":self.benefit,"concession":self.concession,
            "watch":self.watch,"switch":self.switch,"refs":[id]})
    }
}

struct Decision {
    headline: &'static str,
    question: &'static str,
    mechanism: &'static str,
    reasoning: &'static str,
    alternative: &'static str,
    situation: &'static str,
    branch: [&'static str; 2],
    moves: [Move; 2],
}

const SHOP: Decision = Decision {
    headline: "売り場を経由する前に、次の行き先を比べます",
    question: "売り場で補充すると、今の手札より行き先が広がりますか？",
    mechanism: "移動の選択肢が増えれば、目的地が変わっても進路を選び直しやすくなりそうです。",
    reasoning: "補充のために使う手番と、その後に使える手番を比べます。寄り道の間に相手が先着すると行き先も変わるので、今の目的地以外に届く駅も考えます。",
    alternative: "もともと移動に余裕があり、途中で売り場を選べた可能性もあります。手札で十分に動けるなら、寄り道を省いて先着を狙います。",
    situation: "手持ちの移動カードで先着を狙える一方、途中の売り場で補充もできるとき",
    branch: [
        "手持ちでは届く駅が少なく、売り場を経由できるとき",
        "手持ちの移動カードで目的地に届きそうで、寄ると先を越されそうなとき",
    ],
    moves: [
        Move {
            goal: "移動手段を増やして下位を避ける",
            choose: "近道を見送って売り場に止まり、予算と空き枠の範囲で行き先を増やせる移動カードを探します。",
            benefit: "予算に合うカードがあれば、次の移動の候補を増やせます。",
            concession: "先着を狙う相手に距離を詰める時間を渡します。",
            watch: "品ぞろえと、買い足せば新たに届く駅を確かめます。",
            switch: "手持ちで足りるか、買えるカードがなければ購入を見送り、次は今の手札で進みます。",
        },
        Move {
            goal: "先着で優勝を狙う",
            choose: "売り場での補充を見送り、移動カードを使って目的地へ直行します。",
            benefit: "補充に使う手番を先着争いに回せます。",
            concession: "先着を逃すと、次に使える移動手段が減ります。",
            watch: "直後に動く相手が今の目的地に届いたかを見ます。",
            switch: "先着されたら、新しい目的地への道沿いで補充できる駅を探します。",
        },
    ],
};
const DESTINATION: Decision = Decision {
    headline: "先着争いに移動カードを使う場面を絞ります",
    question: "次の手番を待つと相手に先を越されそうですか？",
    mechanism: "先着を争う場面まで移動カードを残せると、相手より先に届いて援助金を得る機会が増えそうです。",
    reasoning: "ほかの人が次の自分の手番までに届きそうなら、今の手札で先着を争う価値が上がります。実際に先着されると目的地が変わるので、今は遠いならカードを残す意味があります。",
    alternative: "目的地が近くに移ったために到着が増えた可能性もあります。通常の移動でも届きそうなら、カードを残して次の行き先に備えます。",
    situation: "移動カードを使えば今の目的地が射程に入るとき",
    branch: [
        "カードで届きそうで、待つと先を越されそうなとき",
        "手持ちの移動カードを使わなくても、次の手番まで先着を争えそうなとき",
    ],
    moves: [
        Move {
            goal: "先着で優勝を狙う",
            choose: "途中の買い物を見送り、移動カードを使って目的地に向かいます。",
            benefit: "相手が動く前に到着を狙えます。",
            concession: "届かなかった場合にも使ったカードは残りません。",
            watch: "直後の相手の到着と、残った手札を確かめます。",
            switch: "先着されたら、今の進路を離れて新しい目的地に向き直ります。",
        },
        Move {
            goal: "移動手段を残して下位を避ける",
            choose: "移動カードは残し、通常のサイコロで目的地へ近づきます。",
            benefit: "行き先が変わっても、手札で距離を稼げます。",
            concession: "相手に先着の機会を残します。",
            watch: "ほかの相手が目的地に近づいたかを見ます。",
            switch: "先着を争う相手が増えたら、次の手番でカードを使います。",
        },
    ],
};
const REVENUE: Decision = Decision {
    headline: "物件を買う前に、決算までに残す現金を決めます",
    question: "物件を買っても、移動カードを買う余裕は残りますか？",
    mechanism: "決算まで保有できる物件なら、見込める収益が最後の差を縮める助けになるかもしれません。",
    reasoning: "先着争いで相手が近づくと、移動のための出費も考えたいところです。通常の購入で現金は物件に替わります。今期の収益と次に必要な現金の両方を考えます。",
    alternative: "先着などで現金に余裕ができてから物件を増やせた可能性もあります。手元が苦しいときは安い物件でも買うのを待ちます。",
    situation: "補充の予算を残して収益の見込める物件を買えるとき",
    branch: [
        "今期の収益が見込め、購入後も補充の予算が残るとき",
        "購入すると補充の予算が足りないとき",
    ],
    moves: [
        Move {
            goal: "決算の収益で優勝を狙う",
            choose: "移動カードの予算を取り分け、残りで買える物件から決算での見込み収益が最も高いものを選びます。",
            benefit: "決算で受け取れる収益を増やす機会があります。",
            concession: "手元の現金が減り、次の駅での買い物が限られます。",
            watch: "購入後の現金で次の補充ができるかを見ます。",
            switch: "補充の予算を割り込むなら追加購入をやめます。",
        },
        Move {
            goal: "現金不足による下位転落を避ける",
            choose: "今の駅での購入を見送り、移動カードの補充に現金を残します。",
            benefit: "相手に先着されても次の移動を準備できます。",
            concession: "今の物件を相手に買われる可能性があります。",
            watch: "次に買える物件と手持ちの移動カードを確かめます。",
            switch: "補充が不要になり、決算までに物件駅に止まれたら購入を検討します。",
        },
    ],
};
const MINUS: Decision = Decision {
    headline: "近道で失いそうな現金と、遠回りの手間を比べます",
    question: "マイナス駅に止まっても次の買い物ができそうですか？",
    mechanism: "マイナス駅での出費を抑えられれば、物件や移動手段を買う余裕が残りそうです。",
    reasoning: "迂回する間に、相手が先着することもあります。次の買い物に必要な現金と、争っている相手の位置を見比べます。",
    alternative: "目的地への道にマイナス駅が少なかった可能性もあります。迂回しても出費の危険が変わらなければ、近道を選びます。",
    situation: "買い物の予算を確保でき、近道のマイナス駅と出費を避ける遠回りを選べるとき",
    branch: [
        "近道のマイナス駅で出費すると次の買い物が難しく、迂回できるとき",
        "マイナス駅の出費に耐えられ、近道なら先着を争えそうなとき",
    ],
    moves: [
        Move {
            goal: "出費を抑えて下位を避ける",
            choose: "目的地への近道を外れ、遠回りでも出費のない停車先を選びます。",
            benefit: "次の買い物に使う現金を守りやすくなります。",
            concession: "近道を通る相手に先着の機会を渡します。",
            watch: "先着を狙う相手と目的地の距離を見ます。",
            switch: "相手に先着されたら、新しい目的地に合わせて迂回を切り上げます。",
        },
        Move {
            goal: "先着で優勝を狙う",
            choose: "遠回りを見送り、先着を争える近道のマイナス駅に止まります。",
            benefit: "遠回りするより目的地に近づけます。",
            concession: "停車で現金を失い、次の購入が限られるおそれがあります。",
            watch: "停車後の残金と相手の進路を見ます。",
            switch: "次の買い物に響くほど現金が減ったら、次は出費の少ない道を選びます。",
        },
    ],
};

// These prompts are prospective. They never take a final rank or an end-of-game
// condition as information that was available during the original match.
fn perspective(id: &str) -> &'static str {
    match id {
        "H1" => "収益で先頭を争えそうなとき、優勝に向けてほかにどこで差をつけられるか考えます。",
        "H2" | "N-S" => {
            "先着を逃しても入賞を争えるように、まだ目的地に着いていない場面を考えます。"
        }
        "H3" => "総資産で出遅れたら、手元の現金と保有物件を分けて考えます。",
        "H4" => "同じ番手を引いたら、前後に動く人の位置と進路を確かめます。",
        "H5" => "銀次の被害で手持ちの現金が減ったら、残金で選べる手を考えます。",
        "H6" => "前の試合で下位に終わったら、先着を急ぐ前に手元の選択肢を比べます。",
        "H7" => "先着して援助金を得たら、その使い道と次の目的地への移動手段を考えます。",
        "H8" => "出費が重なったら、手元の現金で次の行き先を選べるかを確かめます。",
        "P-S" => "先着の見込みが変わっても、入賞を争うために次の移動を残せるか考えます。",
        _ => "この相手と順位を争うなら、相手が次の自分の手番までに届く駅も考えます。",
    }
}

pub(super) fn proposal(
    metric: Metric,
    id: &str,
    statement: &str,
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
    let [one, two] = decision.branch;
    // H1 splits wins from non-wins. The observed direction there belongs
    // to the win-seeking move, even for preparation or avoiding a cash loss.
    let goals = match (id, metric) {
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
    let [a, b] = goals;
    let (presentation, actions) = match hint {
        "single" => {
            let goal = if id.starts_with(['X', 'Y', 'Z']) {
                "この相手より上の順位を狙う"
            } else {
                match (id, metric) {
                    ("H1", _) => a,
                    (_, Metric::Revenue) => "今期の収益を増やして入賞を狙う",
                    (_, Metric::Destination) => "先着の援助金で入賞を狙う",
                    _ => a,
                }
            };
            ("single", vec![first.render(id, one, goal)])
        }
        "tradeoff" => (
            "tradeoff",
            vec![
                first.render(id, decision.situation, a),
                second.render(id, decision.situation, b),
            ],
        ),
        _ => (
            if hint == "branch" { "branch" } else { "list" },
            vec![first.render(id, one, a), second.render(id, two, b)],
        ),
    };
    let reasoning = format!("{}{}", perspective(id), decision.reasoning);
    json!({"status":"proposal","presentation":presentation,"headline":decision.headline,
        "observation":statement,"mechanism":decision.mechanism,"reasoning":reasoning,
        "alternative":decision.alternative,"question":decision.question,"check":check,
        "actions":actions,"evidence":[id],
        "limitations":"試合終了時の記録からは、途中の位置や手札、購入・使用の有無や順序は分かりません。反例が見当たらなくても、手の効果は確かめられません。"})
}
