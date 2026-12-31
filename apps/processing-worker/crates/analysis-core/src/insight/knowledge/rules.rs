//! Shared game facts and conditional checks for one-year games.
//! Sources and scope: docs/requirements/series-review-playbook.md.
//! Only the fact is sent. A check is advice, never a recorded event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Rule {
    pub(super) key: &'static str,
    pub(super) fact: &'static str,
    pub(super) check: &'static str,
}

pub(super) const INCOME: Rule = Rule {
    key: "income",
    fact: "通常の総資産は現金と物件評価額。3月末に保有物件の収益が入ります。",
    check: "購入額と評価額が同じなら、今期の追加収益を比べます。決算後に収益を足し直しません。",
};

pub(super) const OWN: Rule = Rule {
    key: "own",
    fact: "通常、黒字の物件だけの駅を独占すると、既に持つ分も収益が増えます。",
    check: "決算まで独占できるなら、駅全体で購入前後の収益を比べます。赤字や特殊効果があれば、倍率を決めつけずに表示額を確認します。",
};

pub(super) const SHOP: Rule = Rule {
    key: "shop",
    fact: "カード駅ではカードを受け取り、売り場では売買できます。",
    check: "買い足すなら品ぞろえと空き枠を確かめ、購入後に使える手番と必要な現金が残るかを見ます。",
};

pub(super) const LAND: Rule = Rule {
    key: "land",
    fact: "通常の移動で目的地に着くには、ぴったり止まる必要があります。",
    check: "残りの距離だけでなく、出目に合わせて回り込める道も確かめます。",
};

pub(super) const RACE: Rule = Rule {
    key: "race",
    fact: "先着者に援助金が入り、目的地が替わります。",
    check: "先着が決まれば旧目的地は追いません。自分の手番が残るときだけ、新しい目的地と全員の位置を見直します。",
};

pub(super) const RED: Rule = Rule {
    key: "red",
    fact: "通常の赤マスは止まると支出があり、夏より冬に出費が大きくなりがちです。",
    check: "出費を多めに見積もっても次の手に必要な現金が残るかを確かめます。",
};
