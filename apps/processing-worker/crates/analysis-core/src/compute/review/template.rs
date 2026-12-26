use super::{Category, Driver};

pub(super) struct Template {
    pub(super) heading: String,
    pub(super) trigger: String,
    pub(super) recommended: &'static str,
    pub(super) avoid: &'static str,
    pub(super) post_match: String,
}

/// The category supplies the observed situation. Keep all actionable copy with
/// the driver that actually distinguished the two result groups.
pub(super) fn template(category: Category, driver: Driver, play_order: Option<i32>) -> Template {
    let order_text;
    let situation = match category {
        Category::Revenue => "物件収益で先行したら",
        Category::Destination => "目的地にまだ着けていないときは",
        Category::Assets => "総資産が伸び悩んだら",
        Category::PlayOrder => {
            order_text = play_order.map_or_else(
                || "平均順位が低い番手では".to_owned(),
                |order| format!("{order}番手では"),
            );
            &order_text
        }
        Category::Ginji => "銀次の被害に遭ったら",
        Category::Recovery => "前戦が下位なら",
        Category::DestinationPositive => "目的地に着いたら",
        Category::Accident => "銀次やマイナス駅で損失が出たら",
    };
    let (action, trigger, recommended, avoid, metric) = match driver {
        Driver::RevenueRank => (
            "物件購入で収益順位を守る",
            "物件を買える駅に止まったとき",
            "手持ちの範囲で、収益の増加が大きい物件を優先して買う。",
            "先を急いで、収益を伸ばせる物件を毎回見送ること。",
            "物件収益順位",
        ),
        Driver::Destination => (
            "目的地への到着を優先する",
            "目的地へ近づける経路を選べるとき",
            "寄り道を減らし、目的地に近づける経路を選ぶ。",
            "到着を狙える場面で、遠回りを重ねること。",
            "目的地到着回数",
        ),
        Driver::MinusStationAvoidance => (
            "マイナス駅を避ける経路を選ぶ",
            "マイナス駅を避ける経路も選べるとき",
            "マイナス駅を避けて手持ちを残す経路を試す。",
            "移動距離だけを優先してマイナス駅に止まること。",
            "マイナス駅に止まった回数",
        ),
        Driver::CardShop => (
            "カード売り場を経由する",
            "近くのカード売り場に寄れるとき",
            "カード売り場に立ち寄り、次の移動に備える。",
            "目先の移動距離だけで売り場を通り過ぎること。",
            "カード売り場の利用回数",
        ),
    };
    let outcome = if category == Category::Revenue {
        "勝てたか"
    } else {
        "入賞できたか"
    };
    Template {
        heading: format!("{situation}、{action}"),
        trigger: format!("{situation}、{trigger}に試す。"),
        recommended,
        avoid,
        post_match: format!("該当した試合の{metric}と、{outcome}を振り返る。"),
    }
}

pub(super) const fn symptom_metric(category: Category) -> &'static str {
    match category {
        Category::Revenue => "playbook.revenue.winRateDifference",
        Category::Destination => "playbook.destination.rankScoreDifference",
        Category::Assets => "playbook.assets.rankScoreDifference",
        Category::PlayOrder => "playbook.playOrder.rankScoreDifference",
        Category::Ginji => "playbook.ginji.rankScoreDifference",
        Category::Recovery => "playbook.recovery.rankScoreDifference",
        Category::DestinationPositive => "playbook.destinationPositive.rankScoreDifference",
        Category::Accident => "playbook.accident.rankScoreDifference",
    }
}

impl Category {
    pub(super) const fn code(self) -> &'static str {
        match self {
            Self::Revenue => "revenue",
            Self::Destination => "destination",
            Self::Assets => "assets",
            Self::PlayOrder => "playOrder",
            Self::Ginji => "ginji",
            Self::Recovery => "recovery",
            Self::DestinationPositive => "destinationPositive",
            Self::Accident => "accident",
        }
    }

    pub(super) const fn common_heading(self) -> &'static str {
        match self {
            Self::Revenue => "収益先行時の勝ち切り方",
            Self::Destination => "目的地に着けないときの立ち回り",
            Self::Assets => "総資産が伸び悩むときの立て直し",
            Self::PlayOrder => "平均順位が低い番手での立ち回り",
            Self::Ginji => "銀次被害後の入賞圏維持",
            Self::Recovery => "前戦下位からの戻し方",
            Self::DestinationPositive => "目的地到着後の入賞圏維持",
            Self::Accident => "事故後の入賞圏維持",
        }
    }
}

impl Driver {
    pub(super) const fn metric_id(self) -> &'static str {
        match self {
            Self::RevenueRank => "playbook.driver.revenueRankScore",
            Self::Destination => "playbook.driver.destinationCount",
            Self::MinusStationAvoidance => "playbook.driver.minusStationAvoidance",
            Self::CardShop => "playbook.driver.cardShopCount",
        }
    }

    pub(super) const fn label(self, category: Category) -> &'static str {
        match self {
            Self::RevenueRank => "物件収益順位スコア差",
            Self::Destination => "目的地回数差",
            Self::MinusStationAvoidance if matches!(category, Category::Revenue) => {
                "マイナス駅の平均回数差（非勝利 − 勝利）"
            }
            Self::MinusStationAvoidance => "マイナス駅の平均回数差（下位 − 入賞）",
            Self::CardShop => "カード売り場回数差",
        }
    }

    pub(super) const fn unit(self) -> &'static str {
        match self {
            Self::RevenueRank => "score",
            Self::Destination | Self::CardShop | Self::MinusStationAvoidance => "count",
        }
    }
}

pub(super) const fn action_connection(category: Category) -> f64 {
    match category {
        Category::PlayOrder | Category::Ginji => 0.75,
        Category::Revenue
        | Category::Destination
        | Category::Assets
        | Category::Recovery
        | Category::DestinationPositive
        | Category::Accident => 1.0,
    }
}
