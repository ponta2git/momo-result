//! Each opponent and metric has its own citeable reference. The portable examples
//! are labeled by direction of the observed contrast, never by action quality.
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::{
    BAD, Base, Condition, Examples, Metric, Result, Snapshot, Target, add, count, number, rows,
};

fn signs(value: &Value) -> Result<[u64; 4]> {
    Ok([
        count(value, "positive")?,
        count(value, "zero")?,
        count(value, "negative")?,
        count(value, "unavailable")?,
    ])
}

// Both distributions describe the sign of the difference of the two
// mean gaps. Only non-missing observations belong in a denominator.
fn directions([positive, tied, negative, missing]: [u64; 4]) -> Result<String> {
    let compared = positive
        .checked_add(tied)
        .and_then(|n| n.checked_add(negative))
        .ok_or(BAD)?;
    Ok(if compared == 0 {
        format!("全{missing}件で比較できませんでした。")
    } else if missing == 0 && (positive == compared || negative == compared) {
        let group = if positive == compared {
            "上位"
        } else {
            "下位"
        };
        format!("全{compared}件で{group}の試合のほうが平均差は大きくなりました。")
    } else {
        let unavailable = if missing == 0 {
            String::new()
        } else {
            format!("ほか{missing}件は比較できませんでした。")
        };
        format!(
            "比較できた{compared}件のうち、平均差が上位の試合で大きいのが{positive}件、同じが{tied}件、下位の試合で大きいのが{negative}件でした。{unavailable}"
        )
    })
}

fn event_summary(contrast: Option<f64>, within: [u64; 4], omit: [u64; 4]) -> Result<String> {
    let Some(delta) = contrast else {
        return Ok("上位と下位の試合がそろわず、平均差を比較できません。".into());
    };
    if delta == 0.0 {
        return Ok("上位と下位の試合で、平均差は同じでした。".into());
    }
    let local = directions(within)?;
    let removed = directions(omit)?;
    Ok(format!(
        "同じ開催内で比べると、{local}\n開催を一つずつ除いて残りの試合で比べると、{removed}"
    ))
}

// The same pair of gaps can reflect a change in either player's mean.
// These four means are checked against the records by Group::agrees_with.
fn averages(group: &Value) -> Result<Option<[f64; 2]>> {
    match (
        number(group, "subjectMean")?,
        number(group, "opponentMean")?,
    ) {
        (Some(own), Some(other)) => Ok(Some([own, other])),
        (None, None) => Ok(None),
        _ => Err(BAD),
    }
}

// Use extra precision only if rounding could hide the difference between
// players, between groups or between the sizes of their changes. This
// affects presentation only; the decisions use the exact integer sums.
fn precision([own, other]: [f64; 2], [own_below, other_below]: [f64; 2]) -> usize {
    // Equal changes can differ by a few ulps after subtracting four
    // rounded means (e.g. 4/3 and 10/3 against 7/3). Bound cancellation
    // by the input magnitudes, never by a minimum size of a real trend.
    let change_gap = (own - own_below).abs() - (other - other_below).abs();
    let roundoff = 2.0 * f64::EPSILON * (own + other + own_below + other_below);
    let margins = [
        own,
        other,
        own_below,
        other_below,
        own - other,
        own_below - other_below,
        own - own_below,
        other - other_below,
        if change_gap.abs() <= roundoff {
            0.0
        } else {
            change_gap
        },
    ];
    let mut step = 0.01;
    for digits in 2..9 {
        if margins.iter().all(|n| *n == 0.0 || n.abs() >= 2.0 * step) {
            return digits;
        }
        step *= 0.1;
    }
    9
}

