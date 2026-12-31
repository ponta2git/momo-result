//! Card-shop stops. The log does not say which cards, if any, changed hands.
use super::{Guide, Move, Moves, rules};

pub(super) const NOTE: &str = "次に動くまでとその直後の3人の手番を見ます。相手の先着時に自分だけが最遠だと、通常は貧乏神がつきます。最後の手番は補充せず、今届く目的地の援助金と買える物件の増収を比べます。";

pub(super) fn guides(id: &str) -> &'static [Guide] {
    match id {
        "N-S" | "H2" => &[PROPERTY],
        "H1" => &[FINISH],
        "H4" => &[ORDER],
        "H6" => &[BUDGET],
        "P-S" => &[RACE, FLEX],
        "X-S" | "Y-S" | "Z-S" => &[PEERS, RACE],
        _ => &[],
    }
}

const DETOUR: Move = Move {
    when: "3人とも遠く、予算と空き枠があり、補充後の手番で直行より早く先着を狙え、援助金がカード代と見送る増収の合計を上回るとき",
    goal: "出遅れを取り戻す",
    choose: "直行を見送り、売り場で先着を早める移動カードだけを買います。",
    benefit: "手持ちだけで進むより早く援助金を狙えます。",
    concession: "カード代を払い、目的地に近づく一手を譲ります。",
    watch: "誰が目的地に近づいたか、自分が最遠にならないかを見ます。",
    switch: "誰かが迫り、先着を争えるなら直行します。届かなくても自分だけが最遠なら、手札で近づきます。",
};
const DIRECT: Move = Move {
    when: "最終手番など、補充の条件が一つでも欠けるとき",
    goal: "今の一手で収入を狙う",
    choose: "補充を見送り、先着を争えるなら直行します。相手が着きそうで自分だけが最遠なら手札で近づき、ほかは今期の増収を狙います。",
    benefit: "カード代を残し、今届く駅を逃さずに済みます。",
    concession: "今の手札で届かない駅は見送ります。",
    watch: "手持ちで届く駅と、次に動く相手の位置を見ます。",
    switch: "3人とも離れ、補充で先着が早まり、カード代を引いても物件より得なら売り場を再検討します。",
};
const RACE: Guide = Guide {
    key: "detour",
    rules: &[rules::SHOP, rules::LAND, rules::RACE],
    headline: "売り場に寄る一手を、買ったカードで取り戻せるか見ます",
    question: "直行と補充のどちらが先に目的地に届きますか？",
    mechanism: "補充に一手使っても、先着を争えるほど移動が早まったのかもしれません。",
    reasoning: "一人が離れても、ほかに先着しそうな人がいれば急ぐ理由が残ります。",
    alternative: "手札や時間に余裕があって寄れただけかもしれません。同じ手番に届くなら直行します。",
    moves: Moves::Branch(&[DETOUR, DIRECT]),
};

