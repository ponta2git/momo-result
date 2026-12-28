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
        let within = signs(row.get("within").ok_or(BAD)?)?;
        let omit = signs(row.get("omit").ok_or(BAD)?)?;
        let meaning = match metric {
            Metric::Revenue => "本人の物件収益順位が相手より上なら＋、下なら−です。",
            Metric::Minus => "本人のマイナス駅への停車が相手より少なければ＋、多ければ−です。",
            Metric::Destination => "本人の目的地への到着が相手より多ければ＋、少なければ−です。",
            Metric::Shop => "本人のカード売り場への停車が相手より多ければ＋、少なければ−です。",
        };
        let label = format!("{}との{}の差", self.display, metric.label());
        let events = event_summary(contrast, within, omit)?;
        let comparison = format!(
            "上位・下位は、相手と比べた本人の最終順位です。{meaning}\n\n平均差がどちらもマイナスなら、ゼロに近いほうを大きいと読みます。\n{events}"
        );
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
