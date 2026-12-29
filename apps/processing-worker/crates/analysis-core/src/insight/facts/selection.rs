//! Explain the published choice *within* one condition. The later AI
//! selection is not a ranking of effect sizes across different populations.
use std::fmt::Write;

use super::{BAD, Candidate, Metric, Result, Value, rows};

pub(super) fn append(candidate: &Candidate<'_>, statement: &mut String) -> Result<()> {
    if candidate.opponent.is_some() {
        // Action requires strict dominance in absolute, unrounded units.
        statement.push_str("この指標に注目したのは、上位と下位で本人の平均が相手の平均より大きく変わったからです。");
    } else if let Some(row) = candidate.published {
        standard(
            rows(row, "metrics")?,
            candidate.metric.ok_or(BAD)?,
            statement,
        )?;
    } else {
        // Omission can leave a tie. Do not claim the difference persists.
        statement.push_str("売り場への停車に注目したのは、開催を一つずつ外しても、入賞と下位で平均停車回数の差が逆転しなかったからです。");
    }
    Ok(())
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
    use super::{BAD, Metric, Value, standard};
    use serde_json::json;

    fn row(id: &str, decision: &str) -> Value {
        json!({"metricId": id, "decision": decision})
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