const BUY_FOR_PROPERTY: Move = Move {
    when: "単独最遠を避けられ、補充後に使う手番と物件代が残り、先に買われにくい物件と手持ちで届く駅との収益差がカード代を上回るとき",
    goal: "カード代を引いても決算で差をつける",
    choose: "売り場に必要な移動カードがあり、予算と空き枠が足りるなら、直行を見送り買い足します。",
    benefit: "手持ちだけでは届かない物件の収益を狙えます。",
    concession: "先に買われると、カード代と一手が無駄になりかねません。",
    watch: "狙った物件の残りと、相手の先着時に自分が最遠にならないかを見ます。",
    switch: "先に買われたら別の物件駅に直行します。相手の先着で単独最遠になりそうなら、手札で目的地に近づく方を優先します。",
};
const SKIP_FOR_PROPERTY: Move = Move {
    when: "先に買われそうな場合など、補充の条件が一つでも欠けるとき",
    goal: "今の購入機会を逃さない",
    choose: "補充を見送り、今買える物件のある駅に直行します。相手の先着が迫り自分だけが最遠なら、手札で近づく方を優先します。",
    benefit: "寄り道せず、カード代を物件の購入に回せます。",
    concession: "補充すれば届く遠くの物件を諦めます。",
    watch: "今買える物件の収益と、同じ駅を狙える人を見ます。",
    switch: "次も動けて、先に買われにくくカード代を引いても得な物件があれば、補充の条件を見直します。",
};
const PROPERTY: Guide = Guide {
    key: "reach-property",
    rules: &[rules::SHOP, rules::INCOME, rules::RACE],
    headline: "先着が遠いときは、補充で届く物件駅の収益を見ます",
    question: "カード代を引いても、手持ちで行ける駅より増収になりますか？",
    mechanism: "目的地に着けなくても、補充で収益の増える駅に届いたのかもしれません。",
    reasoning: "直行でも先着が難しいときの判断です。狙う物件を先に買われそうなら、手持ちで買える別の物件を探します。",
    alternative: "先に物件を買い、余裕ができてから寄れた可能性もあります。手持ちで同じ手番に届くなら補充を省きます。",
    moves: Moves::Branch(&[BUY_FOR_PROPERTY, SKIP_FOR_PROPERTY]),
};
const FINISH: Guide = Guide {
    key: "protect-lead",
    rules: &[rules::INCOME, rules::SHOP, rules::LAND, rules::RACE],
    headline: "収益で先行したら、相手の援助金で首位が入れ替わるか見ます",
    question: "売り場に寄っても、決算で首位を守れそうですか？",
    mechanism: "先着を急がずに済む間に、補充でさらに収益を伸ばせたのかもしれません。",
    reasoning: "相手が先着した場合の総資産と、自分の決算見込みを比べます。収益の順位だけでは勝敗は決まりません。",
    alternative: "もともと位置に恵まれていたかもしれません。手持ちで同じ手番に届くなら直行します。",
    moves: Moves::Branch(&[
        Move {
            when: "相手の先着でも首位を守れ、単独最遠を避けられるとき。物件代と補充後に使う手番も残り、先に買われにくく、直行との収益差がカード代を上回る場合に限ります。",
            goal: "増収で優勝を確かにする",
            ..BUY_FOR_PROPERTY
        },
        Move {
            when: "逆転や単独最遠のおそれがあるなど、補充の条件が一つでも欠けるとき",
            goal: "直行で首位を守る",
            choose: "補充を見送り、逆転を防げるなら直行します。相手が着きそうで自分だけが最遠なら手札で近づき、ほかは今買える物件を探します。",
            benefit: "相手への援助金を防ぐか、決算の収入を増やす機会が残ります。",
            watch: "先着しそうな人と、援助金を含めた首位との差を見ます。",
            switch: "首位を守れて最遠の心配もなければ、今買える物件と補充後の物件の増収を比べ直します。",
            ..DIRECT
        },
    ]),
};
const ORDER: Guide = Guide {
    key: "shop-order",
    rules: &[rules::SHOP, rules::LAND, rules::RACE],
    headline: "苦戦した番手では、補充後に誰が先に動くか数えます",
    question: "買ったカードを使えるのは、相手の先着より前ですか？",
    mechanism: "同じ距離でも、手番の順で補充に使える余裕が変わったのかもしれません。",
    reasoning: "自分の後に動く人と、翌月に自分より先に動く人を続けて見ます。",
    moves: Moves::Branch(&[
        Move {
            when: "補充後に使う手番まで3人とも遠く、予算と空き枠があり、直行より早く先着を狙え、援助金がカード代と見送る増収の合計を上回るとき",
            ..DETOUR
        },
        DIRECT,
    ]),
    ..RACE
};
const BUDGET: Guide = Guide {
    key: "shop-funds",
    rules: &[rules::SHOP, rules::INCOME, rules::RACE],
    headline: "下位の次戦は、援助金からカード代を引いて物件の増収と比べます",
    question: "物件代を移動に回せば、先着で追い上げられそうですか？",
    mechanism: "物件代を移動に回す場面を選び、先着で入賞に近づけたのかもしれません。",
    reasoning: "前の試合の順位にかかわらず、今の手札で先着を争えるかと、今期の増収を見ます。",
    alternative: "資金に余裕があって立ち寄れただけかもしれません。手持ちで先着を争えるなら補充を省きます。",
    moves: Moves::Branch(&[
        Move {
            when: "3人とも遠く、予算と空き枠があり、補充後の手番で初めて先着を争え、援助金がカード代と見送る増収の合計を上回るとき",
            goal: "援助金で下位を抜ける",
            choose: "物件駅への直行を見送り、売り場で先着に必要な移動カードだけを買います。",
            benefit: "今の資金で買う物件よりも大きな収入を狙えます。",
            concession: "先着を逃すと、カード代の分だけ物件の予算も減ります。",
            ..DETOUR
        },
        Move {
            switch: "3人とも離れ、補充で初めて先着を争えてカード代を引いても得なら、売り場を再検討します。",
            ..DIRECT
        },
    ]),
};
const PEERS: Guide = Guide {
    key: "shop-contest",
    rules: &[rules::SHOP, rules::INCOME, rules::RACE],
    headline: "売り場に寄る間に、誰が同じ物件を買えるか見ます",
    question: "補充で届く物件を、ほかの3人より先に買えそうですか？",
    mechanism: "手札を補っても相手に先を越されにくい駅を選べたのかもしれません。",
    reasoning: "比較した相手のほかに、同じ物件を買える人と、目的地に先着しそうな人も見ます。",
    alternative: "相手が別の駅を狙い、寄り道の余裕ができたのかもしれません。同じ手番に届くなら直行します。",
    moves: Moves::Branch(&[
        Move {
            goal: "競争の少ない物件で差をつける",
            watch: "3人の位置と、その物件を買える資金がある人を見ます。",
            ..BUY_FOR_PROPERTY
        },
        Move {
            switch: "競争相手が離れ、補充後に使う手番があり、カード代を引いても得な物件が残れば売り場を再検討します。",
            ..SKIP_FOR_PROPERTY
        },
    ]),
};
const FLEX_WHEN: &str = "3人とも遠く、今なら先着を狙える場面。補充後の次の手番に買える物件が先に買われにくく、手持ちで届く駅との収益差がカード代を上回るとき";
const FLEX: Guide = Guide {
    key: "shop-priority",
    rules: &[rules::INCOME, rules::SHOP, rules::LAND, rules::RACE],
    headline: "今の援助金と、補充して買う物件の増収を比べます",
    question: "決算の収入を増やしますか、それとも今の先着を優先しますか？",
    mechanism: "先着を急がず、手持ちだけでは届かない物件を狙う余裕があったのかもしれません。",
    reasoning: "先着を譲っても決算で追いつけるか見ます。相手が迫るか補充が難しければ直行し、先着も難しければ近くの物件で増収を狙います。",
    alternative: "すでに十分な手札があって寄れたのかもしれません。同じ物件駅に手持ちで同じ手番に届くなら補充は省きます。",
    moves: Moves::Tradeoff(&[
        Move {
            when: FLEX_WHEN,
            goal: "物件の収益で追い上げる",
            choose: "今の先着を見送り、売り場で予算と空き枠に収まる移動カードを買って物件駅を狙います。",
            benefit: "先着を逃しても決算の収入を増やせる見込みが立ちます。",
            concession: "カード代を払い、相手に援助金を取る機会を譲ります。",
            watch: "狙った物件の残りと、目的地に近づく相手を見ます。",
            switch: "先に買われそうなら目的地へ向かいます。先着に届かなくても、自分だけが最遠なら手札で近づきます。",
        },
        Move {
            when: FLEX_WHEN,
            goal: "今の援助金を押さえる",
            choose: "売り場を見送り、今の手札で目的地へ直行します。",
            benefit: "先着すれば、カード代を残して相手への援助金も防げます。",
            concession: "補充して狙えた物件を先に買われるおそれがあります。",
            watch: "移動後の距離と、次に誰が先着を争えるかを見ます。",
            switch: "先着が難しくなったら、単独最遠を避けつつ、カード代を引いても得な物件を探します。",
        },
    ]),
};
