//! Additional (non-scoring) checks for stopping at a card shop. Reuse the
//! published, possibly merged layers. Never fit a new layer to the subset.
use super::{
    BAD, MatchContext, Metric, Player, Record, Result, Target,
    comparison::{agrees, signed},
    outcomes::Outcomes,
    rows,
};
use crate::{
    compute::examples::{Observation, closest_pair, sort_by_score},
    insight::evidence::Examples,
    numeric::count_as_f64,
    stats::average,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn stratum(game: &MatchContext, target: &Target, own: &Player) -> Result<(u64, u64)> {
    let mut revenue = 1_u64;
    for id in target.names.keys() {
        revenue += u64::from(game.player(id)?.revenue_man_yen > own.revenue_man_yen);
    }
    Ok((revenue, u64::from(own.destination_count.min(2))))
}

// Reconcile the published, merged denominators and rank averages with all
// four players' readings. Every observed pre-merge cell belongs to exactly
// one published layer. An empty publication is valid below the size limit.
fn reconcile_layers(layers: &[Value], all: &[Record<'_>], target: &Target) -> Result<()> {
    if all.len() < crate::expected_rank_gap::MINIMUM_MATCH_COUNT {
        return layers.is_empty().then_some(()).ok_or(BAD);
    }
    let mut cells = BTreeMap::<_, (u32, u32)>::new();
    for row in all {
        for id in target.names.keys() {
            let player = row.game.player(id)?;
            let key = stratum(row.game, target, player)?;
            let (count, sum) = cells.entry(key).or_default();
            *count += 1;
            *sum += u32::from(player.rank);
        }
    }
    for layer in layers {
        let revenue = layer
            .get("revenueRank")
            .and_then(Value::as_u64)
            .ok_or(BAD)?;
        let (mut count, mut sum) = (0_u32, 0_u32);
        for level in rows(layer, "destinationLevels")? {
            let cell = cells
                .remove(&(revenue, level.as_u64().ok_or(BAD)?))
                .ok_or(BAD)?;
            count += cell.0;
            sum += cell.1;
        }
        if count == 0
            || layer.get("count").and_then(Value::as_u64) != Some(u64::from(count))
            || !agrees(
                layer.get("expectedRank"),
                Some(f64::from(sum) / f64::from(count)),
            )
        {
            return Err(BAD);
        }
    }
    cells.is_empty().then_some(()).ok_or(BAD)
}

pub(in crate::insight) fn expected_gap(
    layers: &[Value],
    game: &MatchContext,
    target: &Target,
) -> Result<Option<f64>> {
    let own = game.player(&target.subject)?;
    let (revenue, arrivals) = stratum(game, target, own)?;
    for layer in layers {
        if layer.get("revenueRank").and_then(Value::as_u64) == Some(revenue)
            && rows(layer, "destinationLevels")?
                .iter()
                .any(|v| v.as_u64() == Some(arrivals))
        {
            let expected = layer
                .get("expectedRank")
                .and_then(Value::as_f64)
                .ok_or(BAD)?;
            return Ok(Some(expected - f64::from(own.rank)));
        }
    }
    // Evaluating the next event can encounter an absent training stratum.
    Ok(None)
}

// Rank and fitted expectations are bounded by four. Account only for
// rounding in one expected rank, subtraction, summation and division.
// Ordinary candidate contrasts keep their exact integer numerators.
fn mean_gap(values: &[f64]) -> Option<f64> {
    let mean = average(values.iter().copied())?;
    let operations = count_as_f64(values.len() + 3)?;
    Some(if mean.abs() <= 4.0 * operations * f64::EPSILON {
        0.0
    } else {
        mean
    })
}

fn cell(
    records: &[Record<'_>],
    layers: &[Value],
    target: &Target,
    title: &str,
) -> Result<(Value, String)> {
    let outcome = Outcomes::collect(records);
    let mut summary = outcome.describe(title);
    let gaps = records
        .iter()
        .map(|row| expected_gap(layers, row.game, target))
        .collect::<Result<Vec<_>>>()?;
    let gap = if layers.is_empty() || gaps.is_empty() {
        None
    } else {
        let values = gaps.into_iter().collect::<Option<Vec<_>>>().ok_or(BAD)?;
        Some(mean_gap(&values).ok_or(BAD)?)
    };
    let averages = [
        average(records.iter().map(|r| f64::from(r.own.card_station_count))),
        average(records.iter().map(|r| f64::from(r.own.plus_station_count))),
        average(records.iter().map(|r| f64::from(r.own.minus_station_count))),
        average(records.iter().map(|r| f64::from(r.own.ginji_count))),
    ];
    if let [Some(card), Some(plus), Some(minus), Some(ginji)] = averages {
        let diff = gap.map_or_else(|| "未計算".to_owned(), |v| format!("{}位", signed(v)));
        summary = format!(
            "{summary}見込み差{diff}、各平均{card:.2}・{plus:.2}・{minus:.2}・{ginji:.2}回。"
        );
    }
    Ok((json!([outcome.input(), gap, averages]), summary))
}

pub(super) fn checks(
    all: &[Record<'_>],
    target: &Target,
    aggregate: &Value,
) -> Result<(Value, String)> {
    let table = aggregate.get("expectedRankGap").ok_or(BAD)?;
    let layers = rows(table, "layers")?;
    reconcile_layers(layers, all, target)?;
    let mut groups = Vec::new();
    let mut text = vec![
        "以下は選択範囲全体の補足です。見込み差は見込み順位から記録順位を引いた平均です。併記するのはカード駅・プラス駅・マイナス駅・銀次被害の順です。".to_owned(),
    ];
    for (shop, arrival, title) in [
        (true, true, "売り場あり・到着あり"),
        (false, true, "売り場なし・到着あり"),
        (true, false, "売り場あり・到着なし"),
        (false, false, "売り場なし・到着なし"),
    ] {
        let records = all
            .iter()
            .copied()
            .filter(|r| {
                (r.own.card_shop_count > 0) == shop && (r.own.destination_count > 0) == arrival
            })
            .collect::<Vec<_>>();
        let (input, description) = cell(&records, layers, target, title)?;
        groups.push(input);
        text.push(description);
    }
    let with_shop = Outcomes::collect(all.iter().filter(|r| r.own.card_shop_count > 0));
    let without_shop = Outcomes::collect(all.iter().filter(|r| r.own.card_shop_count == 0));
    if with_shop.higher_win_and_bottom_rates(&without_shop) {
        text.push(
            "売り場に停車した試合は、しなかった試合より優勝率も下位率も高くなっています。".into(),
        );
    }
    let mut strata = Vec::new();
    let mut counts = Vec::new();
    for layer in layers {
        let revenue = layer
            .get("revenueRank")
            .and_then(Value::as_u64)
            .ok_or(BAD)?;
        let levels = rows(layer, "destinationLevels")?
            .iter()
            .map(|v| v.as_u64().ok_or(BAD))
            .collect::<Result<Vec<_>>>()?;
        let count = layer.get("count").and_then(Value::as_u64).ok_or(BAD)?;
        let expected = layer
            .get("expectedRank")
            .and_then(Value::as_f64)
            .ok_or(BAD)?;
        strata.push(json!([revenue, levels, count, expected]));
        let designation = levels
            .iter()
            .map(|&l| {
                if l == 2 {
                    "2+".to_owned()
                } else {
                    l.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("・");
        counts.push(format!(
            "{revenue}/{designation} {count}件・{expected:.2}位"
        ));
    }
    if !counts.is_empty() {
        text.push(format!(
            "見込みの層（収益順位／到着回数、併合後の4人分の件数と平均順位、収益同額は同順位）は{}です。",
            counts.join("、")
        ));
    }
    text.push("終局時の指標をそろえても、立ち寄った順番や効果は分かりません。".into());
    Ok((json!({"cells":groups,"layers":strata}), text.join("\n")))
}

type Point<'a> = Observation<Record<'a>>;

fn examples(a: Point<'_>, b: Point<'_>) -> Value {
    let example = |item: Point<'_>| {
        json!({
            "matchId":item.row.game.match_id(),"matchIndex":item.index,
            "playedAt":item.row.game.played_at(),"rank":item.row.own.rank,"value":item.score,
        })
    };
    json!({"positive":example(a),"negative":example(b)})
}

pub(super) fn citation(
    target: &Target,
    games: &[MatchContext],
    id: &str,
    label: &str,
    records: &[Record<'_>],
    contrast: Option<f64>,
) -> Result<Value> {
    let (mut upper, mut lower): (Vec<_>, Vec<_>) = records
        .iter()
        .map(|&row| Observation {
            index: row.game.match_index(),
            row,
            score: f64::from(row.own.card_shop_count),
            distance: 0.0,
        })
        .partition(|item| item.row.positive);
    let mut projection = Examples {
        target,
        matches: games,
        metric: Metric::Shop,
        opponent: None,
        condition: if id == "N-S" {
            super::Condition::NoDestination
        } else {
            super::Condition::All
        },
        local: Vec::new(),
    };
    let group = |name: &str, items: &[Point<'_>]| {
        json!({
            "label":name,"count":items.len(),"mean":average(items.iter().map(|item|item.score)),
        })
    };
    let groups = [group("入賞", &upper), group("下位", &lower)];
    if let Some(delta) = contrast.filter(|v| *v != 0.0) {
        sort_by_score(&mut upper).ok_or(BAD)?;
        sort_by_score(&mut lower).ok_or(BAD)?;
        let positive = closest_pair(&upper, &lower).map(|(a, b)| examples(a, b));
        let negative = closest_pair(&lower, &upper).map(|(b, a)| examples(a, b));
        let (pro, con) = if delta < 0.0 {
            (negative, positive)
        } else {
            (positive, negative)
        };
        projection.pair(pro.as_ref(), "support", delta < 0.0)?;
        projection.pair(con.as_ref(), "counter", delta < 0.0)?;
    }
    let reading = json!({
        "id":id,"label":label,"comparison":"入賞と下位の試合で、カード売り場の平均停車回数を比べます。",
        "groups":groups,"unit":"回","examples":projection.local,
    });
    Ok(reading)
}

#[cfg(test)]
#[test]
fn fitted_mean_ignores_arithmetic_residue_only() {
    assert_eq!(mean_gap(&[1.0, -1.0 + f64::EPSILON]), Some(0.0));
    assert_eq!(mean_gap(&[-1e-9, 0.0]), Some(-5e-10));
    assert_eq!(mean_gap(&[]), None);
}
