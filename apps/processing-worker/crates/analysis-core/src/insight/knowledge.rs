//! The single supported ruleset. Every entry is common to both maps. A
//! combined scope does not license a route, price or item on either map.
//! See series-review-playbook.md for the sources keyed by publisher.
//! Tactical hypotheses live in answer/decision. Example boards are tests only.
use super::{EvidenceUse, Metric, PrepareError, Prepared, Rules, Source, VERSION};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Serialize)]
pub(super) struct Guide {
    source: &'static str,
    fact: &'static str,
    limit: &'static str,
    pub(super) question: &'static str,
    pub(super) branches: [&'static str; 2],
    pub(super) tradeoff: &'static str,
}

const SHOP: Guide = Guide {
    source: "GameWith 駅一覧・KONAMI",
    fact: "売り場で売買できる。カード駅での入手とは別。",
    limit: "停車は購入の証拠にならない。経路・品ぞろえ・資金・所持枠は盤面で確認。",
    question: "今の先着を一度譲っても、補充したカードで新たに届く駅がありますか？",
    branches: [
        "次の手番も残り、3人ともまだ遠く、寄っても先着を争えそうなとき",
        "今の手札で届きそうで、待つと誰かに先を越されそうなとき、または自分の最終手番",
    ],
    tradeoff: "次の手番も残り、3人とも遠く、今の手札を使い切って先着を狙うか、売り場を経由しても競えるとき",
};

const DESTINATION: Guide = Guide {
    source: "KONAMI",
    fact: "進行系カードで移動できる。",
    limit: "手札や効果、到着の可否を戦績で補わない。",
    question: "普通のサイコロで待てる距離ですか、それとも今だけの先着機会ですか？",
    branches: [
        "通常の移動では厳しく、今カードを使えば相手より先に届きそうなとき",
        "通常の移動でも先着を争え、残すカードを後で使えるとき",
    ],
    tradeoff: "次の手番も残り、普通のサイコロでも届く見込みがあり、カードでさらに先着を狙いやすいとき",
};

const REVENUE: Guide = Guide {
    source: "KONAMI・攻略大百科・GameWith 総資産",
    fact: "通常は現金と物件評価額が総資産。3月末に物件収益を受け取り、独占で収益が変わる。",
    limit: "収益順位と総資産順位は別。同額の交換か、今期の収益、独占・例外を確認。決算後は再加算しない。",
    question: "今期の収益を取りに行くと、次の移動に必要な現金まで使いますか？",
    branches: [
        "今期の収益が増え、買った後も必要な移動費が残るか、もう移動の機会がないとき",
        "買うと、次の移動に必要なカードを買えなくなるとき",
    ],
    tradeoff: "次の手番も残り、今期の収益は増えますが、買うと移動カードの予算がぎりぎりになるとき",
};

const MINUS: Guide = Guide {
    source: "KONAMI",
    fact: "通常、青マスは収入、赤マスは支出。",
    limit: "停車回数から金額や他の経路は分からない。",
    question: "近道で赤マスに止まると、次の買い物を諦めることになりますか？",
    branches: [
        "次の手番も残り、近道での出費が次の買い物に響き、赤マスを避ける道があるとき",
        "出費に耐えられ、近道なら先着を争えるうちに動けるとき",
    ],
    tradeoff: "次の手番も残り、赤マスの出費に耐えられますが、迂回すると先着を争う余裕が減るとき",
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
                .map(|m| (m.key(), guide(m)))
                .ok_or(PrepareError::Evidence)
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    if topics.is_empty() {
        return Ok(Value::Null);
    }
    Ok(json!({
        "edition":"2026-12-28.1",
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
