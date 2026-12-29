//! Preserve the standard selector's priority, grouping and selected metric.
//! A tied or unavailable play order is not a condition with zero matches.
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{
    BAD, Base, Condition, Examples, Metric, Result, Snapshot, Target, add, count, name, number,
    rows,
};

pub(in crate::insight) fn condition(row: &Value) -> Result<(&'static str, &'static str)> {
    Ok(match name(row, "category")? {
        "revenue" => ("H1", "物件収益順位が1.5位以内"),
        "destination" => ("H2", "目的地への到着なし"),
        "assets" => ("H3", "総資産が本人の下位四分位以下"),
        "playOrder" => ("H4", "平均順位が最も低い番手"),
        "ginji" => ("H5", "銀次の被害あり"),
        "recovery" => ("H6", "前戦が下位"),
        "destinationPositive" => ("H7", "目的地への到着あり"),
        "accident" => ("H8", "銀次被害またはマイナス駅あり"),
        _ => return Err(BAD),
    })
}

fn signs(metric: &Value, key: &str) -> Result<[u64; 3]> {
    let tally = metric.get(key).ok_or(BAD)?;
    Ok([
        count(tally, "favorable")?,
        count(tally, "tied")?,
        count(tally, "unfavorable")?,
    ])
}

fn event_summary(row: &Value, selected: &Value, group: &str) -> Result<String> {
    // One vote per comparable event, not one vote per pair. A tied vote
    // need not mean that the averages of the two groups were equal.
    let [better, tied, worse] = signs(selected, "eventDirections")?;
    let compared = better
        .checked_add(tied)
        .and_then(|n| n.checked_add(worse))
        .ok_or(BAD)?;
    let missing = count(row, "eventCount")?.checked_sub(compared).ok_or(BAD)?;
    let within = if compared == 0 {
        "同じ開催内に両群がそろわず、比較できませんでした。".to_owned()
    } else {
        let unavailable = if missing == 0 {
            String::new()
        } else {
            format!("ほかの{missing}開催は片方の群だけでした。")
        };
        format!(
            "同じ開催内で両群の試合を組み合わせました。{group}側が優位な組が多いのは{better}開催、逆は{worse}開催、同数は{tied}開催でした。{unavailable}"
        )
    };
    // This joint verdict cannot tell us which comparison changed or
    // whether a change was a tie, a reversal or a missing group.
    let across = match name(row, "eventSupport")? {
        "consistent" => {
            "開催を一つずつ外しても、全試合と比べた成績の良し悪しも、どちらの群で指標の平均が高いかも変わりませんでした。"
        }
        "event_dependent" => {
            "開催を一つずつ外すと、成績と指標の両方で同じ結果になるとは確認できませんでした。"
        }
        "small_group" => "少ない側が1戦だけのため、参考値です。",
        _ => return Err(BAD),
    };
    Ok(format!("{within}\n{across}"))
}

fn group_sizes(row: &Value) -> Result<Option<[u64; 2]>> {
    if row.get("reason").is_some() {
        if row.get("positiveCount") == Some(&Value::Null)
            && row.get("negativeCount") == Some(&Value::Null)
        {
            return Ok(None);
        }
        return Ok(Some([
            count(row, "positiveCount")?,
            count(row, "negativeCount")?,
        ]));
    }
    Ok(Some([
        count(row.get("positive").ok_or(BAD)?, "count")?,
        count(row.get("negative").ok_or(BAD)?, "count")?,
    ]))
}

fn selected(metrics: &[Value]) -> Option<&Value> {
    metrics
        .iter()
        .find(|m| m.get("decision").and_then(Value::as_str) == Some("selected"))
}

fn describe(
    row: &Value,
    metric: Option<Metric>,
    selected: Option<&Value>,
    group: &str,
    has_groups: bool,
) -> Result<String> {
    Ok(if let (Some(m), Some(choice)) = (metric, selected) {
        let events = event_summary(row, choice, group)?;
        format!(
            "この条件に該当する試合で、{}の平均を比べます。\n\n{events}",
            m.label()
        )
    } else if has_groups {
        "提案に使える指標が残らなかったため、条件別の成績を参考にします。".to_owned()
    } else {
        "該当する番手を特定できないため、試合を分けられません。".to_owned()
    })
}

