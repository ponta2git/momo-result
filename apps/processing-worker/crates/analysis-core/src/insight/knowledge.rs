//! Only the decision's rules and playable conditions are sent to the
//! selector. Keep each condition beside its move, and render the full
//! advice locally after checking the edition and reference.
//! See series-review-playbook.md for the sources keyed by publisher.
use super::{EvidenceUse, Metric, PrepareError, Prepared, Rules, Source, VERSION};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) struct Move {
    pub(super) when: &'static str,
    pub(super) goal: &'static str,
    pub(super) choose: &'static str,
    pub(super) benefit: &'static str,
    pub(super) concession: &'static str,
    pub(super) watch: &'static str,
    pub(super) switch: &'static str,
}

pub(super) struct Guide {
    source: &'static str,
    fact: &'static str,
    limit: &'static str,
    pub(super) question: &'static str,
    pub(super) tradeoff: &'static str,
    pub(super) headline: &'static str,
    pub(super) mechanism: &'static str,
    pub(super) reasoning: &'static str,
    pub(super) alternative: &'static str,
    pub(super) moves: [Move; 2],
}

impl Guide {
    fn material(&self) -> Value {
        let [first, second] = &self.moves;
        json!({"source": self.source, "fact": self.fact, "limit": self.limit,
            "question": self.question, "branches": [first.when, second.when],
            "tradeoff": self.tradeoff})
    }
}

const SHOP: Guide = Guide {
    source: "GameWith 駅一覧・KONAMI",
    fact: "売り場で売買できる。カード駅での入手とは別。",
    limit: "停車は購入の証拠にならない。経路・品ぞろえ・資金・所持枠は盤面で確認。",
    question: "直行を見送ると、補充後にどの駅へ行けるようになりますか？",
    tradeoff: "次の手番も残り、手持ちで今の先着を狙える場面。売り場に寄れば行き先が増え、相手に一手譲ってもまだ先着を争えます",
    headline: "売り場に寄る前に、今の手札で届く駅を確かめます",
    mechanism: "補充したカードで物件駅にも届き、先着を逃しても今期の収益を増やせたのかもしれません。",
    reasoning: "一人が離れても、次の自分の手番までに誰かが先着しそうなら、手持ちで届くうちに直行します。手札を使い切ると次の移動手段が減ります。間に合わないときは今期の収益を増やせる物件駅も候補です。最後の手番なら後で使うための補充は見送ります。",
    alternative: "もともと手札に余裕があって寄れたのかもしれません。行ける駅が増えても、目当ての物件駅には今の手札だけで同じ手番に届くなら、寄り道を省きます。",
    moves: [
        Move {
            when: "次の手番も残り、補充で行き先が増えるとき。3人とも遠く寄っても先着を争えるか、直行でも間に合わず物件駅を狙う場面です",
            goal: "優勝争いを続ける手札を残す",
            choose: "経路と品ぞろえ、予算と空き枠を確かめます。条件がそろえば直行を見送り、売り場で移動カードを補充します。",
            benefit: "補充できれば、目的地が変わっても別の駅を狙えます。",
            concession: "直行より遅れることがあります。相手が着いたとき自分だけが最遠なら、通常は貧乏神がつきます。",
            watch: "補充した手札で新たに届く駅と、先に動ける人の進路を確かめます。",
            switch: "相手が近づき、まだ自分も先着を争えるなら、これ以上寄らずに直行します。先に届きそうにないなら、補充した手札で物件駅を狙えるか見ます。",
        },
        Move {
            when: "手持ちの移動カードなら先着を狙えて、寄ると先を越されそうなとき。今が最後の手番で、カードで先着の見込みが上がる場合も含みます",
            goal: "先着の援助金で下位への転落を防ぐ",
            choose: "売り場を見送り、手持ちの移動カードで今の目的地へ直行します。",
            benefit: "相手に手番を渡す前に、今の目的地を狙えます。",
            concession: "手札を使っても届かなければ、次の移動手段が減ります。",
            watch: "相手が動いたら、実際に着いた人がいるか、ほかに届きそうな人がいるかを確かめます。",
            switch: "3人とも離れ、寄っても間に合い、補充後にも動けるなら、行き先が増える寄り道を再検討します。",
        },
    ],
};