fn comparison(
    metric: Metric,
    ahead: &Value,
    behind: &Value,
    row: &Value,
    contrast: Option<f64>,
) -> Result<String> {
    let meaning = match metric {
        Metric::Revenue => "本人の物件収益順位が相手より上なら＋、下なら−です。",
        Metric::Minus => "本人のマイナス駅への停車が相手より少なければ＋、多ければ−です。",
        Metric::Destination => "本人の目的地への到着が相手より多ければ＋、少なければ−です。",
        Metric::Shop => "本人のカード売り場への停車が相手より多ければ＋、少なければ−です。",
    };
    let mut lines = vec![format!(
        "上位・下位は、相手と比べた本人の最終順位です。{meaning}"
    )];
    let upper = averages(ahead)?;
    let lower = averages(behind)?;
    let digits = match (upper, lower) {
        (Some(a), Some(b)) => precision(a, b),
        (Some(a), None) | (None, Some(a)) => precision(a, a),
        (None, None) => 2,
    };
    let unit = metric.unit();
    for (label, values) in [("上位", upper), ("下位", lower)] {
        if let Some([own, other]) = values {
            lines.push(format!(
                "{label}の平均は本人が{own:.digits$}{unit}、相手が{other:.digits$}{unit}です。"
            ));
        }
    }
    if number(ahead, "gapMean")?.is_some_and(|n| n < 0.0)
        && number(behind, "gapMean")?.is_some_and(|n| n < 0.0)
    {
        lines.push("平均差がともにマイナスのときは、ゼロに近いほうが大きい値です。".into());
    }
    let within = signs(row.get("within").ok_or(BAD)?)?;
    let omit = signs(row.get("omit").ok_or(BAD)?)?;
    // Only the per-event counts belong behind the disclosure boundary.
    if digits > 2
        || [upper, lower]
            .into_iter()
            .flatten()
            .flatten()
            .any(|n| (100.0 * n).fract() != 0.0)
    {
        lines.push("差は平均を丸める前に計算します。".into());
    }
    if contrast.is_some_and(|delta| delta != 0.0) {
        lines.push(String::new());
    }
    lines.push(event_summary(contrast, within, omit)?);
    Ok(lines.join("\n"))
}

struct Comparison<'a> {
    target: &'a Target,
    snapshot: Snapshot<'a>,
    other: &'a str,
    alias: &'static str,
    display: &'a str,
}

impl Comparison<'_> {
    fn metric(&self, row: &Value, sources: &mut BTreeMap<String, Base>) -> Result<()> {
        let metric = Metric::parse(row)?;
        let id = format!("{}-{}", self.alias, metric.key());
        let ahead = row.get("ahead").ok_or(BAD)?;
        let behind = row.get("behind").ok_or(BAD)?;
        let contrast = number(row, "contrast")?;
        // The stored pair always describes the positive direction. If the actual
        // gap is reversed, the pair supporting that finding must also reverse.
        let reversed = contrast.is_some_and(|d| d < 0.0);
        let (pro, con) = if reversed {
            ("counter", "support")
        } else {
            ("support", "counter")
        };
        let mut examples = Examples {
            target: self.target,
            matches: self.snapshot.contexts,
            metric,
            opponent: Some(self.other),
            condition: Condition::All,
            local: Vec::new(),
        };
        if contrast.is_some_and(|value| value != 0.0) {
            examples.pair(row.get(pro), "support", reversed)?;
            examples.pair(row.get(con), "counter", reversed)?;
        }
        let label = format!("{}との{}の差", self.display, metric.label());
        let comparison = comparison(metric, ahead, behind, row, contrast)?;
        let groups=[("相手より上位",ahead),("相手より下位",behind)].map(|(group_label,g)|{
            json!({"label":group_label,"count":g.get("matchCount").and_then(Value::as_u64),"mean":g.get("gapMean").and_then(Value::as_f64)})
        });
        add(
            sources,
            &id,
            Base {
                citation: json!({"id":id,"label":label,"comparison":comparison,"groups":groups,
                "unit":format!("差（{}）",metric.unit()),"examples":examples.local}),
                metric: Some(metric),
            },
        )?;
        Ok(())
    }
}

