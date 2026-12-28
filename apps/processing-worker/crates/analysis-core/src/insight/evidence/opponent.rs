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
fn directions([positive, tied, negative, missing]: [u64; 4], reversed: bool) -> Result<String> {
    let (same, opposite) = if reversed {
        (negative, positive)
    } else {
        (positive, negative)
    };
    let compared = same
        .checked_add(tied)
        .and_then(|n| n.checked_add(opposite))
        .ok_or(BAD)?;
    Ok(if compared == 0 {
        format!("全{missing}件で比較できませんでした。")
    } else if same == compared && missing == 0 {
        format!("全{compared}件で差の向きが全体と同じでした。")
    } else {
        let unavailable = if missing == 0 {
            String::new()
        } else {
            format!("ほかに比較できないケースが{missing}件ありました。")
        };
        format!(
            "比較できた{compared}件のうち、全体と同じ向きが{same}件、差なしが{tied}件、逆向きが{opposite}件でした。{unavailable}"
        )
    })
}

fn event_summary(contrast: Option<f64>, within: [u64; 4], omit: [u64; 4]) -> Result<String> {
    let Some(delta) = contrast else {
        return Ok("両方の群がそろわず、平均差を比較できません。".into());
    };
    if delta == 0.0 {
        return Ok("両群の平均差は同じでした。".into());
    }
    let local = directions(within, delta < 0.0)?;
    let removed = directions(omit, delta < 0.0)?;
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
        let difference = match metric {
            Metric::Revenue | Metric::Minus => "相手−本人",
            Metric::Destination | Metric::Shop => "本人−相手",
        };
        let label = format!("{}との{}の差", self.display, metric.label());
        let events = event_summary(contrast, within, omit)?;
        let comparison = format!(
            "相手より上位の試合と下位の試合で、差（{difference}）の平均を比べます。\n{events}"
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
    for ((other, display), alias) in target
        .names
        .iter()
        .filter(|(id, _)| *id != &target.subject)
        .zip(["X", "Y", "Z"])
    {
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
        for (within, expected) in [
            (
                [4, 1, 1, 3],
                "比較できた6件のうち、全体と同じ向きが4件、差なしが1件、逆向きが1件",
            ),
            (
                [3, 2, 2, 2],
                "比較できた7件のうち、全体と同じ向きが3件、差なしが2件、逆向きが2件",
            ),
        ] {
            assert!(event_summary(Some(0.25), within, omit).is_ok_and(|s| {
                s.contains(expected) && s.ends_with("全9件で差の向きが全体と同じでした。")
            }));
        }
        assert!(
            event_summary(Some(-0.25), [1, 0, 2, 1], [0, 0, 4, 0]).is_ok_and(|s| s
                .contains("全体と同じ向きが2件")
                && s.contains("逆向きが1件")
                && s.contains("比較できないケースが1件")
                && s.contains("全4件で差の向きが全体と同じ"))
        );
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