const DESTINATION: Guide = Guide {
    source: "KONAMI",
    fact: "進行系カードで移動できる。",
    limit: "手札や効果、到着の可否を戦績で補わない。",
    question: "手札を使うと、普通のサイコロより早く先着を狙えますか？",
    tradeoff: "次の手番も残り、普通のサイコロでも届く見込みがあり、カードでさらに先着を狙いやすいとき",
    headline: "先を越される前に、手持ちの移動カードを使うか決めます",
    mechanism: "通常の移動では届きにくい距離を手札で埋め、先着の援助金を得る機会が増えたのかもしれません。",
    reasoning: "3人のうち誰が次の自分の手番までに届きそうかを見ます。手札でも間に合わないなら、今の目的地のためには使いません。最終手番は温存しても次に使えません。",
    alternative: "新しい目的地が近く、移動カードに頼らず着けた可能性もあります。普通のサイコロでも十分に届きそうで、後に難所が残るなら温存します。",
    moves: [
        Move {
            when: "手持ちのカードで先着の見込みが上がる場面。普通のサイコロでは厳しいときや、自分の最終手番",
            goal: "先着の援助金で優勝を狙う",
            choose: "途中の買い物を見送り、移動カードを使って今の目的地を狙います。",
            benefit: "相手が動く前に、先着できる見込みを高めます。",
            concession: "届かなくてもカードを失い、次の移動手段が減ります。",
            watch: "移動後の距離と手札、続いて動ける相手を確かめます。",
            switch: "一人が離れても、ほかに届きそうな人がいて自分も競えるなら急ぎます。間に合わないときや、全員が離れて普通のサイコロでも競えるときは、後で使える手札を残します。",
        },
        Move {
            when: "通常の移動でも先着を争え、残すカードを後で使えるとき",
            goal: "次の移動手段を残して下位を避ける",
            choose: "移動カードの使用を見送り、普通のサイコロで近づきます。",
            benefit: "進路が変わっても、必要なときに距離を稼げます。",
            concession: "出目次第で、相手が先に動ける時間を渡します。",
            watch: "自分の出目で残った距離と、相手が動くたびに変わる先着の見込みを見ます。",
            switch: "次の手番でも誰も着いておらず、待つと先を越されそうなら、手札で先着の見込みが上がるか確かめます。自分の最終手番なら、全員が遠くても同じです。",
        },
    ],
};

const REVENUE: Guide = Guide {
    source: "KONAMI・攻略大百科・GameWith 総資産",
    fact: "通常は現金と物件評価額が総資産。3月末に物件収益を受け取り、独占で収益が変わる。",
    limit: "収益順位と総資産順位は別。同額の交換か、今期の収益、独占・例外を確認。決算後は再加算しない。",
    question: "今この物件を買っても、次に必要な移動費は残りますか？",
    tradeoff: "次の手番も残り、今買えば今期の収益が増える場面。予定した移動費は残せますが、目的地が替わると予算が足りないかもしれません",
    headline: "移動カードの予算を先に決めて、物件を選びます",
    mechanism: "移動費を残して物件を買えたことで、先着を狙いつつ決算でも総資産を伸ばせたのかもしれません。",
    reasoning: "通常価格で現金が同額の物件に替わるなら、購入額は損益に含めません。最終手番に独占や他の収支がなければ、総資産の差は今期の追加収益だけです。ゼロなら差はなく、マイナスなら不利です。決算後に収益を足し直しません。",
    alternative: "すでに手札がそろい、移動費が要らなかった可能性もあります。目当ての駅まで手持ちだけで届くなら、買い足す予定だったカード代も物件に回せます。",
    moves: [
        Move {
            when: "今期の収益が増え、必要な移動費も残り、次の独占を待つ利点がないとき。自分の最終手番なら次の移動費は不要です",
            goal: "決算で収益を上積みして優勝を狙う",
            choose: "必要な移動カードの予算を先に確保します。物件に使える分は現金で残さず、独占も含めて3月末の収益が増える物件を買います。",
            benefit: "決算まで持ち続ければ、残る手番がなくても今期の収益を得られます。",
            concession: "現金が減り、相手が先着して進路が変わると、新たな移動費を出しにくくなります。",
            watch: "残金を確かめます。次も動けるなら、相手の進路を見て必要な移動費を見直します。",
            switch: "移動費が足りなくなるか、今期の収益が増えないなら見送ります。待てばもっと収益の高い独占を狙える場合も、その資金を残します。",
        },
        Move {
            when: "次の手番も残り、今買うと移動カードの予算が足りなくなるか、より収益の高い独占を逃すとき",
            goal: "次に必要な現金を残して下位を避ける",
            choose: "今の物件は見送り、次の移動カードや独占に必要な購入資金を残します。",
            benefit: "次の目的地に向かう手段や、独占を狙う余地を残せます。",
            concession: "今期の収益を逃し、戻る前に相手に物件を買われるかもしれません。",
            watch: "相手が動いたら、目当ての物件が残っているか、まだ移動費が要るかを見ます。",
            switch: "次に買える時点で必要な現金に余裕ができ、今買うほうが今期の収益を増やせるなら、購入に戻ります。",
        },
    ],
};