pub(super) fn build(
    target: &Target,
    snapshot: Snapshot<'_>,
    sources: &mut BTreeMap<String, Base>,
) -> Result<()> {
    let comparisons = rows(snapshot.review, "opponentComparisons")?;
    for (alias, other, display) in target.opponents() {
        let pair = comparisons
            .iter()
            .find(|row| {
                row.get("subjectMemberId").and_then(Value::as_str) == Some(&target.subject)
                    && row.get("opponentMemberId").and_then(Value::as_str) == Some(other)
            })
            .ok_or(BAD)?;
        let comparison = Comparison {
            target,
            snapshot,
            other,
            alias,
            display,
        };
        let metrics = rows(pair, "metrics")?;
        if metrics.len() != 4 {
            return Err(BAD);
        }
        for metric in metrics {
            comparison.metric(metric, sources)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_does_not_hide_small_differences_or_swap_attribution() {
        assert!(precision([0.001, 0.001], [0.001, 0.001]) >= 3);
        let events = json!({"positive":1, "zero":0, "negative":0, "unavailable":0});
        let row = json!({"within":events, "omit":events});
        let group = |own: f64, other: f64| {
            json!({
                "subjectMean": own, "opponentMean": other, "gapMean": own - other
            })
        };
        // To two places the upper mean looks the same as the lower, or
        // the two players appear to have changed by exactly the same amount.
        for (upper, lower, contrast, expected) in [
            (group(1.003, 2.0), group(1.0, 2.0), 0.003, "1.003回"),
            (group(2.003, 1.0), group(1.0, 2.0), 2.003, "2.003回"),
        ] {
            assert!(
                comparison(Metric::Shop, &upper, &lower, &row, Some(contrast)).is_ok_and(|text| {
                    text.split_once("\n\n").is_some_and(|(summary, detail)| {
                        summary.contains(expected)
                            && !detail.contains(expected)
                            && summary.contains("丸める前")
                    })
                })
            );
        }
    }

    #[test]
    fn equal_changes_in_thirds_do_not_show_spurious_decimal_places() {
        let upper = [4.0 / 3.0, 10.0 / 3.0];
        let lower = [7.0 / 3.0; 2];
        assert_eq!(precision(upper, lower), 2);
        assert_eq!(precision(lower, upper), 2);
        assert!(precision(upper, [lower[0], lower[1] + 1e-7]) >= 7);
    }

    #[test]
    fn event_counts_keep_each_opponent_and_each_test_separate() {
        let omit = [9, 0, 0, 0];
        for within in [[4, 1, 1, 3], [3, 2, 2, 2]] {
            // Even a negative pooled contrast must not swap the two
            // groups when describing a particular set of event counts.
            for contrast in [0.25, -0.25] {
                assert!(event_summary(Some(contrast), within, omit).is_ok_and(|s| {
                    let [upper, equal, lower, missing] = within;
                    s.contains(&format!("比較できた{}件", 9 - missing))
                        && s.contains(&format!("上位の試合で大きいのが{upper}件"))
                        && s.contains(&format!("同じが{equal}件"))
                        && s.contains(&format!("下位の試合で大きいのが{lower}件"))
                        && s.contains(&format!("ほか{missing}件"))
                        && s.contains("全9件で上位")
                }));
            }
        }
        assert!(directions([0, 0, 4, 0]).is_ok_and(|s| s.contains("全4件で下位")));
    }

    #[test]
    fn missing_groups_and_zero_contrasts_have_no_direction_to_confirm() {
        let missing = [0, 0, 0, 2];
        assert!(event_summary(None, missing, missing).is_ok_and(|s| s.contains("比較できません")));
        assert!(
            event_summary(Some(0.0), [1, 0, 1, 0], missing)
                .is_ok_and(|s| s.contains("平均差は同じ") && !s.contains("向き"))
        );
        assert!(
            event_summary(Some(1.0), missing, missing)
                .is_ok_and(|s| s.contains("全2件で比較できません") && !s.contains("差なし"))
        );
    }
}