fn material(
    target: &Target,
    snapshot: Snapshot<'_>,
    row: &Value,
    sources: &mut BTreeMap<String, Base>,
) -> Result<()> {
    let (id, label) = condition(row)?;
    let split = name(row, "split")?;
    if (split == "win") != (id == "H1") {
        return Err(BAD);
    }
    let labels = match split {
        "win" => ["優勝", "優勝以外"],
        "podium" => ["入賞", "下位"],
        _ => return Err(BAD),
    };
    let sizes = group_sizes(row)?;
    let metrics = if row.get("reason").is_some() {
        &[][..]
    } else {
        rows(row, "metrics")?
    };
    let selected = selected(metrics);
    let metric = selected.map(Metric::parse).transpose()?;
    let order = row.get("playOrder").and_then(Value::as_u64);
    let examples = if let Some(m) = metric {
        let mut pairs = Examples {
            target,
            matches: snapshot.contexts,
            metric: m,
            opponent: None,
            condition: Condition::freeze(
                id,
                snapshot.contexts,
                &target.subject,
                order.map(u8::try_from).transpose().map_err(|_err| BAD)?,
            )?,
            local: Vec::new(),
        };
        pairs.pair(row.pointer("/examples/supporting"), "support", false)?;
        pairs.pair(row.pointer("/examples/counter"), "counter", false)?;
        pairs.local
    } else {
        Vec::new()
    };
    let means = selected
        .map(|m| Ok([number(m, "positiveMean")?, number(m, "negativeMean")?]))
        .transpose()?
        .unwrap_or_default();
    let groups = sizes
        .into_iter()
        .flatten()
        .zip(labels)
        .zip(means)
        .map(|((count, group), mean)| json!({"label":group,"count":count,"mean":mean}))
        .collect::<Vec<_>>();

    let with_order = |text: &str| {
        order.map_or_else(|| text.to_owned(), |order| format!("{text}（{order}番手）"))
    };
    let caption = with_order(match id {
        "H3" => "総資産が本人の下位25%水準以下",
        "H4" => "平均順位が最も悪い番手",
        "H8" => "銀次の被害またはマイナス駅停車あり",
        _ => label,
    });
    let [group, _] = labels;
    let comparison = describe(row, metric, selected, group, sizes.is_some())?;
    let unit = metric.map_or("試合", Metric::unit);
    add(
        sources,
        id,
        Base {
            citation: json!({"id":id,"label":caption,"comparison":comparison,"groups":groups,"unit":unit,"examples":examples}),
            metric,
        },
    )?;
    Ok(())
}

pub(super) fn build(
    target: &Target,
    snapshot: Snapshot<'_>,
    sources: &mut BTreeMap<String, Base>,
) -> Result<Vec<&'static str>> {
    let player = rows(snapshot.review, "playbookByPlayer")?
        .iter()
        .find(|p| p.pointer("/player/memberId").and_then(Value::as_str) == Some(&target.subject))
        .ok_or(BAD)?;
    for row in rows(player, "comparisons")?
        .iter()
        .chain(rows(player, "uncompared")?)
    {
        material(target, snapshot, row, sources)?;
    }
    if sources.len() != 8 {
        return Err(BAD);
    }
    // Preserve the publication's order without copying the whole review or
    // the headings of rejected candidates into a generation request.
    let mut preferred = Vec::new();
    for card in player
        .get("primaryCard")
        .filter(|v| !v.is_null())
        .into_iter()
        .chain(rows(player, "secondaryCards")?)
    {
        preferred.push(condition(card)?.0);
    }
    for topic in rows(snapshot.review, "commonPlaybookTopics")? {
        if rows(topic, "playerIds")?
            .iter()
            .any(|p| p.as_str() == Some(&target.subject))
        {
            preferred.push(condition(topic)?.0);
        }
    }
    Ok(preferred)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tied_event_votes_do_not_describe_the_result_of_omitting_events() {
        let metric = json!({"eventDirections":{"favorable":2,"tied":1,"unfavorable":0}});
        let summary = |n, support| {
            event_summary(
                &json!({"eventCount":n,"eventSupport":support}),
                &metric,
                "入賞",
            )
        };
        assert!(summary(5, "consistent").is_ok_and(|s| {
            s.contains("入賞側が優位な組が多いのは2開催、逆は0開催、同数は1開催")
                && s.contains("ほかの2開催は片方の群だけ")
                && s.contains("開催を一つずつ外しても")
                && s.contains("どちらの群で指標の平均が高いかも変わりません")
        }));
        assert!(summary(3, "event_dependent").is_ok_and(|s| {
            s.contains("確認できませんでした") && !s.contains("差がなくな") && !s.contains("ほかの")
        }));
        assert_eq!(summary(2, "consistent"), Err(BAD));
    }

    #[test]
    fn no_shared_event_or_small_group_is_not_a_tie() {
        let metric = json!({"eventDirections":{"favorable":0,"tied":0,"unfavorable":0}});
        let row = json!({"eventCount":2,"eventSupport":"small_group"});
        assert!(
            event_summary(&row, &metric, "優勝").is_ok_and(|s| s.contains("比較できません")
                && s.contains("1戦だけ")
                && !s.contains("同数"))
        );
    }
}
