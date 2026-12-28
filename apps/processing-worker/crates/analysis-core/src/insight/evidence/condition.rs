//! Preserve the standard selector's priority, grouping and selected metric.
//! A tied or unavailable play order is not a condition with zero matches.
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{
    BAD, EvidenceUse, Examples, Metric, Result, Snapshot, Source, Target, add, count, name, number,
    rows,
};

fn condition(row: &Value) -> Result<(&'static str, &'static str)> {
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

fn measure(row: &Value) -> Result<Value> {
    Ok(json!({
        "metric":Metric::parse(row)?.key(),"decision":name(row,"decision")?,
        "mean":[number(row,"positiveMean")?,number(row,"negativeMean")?],
        "delta":number(row,"effectEstimate")?,"pairs":signs(row,"pairs")?,
        "within":signs(row,"withinEventPairs")?,"events":signs(row,"eventDirections")?,
    }))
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

// Context for choosing a topic, never a citation. Count only like-for-like
// comparisons. In particular, different weakest turn orders are different
// situations and a missing selection is not evidence of a different tendency.
fn peer_selections(
    players: &[Value],
    subject: &str,
    row: &Value,
    metric: Metric,
) -> Result<[usize; 2]> {
    let mut same = 0;
    let mut compared = 0;
    for player in players {
        if name(player.get("player").ok_or(BAD)?, "memberId")? == subject {
            continue;
        }
        let Some(peer) = rows(player, "comparisons")?.iter().find(|other| {
            ["category", "split", "playOrder"]
                .iter()
                .all(|key| other.get(key) == row.get(key))
        }) else {
            continue;
        };
        if let Some(choice) = selected(rows(peer, "metrics")?) {
            compared += 1;
            same += usize::from(Metric::parse(choice)? == metric);
        }
    }
    Ok([same, compared])
}

fn material(
    target: &Target,
    snapshot: Snapshot<'_>,
    row: &Value,
    sources: &mut BTreeMap<String, Source>,
) -> Result<Value> {
    let (id, label) = condition(row)?;
    let split = name(row, "split")?;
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
    let state = row
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("uncompared");
    let usage = match (metric, state) {
        (None, _) => EvidenceUse::Uncompared,
        (Some(_), "primary" | "secondary" | "common") => EvidenceUse::Action,
        (Some(_), _) => EvidenceUse::Context,
    };
    let peers = metric
        .filter(|_| usage == EvidenceUse::Action)
        .map(|m| {
            peer_selections(
                rows(snapshot.review, "playbookByPlayer")?,
                &target.subject,
                row,
                m,
            )
        })
        .transpose()?;
    let (support, counter, examples) = if let Some(m) = metric {
        let mut pairs = Examples {
            target,
            matches: snapshot.contexts,
            metric: m,
            opponent: None,
            local: Vec::new(),
        };
        let support = pairs.pair(row.pointer("/examples/supporting"), "support")?;
        let counter = pairs.pair(row.pointer("/examples/counter"), "counter")?;
        (support, counter, pairs.local)
    } else {
        (Value::Null, Value::Null, Vec::new())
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
    let order = row.get("playOrder").and_then(Value::as_u64);
    let with_order = |text: &str| {
        order.map_or_else(|| text.to_owned(), |order| format!("{text}（{order}番手）"))
    };
    // The model receives the condition, never the reader-facing caption.
    let caption = with_order(match id {
        "H3" => "総資産が本人の下位25%水準以下",
        "H4" => "平均順位が最も悪い番手",
        "H8" => "銀次の被害またはマイナス駅停車あり",
        _ => label,
    });
    let comparison = metric.map_or_else(
        || {
            if sizes.is_some() {
                "比べる指標がないため、該当する試合の数だけを表示します。".to_owned()
            } else {
                "該当する番手を特定できないため、試合を分けられません。".to_owned()
            }
        },
        |m| format!("この条件に該当する試合で、{}の平均を比べます。", m.label()),
    );
    let unit = metric.map_or("試合", Metric::unit);
    add(
        sources,
        id,
        Source {
            citation: json!({"id":id,"label":caption,"comparison":comparison,"groups":groups,"unit":unit,"examples":examples}),
            opponent: None,
            metric,
            usage,
        },
    )?;
    Ok(json!({
        "ref":id,"condition":with_order(label),"split":split,"n":sizes,"use":usage == EvidenceUse::Action,"state":state,
        "reason":row.get("reason").and_then(Value::as_str),"class":row.get("classification").and_then(Value::as_str),
        "peers":peers,"vsSelf":row.get("symptomDifference").and_then(Value::as_f64),
        "acrossEvents":row.get("eventSupport").and_then(Value::as_str),
        "events":row.get("eventCount").and_then(Value::as_u64),
        "metrics":metrics.iter().map(measure).collect::<Result<Vec<_>>>()?,
        "support":support,"counter":counter,
    }))
}

fn card(value: &Value) -> Result<Value> {
    let coverage = value.get("conditionCoverage").ok_or(BAD)?;
    Ok(json!({
        "ref":condition(value)?.0, "heading":name(value,"heading")?,
        "strength":name(value,"evidenceStrength")?,
        "distinct":count(coverage,"distinctMatchCount")?,"overlap":count(coverage,"overlappingMatchCount")?,
    }))
}

pub(super) fn build(
    target: &Target,
    snapshot: Snapshot<'_>,
    sources: &mut BTreeMap<String, Source>,
) -> Result<(Value, Option<String>)> {
    let player = rows(snapshot.review, "playbookByPlayer")?
        .iter()
        .find(|p| p.pointer("/player/memberId").and_then(Value::as_str) == Some(&target.subject))
        .ok_or(BAD)?;
    let conditions = rows(player, "comparisons")?
        .iter()
        .chain(rows(player, "uncompared")?)
        .map(|c| material(target, snapshot, c, sources))
        .collect::<Result<Vec<_>>>()?;
    if conditions.len() != 8 {
        return Err(BAD);
    }
    let first = player.get("primaryCard").filter(|v| !v.is_null());
    let primary = first
        .map(condition)
        .transpose()?
        .map(|(id, _)| id.to_owned());
    let cards = first
        .into_iter()
        .chain(rows(player, "secondaryCards")?)
        .map(card)
        .collect::<Result<Vec<_>>>()?;
    let mut topics = Vec::new();
    for topic in rows(snapshot.review, "commonPlaybookTopics")? {
        let players = rows(topic, "playerIds")?;
        if players.iter().any(|p| p.as_str() == Some(&target.subject)) {
            topics.push(json!({"ref":condition(topic)?.0,"heading":name(topic,"heading")?,"people":players.len()}));
        }
    }
    Ok((
        json!({
            "read":"限定条件。winは優勝と非優勝、podiumは入賞と下位の順でnが戦数、meanが指標平均。deltaはよい向きにそろえたCliffのδ。pairsは比較組、withinは同一開催内の組、metrics.eventsは開催の[よい,同じ,逆]の件数。acrossEventsは開催を順に除く検査。選んだ指標はselectedのみ。条件は重複します。選定の補助に限り、vsSelfは本人の全試合に対するこの条件での優勝率差（win）または平均順位の改善幅（podium）、正なら好成績。peersは同条件の他者の[同じ指標の採用人数,何かの指標を採用できた人数]。",
            "primary":primary,"cards":cards,"common":topics,"conditions":conditions
        }),
        primary,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_context_matches_the_condition_and_keeps_missing_selections_out() {
        let condition = |order, metric: &str| {
            json!({
                "category":"playOrder", "split":"podium", "playOrder":order,
                "metrics":[{"decision":"selected","metricId":metric}]
            })
        };
        let own = condition(1, "revenueRank");
        let player = |id, row: Value| json!({"player":{"memberId":id},"comparisons":[row]});
        let players = [
            player("self", own.clone()),
            player("peer-a", condition(1, "revenueRank")),
            player("peer-b", condition(1, "cardShop")),
            player("peer-c", condition(2, "revenueRank")),
        ];
        assert_eq!(
            peer_selections(&players, "self", &own, Metric::Revenue),
            Ok([1, 2])
        );
        let missing = json!({
            "category":"playOrder", "split":"podium", "playOrder":1,
            "metrics":[{"decision":"weak_symptom","metricId":"revenueRank"}]
        });
        assert_eq!(
            peer_selections(&[player("peer-a", missing)], "self", &own, Metric::Revenue),
            Ok([0, 0])
        );
    }
}