const MINUS: Guide = Guide {
    source: "KONAMI",
    fact: "通常、青マスは収入、赤マスは支出。",
    limit: "停車回数から金額や他の経路は分からない。",
    question: "赤マスの出費を引き受けてでも、次の手番で援助金を狙いますか？",
    tradeoff: "次の手番も残り、赤マスの近道なら次に先着を争え、移動費も残る場面。遠回りなら先を越されそうですが、今期の収益を増やす物件に現金を回せます",
    headline: "赤マスの近道で、先着を争える手番が変わるかを見ます",
    mechanism: "赤マスの出費を避けた分、到着までの移動手段や物件に現金を回せたのかもしれません。",
    reasoning: "決算までの収入を見積もり、下位回避や逆転優勝に援助金が必要かを考えます。一人が遠ざかっても、次の自分の手番までにほかの人が届きそうなら競争は続きます。",
    alternative: "もともと近道にも赤マスが少なかったのかもしれません。実際に止まれる駅を比べ、遠回りでも同じ出費を避けられないなら、距離を縮める方を選びます。",
    moves: [
        Move {
            when: "援助金が不要か、遠回りでも同じ手番に届きそうなとき。近道でも先着できそうにないとき、移動費が不足するとき、最終手番で近づくだけのときも同じです",
            goal: "出費を抑えて優勝争いに必要な現金を守る",
            choose: "近道を見送り、遠回りでも赤マスの出費を避けられる駅を選びます。",
            benefit: "現金が減りにくく、手番が残れば買い物に回せます。",
            concession: "遠回りで相手に先着を許すことがあります。そのとき自分だけが最遠なら、通常は貧乏神がつきます。",
            watch: "相手が動くたびに、先着しそうな人と自分が最遠になる危険を確かめます。",
            switch: "援助金が必要なら、移動費を残せて、近道でしか次に先着を争えない場合に限り、赤マスの出費を引き受けます。",
        },
        Move {
            when: "次の手番も残り、下位回避や逆転優勝に援助金が必要なとき。移動費を残せて、近道でしか先着を争えない場合です",
            goal: "援助金で下位を避け、首位との差を詰める",
            choose: "遠回りを見送り、赤マスに止まってでも近道を選びます。",
            benefit: "先着できれば、援助金で手元の現金を増やせます。",
            concession: "出費のうえ先着を逃すと、買い物に回す現金が減ったままです。",
            watch: "残金と3人の進路を見て、誰かが着いたときに自分だけが最遠になりそうか確かめます。",
            switch: "遠回りで間に合うか、近道でも先着できそうにないなら、出費を避けます。援助金が要らなくなったら、または移動費や次の手番が足りないなら、近道をやめます。",
        },
    ],
};

const fn guide(metric: Metric) -> &'static Guide {
    match metric {
        Metric::Revenue => &REVENUE,
        Metric::Destination => &DESTINATION,
        Metric::Minus => &MINUS,
        Metric::Shop => &SHOP,
    }
}

// Only offer decisions grounded in this request. No tactics on a hold.
// Deduplicate by metric: different conditions can support the same decision.
pub(super) fn project(
    rules: Rules,
    sources: &BTreeMap<String, Source>,
) -> Result<Value, PrepareError> {
    let Rules::Momotetsu2OneYear = rules;
    let topics = sources
        .values()
        .filter(|s| s.usage == EvidenceUse::Action)
        .map(|s| {
            s.metric
                .map(|m| (m.key(), guide(m).material()))
                .ok_or(PrepareError::Evidence)
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    if topics.is_empty() {
        return Ok(Value::Null);
    }
    Ok(json!({
        "edition":"2026-12-29.1",
        "table":"桃鉄2・いつもの桃鉄1年・東西共通。3月末の決算後に終了。準備は残り月数でなく自分が実際に動ける手番で判断。",
        "rules":"KONAMI・任天堂。総資産で勝敗が決まる。先着者は援助金を得て目的地が替わる。通常は最遠者に貧乏神。同距離や例外は未確定。",
        "topics":topics
    }))
}

// A valid reference is not enough if the worker was prepared under a
// different edition. Check the whole applicable book, including shared rules.
pub(super) fn selected(prepared: &Prepared, metric: Metric) -> Option<&'static Guide> {
    let material = prepared.request.input.get("knowledge")?;
    let current = project(Rules::Momotetsu2OneYear, &prepared.sources).ok()?;
    (prepared.request.version == VERSION
        && *material == current
        && current.get("topics")?.get(metric.key()).is_some())
    .then(|| guide(metric))
}
