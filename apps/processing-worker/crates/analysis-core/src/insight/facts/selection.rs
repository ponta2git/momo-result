//! Explain the published choice *within* one condition. The later AI
//! selection is not a ranking of effect sizes across different populations.
use std::fmt::Write;

use serde::Deserialize;
use serde_json::json;

use super::{BAD, Candidate, Metric, Record, Result, Value, rows};
use crate::{compute::conditional_quality_status, stats::PairCounts};

pub(super) fn append(
    candidate: &Candidate<'_>,
    statement: &mut String,
    records: &[Record<'_>],
    counts: [u32; 2],
) -> Result<Option<Value>> {
    if candidate.opponent.is_some() {
        // Action requires strict dominance in absolute, unrounded units.
        statement.push_str("この指標に注目したのは、上位と下位で本人の平均が相手の平均より大きく変わったからです。");
    } else if let Some(row) = candidate.published {
        let metrics = rows(row, "metrics")?;
        let selected = candidate.metric.ok_or(BAD)?;
        standard(metrics, selected, statement)?;
        // Decision::Action already requires MIN_GROUP on each side.
        if conditional_quality_status(records.len()) == "ok" {
            let [positive, negative] = counts;
            let pairs = u64::from(positive) * u64::from(negative);
            let comparisons = metrics
                .iter()
                .map(|m| comparison(m, pairs))
                .collect::<Result<Vec<_>>>()?;
            let ranks = if selected == Metric::Revenue {
                revenue_ranks(records)?
            } else {
                Vec::new()
            };
            return Ok(Some(json!({"metrics": comparisons, "revenueRanks": ranks})));
        }
    } else {
        // Omission can leave a tie. Do not claim the difference persists.
        statement.push_str("売り場への停車に注目したのは、開催を一つずつ外しても、入賞と下位で平均停車回数の差が逆転しなかったからです。");
    }
    Ok(None)
}

// Only the metrics and decisions checked by standard() are eligible.
// Use the published pair counts, never a second cross-product of games.
fn comparison(row: &Value, expected: u64) -> Result<Value> {
    let pairs = PairCounts::deserialize(row.get("pairs").ok_or(BAD)?).map_err(|_err| BAD)?;
    let total = pairs
        .favorable
        .checked_add(pairs.tied)
        .and_then(|n| n.checked_add(pairs.unfavorable));
    if pairs.total != expected || total != Some(expected) {
        return Err(BAD);
    }
    Ok(json!({
        "metric": Metric::parse(row)?.key(),
        "decision": row.get("decision").and_then(Value::as_str).ok_or(BAD)?,
        "favorable": pairs.favorable,
        "tied": pairs.tied,
        "unfavorable": pairs.unfavorable,
    }))
}

// Use the same filtered games as the claim. Retain half-ranks for tied
// revenues so these rows also reproduce the means shown in the citation.
fn revenue_ranks(records: &[Record<'_>]) -> Result<Vec<Value>> {
    const RANKS: [f64; 7] = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0];
    let mut table = [[0_u32; 4]; RANKS.len()];
    for record in records {
        let row = RANKS
            .iter()
            .position(|r| r.total_cmp(&record.own.revenue_rank).is_eq())
            .ok_or(BAD)?;
        let column = usize::from(record.own.rank.checked_sub(1).ok_or(BAD)?);
        *table
            .get_mut(row)
            .and_then(|counts| counts.get_mut(column))
            .ok_or(BAD)? += 1;
    }
    Ok(RANKS
        .into_iter()
        .zip(table)
        .filter(|(_, counts)| *counts != [0; 4])
        .map(|(rank, counts)| json!({"rank": rank, "counts": counts}))
        .collect())
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Alternative {
    Mean,
    Overlap,
    Tied,
    Weaker,
}

fn standard(metrics: &[Value], selected: Metric, statement: &mut String) -> Result<()> {
    // The publication validator checks the complete set for this category.
    // Compare only within it, without re-scoring rounded effect estimates.
    if !matches!(metrics.len(), 2 | 3) {
        return Err(BAD);
    }
    let mut alternatives = Vec::with_capacity(metrics.len() - 1);
    let mut found = false;

    for row in metrics {
        let metric = Metric::parse(row)?;
        let decision = row.get("decision").and_then(Value::as_str);
        if metric == selected {
            if found || decision != Some("selected") {
                return Err(BAD);
            }
            found = true;
            continue;
        }
        if alternatives.iter().any(|(other, _)| *other == metric) {
            return Err(BAD);
        }
        let reason = match decision {
            Some("non_positive") => Alternative::Mean,
            Some("below_threshold") => Alternative::Overlap,
            Some("tie_break") => Alternative::Tied,
            Some("weaker") => Alternative::Weaker,
            _ => return Err(BAD),
        };
        alternatives.push((metric, reason));
    }
    if !found {
        return Err(BAD);
    }
    let name = selected.label();
    let has = |reason| alternatives.iter().any(|(_, r)| *r == reason);
    if has(Alternative::Tied) {
        write!(statement, "この条件で基準を満たした指標のうち、試合の組み合わせで見た差が最大のものが並びました。そこで、あらかじめ決めた順で{name}を選びました。").map_err(|_err| BAD)?;
    } else if has(Alternative::Weaker) {
        write!(statement, "{name}に注目したのは、この条件で基準を満たした指標の中で、両群から試合を組み合わせたときに、有利な組の割合が逆の組の割合を最も大きく上回ったからです。").map_err(|_err| BAD)?;
    } else {
        statement.push_str("同じ条件で比べると、");
        for (reason, explanation) in [
            (Alternative::Mean, "には平均で有利な差がありませんでした。"),
            (
                Alternative::Overlap,
                "は平均では有利でも、試合ごとの比較で基準に届きませんでした。",
            ),
        ] {
            let mut names = alternatives
                .iter()
                .filter(|(_, r)| *r == reason)
                .map(|(m, _)| m.label());
            if let Some(first) = names.next() {
                statement.push_str(first);
                for other in names {
                    statement.push('や');
                    statement.push_str(other);
                }
                statement.push_str(explanation);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{BAD, Metric, Value, comparison, standard};
    use serde_json::json;

    fn row(id: &str, decision: &str) -> Value {
        json!({"metricId": id, "decision": decision})
    }

    #[test]
    fn figure_requires_the_complete_cross_group_product() {
        let published = |total, tied| {
            json!({
                "metricId": "destination", "decision": "tie_break",
                "pairs": {"total": total, "favorable": 10, "tied": tied, "unfavorable": 2}
            })
        };
        assert_eq!(
            comparison(&published(15, 3), 15),
            Ok(json!({
                "metric": "D", "decision": "tie_break", "favorable": 10, "tied": 3, "unfavorable": 2
            }))
        );
        for invalid in [published(14, 2), published(15, 2), published(15, u64::MAX)] {
            assert_eq!(comparison(&invalid, 15), Err(BAD));
        }
    }

    #[test]
    fn only_compare_metrics_passing_the_same_conditions_screen() {
        let chosen = row("destination", "selected");
        let weaker = row("minusStation", "weaker");
        let tied = row("cardShop", "tie_break");
        let why = |rows: &[Value]| {
            let mut statement = String::new();
            standard(rows, Metric::Destination, &mut statement).map(|()| statement)
        };
        assert_eq!(why(std::slice::from_ref(&chosen)), Err(BAD));
        assert!(
            why(&[
                chosen.clone(),
                row("cardShop", "non_positive"),
                row("minusStation", "below_threshold")
            ])
            .is_ok_and(|s| s
                .contains("カード売り場停車回数には平均で有利な差がありません")
                && s.contains("マイナス駅停車回数は平均では有利でも"))
        );
        assert!(why(&[chosen.clone(), row("minusStation", "non_positive"), row("cardShop", "non_positive")])
            .is_ok_and(|s| s.contains("マイナス駅停車回数やカード売り場停車回数には平均で有利な差がありません")));
        assert!(why(&[weaker.clone(), chosen.clone()]).is_ok_and(|s| s.contains("最も大きく")));
        for rows in [
            vec![tied.clone(), chosen.clone(), weaker.clone()],
            vec![chosen, weaker, tied],
        ] {
            assert!(why(&rows).is_ok_and(|s| s.contains("あらかじめ")));
        }
    }

    #[test]
    fn reject_ambiguous_or_conflicting_published_choices() {
        let selected = row("destination", "selected");
        for rows in [
            vec![],
            vec![row("cardShop", "selected")],
            vec![selected.clone(), row("cardShop", "selected")],
            vec![selected.clone(), row("destination", "weaker")],
            vec![selected.clone(), row("cardShop", "weak_symptom")],
            vec![selected.clone(), row("cardShop", "unknown")],
            vec![selected, row("unknown", "weaker")],
        ] {
            assert_eq!(
                standard(&rows, Metric::Destination, &mut String::new()),
                Err(BAD)
            );
        }
    }
}
