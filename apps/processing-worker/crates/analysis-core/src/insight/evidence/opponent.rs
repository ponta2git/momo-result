//! Each opponent and metric has its own citeable reference. The portable examples
//! are labeled by direction of the observed contrast, never by action quality.
use std::collections::BTreeMap;

use serde_json::{Value, json};

use super::super::names::fold;
use super::{
    BAD, EvidenceUse, Examples, Metric, Result, Snapshot, Source, Target, add, count, name, number,
    rows,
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

fn group(row: &Value) -> Result<Value> {
    Ok(json!([
        count(row, "matchCount")?,
        count(row, "eventCount")?,
        number(row, "subjectMean")?,
        number(row, "opponentMean")?,
        number(row, "gapMean")?,
        count(row, "positive")?,
        count(row, "zero")?,
        count(row, "negative")?
    ]))
}

// The gap contrast is symmetric when both players exchange roles. For a
// positive contrast, the subject moves more in the favourable direction
// exactly when the sum of both players' means moves in that direction too.
// Recover half-unit totals so unequal group sizes and tied ranks stay exact.
fn pair_total(group: &Value) -> Result<(i128, i128)> {
    let n = u32::try_from(count(group, "matchCount")?).map_err(|_overflow| BAD)?;
    let total = |key| {
        let mean = number(group, key)?.ok_or(BAD)?;
        crate::numeric::round_i64(mean * f64::from(n) * 2.0)
            .map(i128::from)
            .ok_or(BAD)
    };
    Ok((
        total("subjectMean")? + total("opponentMean")?,
        i128::from(n),
    ))
}

fn subject_moves_more(metric: Metric, ahead: &Value, behind: &Value) -> Result<bool> {
    let (upper, n) = pair_total(ahead)?;
    let (lower, m) = pair_total(behind)?;
    Ok(match metric {
        Metric::Revenue | Metric::Minus => upper * m < lower * n,
        Metric::Destination | Metric::Shop => upper * m > lower * n,
    })
}

// A group disappearing when one event is removed is not a neutral result.
const fn consistent_across_events(within: [u64; 4], omit: [u64; 4]) -> bool {
    let [positive, _, negative, _] = within;
    let [consistent, _, reversed, missing] = omit;
    positive > negative && consistent > 0 && reversed == 0 && missing == 0
}

type Candidates = BTreeMap<&'static str, Vec<String>>;

// A repeated contrast identifies a topic, not independent replications:
// the same games appear in every opponent comparison. Keep all ties and
// leave the tactical decision and any exception to the author of the reading.
fn repeated_topics(mut candidates: Candidates) -> Candidates {
    let most = candidates.values().map(Vec::len).max().unwrap_or_default();
    candidates.retain(|_, ids| most > 1 && ids.len() == most);
    candidates
}

struct Comparison<'a> {
    target: &'a Target,
    snapshot: Snapshot<'a>,
    other: &'a str,
    alias: &'static str,
    display: &'a str,
    comparable: bool,
}

impl Comparison<'_> {
    fn metric(
        &self,
        row: &Value,
        sources: &mut BTreeMap<String, Source>,
        focus: &mut Candidates,
    ) -> Result<Value> {
        let metric = Metric::parse(row)?;
        let id = format!("{}-{}", self.alias, metric.key());
        let ahead = row.get("ahead").ok_or(BAD)?;
        let behind = row.get("behind").ok_or(BAD)?;
        let contrast = number(row, "contrast")?;
        // The stored pair always describes the positive direction. If the actual
        // gap is reversed, the pair supporting that finding must also reverse.
        let (pro, con) = if contrast.is_some_and(|d| d < 0.0) {
            ("counter", "support")
        } else {
            ("support", "counter")
        };
        let mut examples = Examples {
            target: self.target,
            matches: self.snapshot.contexts,
            metric,
            opponent: Some(self.other),
            local: Vec::new(),
        };
        let usage = match contrast {
            None => EvidenceUse::Uncompared,
            Some(0.0) => EvidenceUse::Tied,
            Some(_) => EvidenceUse::Action,
        };
        let (support, counter) = if usage == EvidenceUse::Action {
            let support = examples.pair(row.get(pro), "support")?;
            if support.is_null() {
                return Err(BAD);
            }
            (support, examples.pair(row.get(con), "counter")?)
        } else {
            (Value::Null, Value::Null)
        };
        let within = signs(row.get("within").ok_or(BAD)?)?;
        let omit = signs(row.get("omit").ok_or(BAD)?)?;
        // A hint for selecting a topic, never new permission to cite it.
        if self.comparable
            && contrast.is_some_and(|d| d > 0.0)
            && consistent_across_events(within, omit)
            && subject_moves_more(metric, ahead, behind)?
        {
            focus.entry(metric.key()).or_default().push(id.clone());
        }
        let difference = match metric {
            Metric::Revenue | Metric::Minus => "相手−本人",
            Metric::Destination | Metric::Shop => "本人−相手",
        };
        let label = format!("{}との{}の差", self.display, metric.label());
        let events = event_summary(contrast, within, omit)?;
        let sample = if usage == EvidenceUse::Action && !self.comparable {
            "少ない側が2戦以下のため、参考値です。"
        } else {
            ""
        };
        let comparison = format!(
            "相手より上位の試合と下位の試合で、差（{difference}）の平均を比べます。{sample}\n{events}"
        );
        let groups=[("相手より上位",ahead),("相手より下位",behind)].map(|(group_label,g)|{
            json!({"label":group_label,"count":g.get("matchCount").and_then(Value::as_u64),"mean":g.get("gapMean").and_then(Value::as_f64)})
        });
        add(
            sources,
            &id,
            Source {
                citation: json!({"id":id,"label":label,"comparison":comparison,"groups":groups,
                "unit":format!("差（{}）",metric.unit()),"examples":examples.local}),
                opponent: Some(fold(self.display)),
                metric: Some(metric),
                usage,
            },
        )?;
        Ok(
            json!({"ref":id,"metric":metric.key(),"use":usage == EvidenceUse::Action,"ahead":group(ahead)?,"behind":group(behind)?,
            "contrast":contrast,"within":within,"omit":omit,
            "support":support,"counter":counter}),
        )
    }
}

pub(super) fn build(
    target: &Target,
    snapshot: Snapshot<'_>,
    sources: &mut BTreeMap<String, Source>,
) -> Result<Value> {
    let comparisons = rows(snapshot.review, "opponentComparisons")?;
    let heads = rows(snapshot.aggregate.get("headToHead").ok_or(BAD)?, "entries")?;
    let mut opponents = Vec::new();
    let mut focus = Candidates::new();
    for ((other, display), alias) in target
        .names
        .iter()
        .filter(|(id, _)| *id != &target.subject)
        .zip(["X", "Y", "Z"])
    {
        let matches = |row: &&Value| {
            row.get("subjectMemberId").and_then(Value::as_str) == Some(&target.subject)
                && row.get("opponentMemberId").and_then(Value::as_str) == Some(other)
        };
        let pair = comparisons.iter().find(matches).ok_or(BAD)?;
        let head = heads.iter().find(matches).ok_or(BAD)?;
        let quality = name(pair, "qualityStatus")?;
        let comparison = Comparison {
            target,
            snapshot,
            other,
            alias,
            display,
            comparable: quality == "ok",
        };
        let metrics = rows(pair, "metrics")?
            .iter()
            .map(|m| comparison.metric(m, sources, &mut focus))
            .collect::<Result<Vec<_>>>()?;
        if metrics.len() != 4 {
            return Err(BAD);
        }
        opponents.push(json!({"alias":alias,"displayName":display,"quality":quality,
            "betterRankRate":number(head,"betterRankRate")?,"rankDiff":number(head,"averageRankDiff")?,
            "assetDiff":number(head,"averageAssetsDiff")?,"metrics":metrics}));
    }
    Ok(json!({
        "read":"対象の全試合。上位率、平均順位差（相手−本人）、平均資産差（本人−相手、万円）。本人が相手より上位のaheadと下位のbehindは[戦数,開催数,本人平均,相手平均,差平均,差が正,同じ,負の戦数]。差はRとMで相手−本人、DとSで本人−相手。contrastはaheadの差平均からbehindを引いた値。withinは同一開催、omitは開催を順に除いた結果で[正,ゼロ,負,比較不能]の開催数。supportはcontrastの向きと合う例。referenceは少数のため試す候補に限ります。",
        "focus":repeated_topics(focus),"players":opponents
    }))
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

    #[test]
    fn select_repeated_topics_without_forcing_a_winner_or_a_different_recommendation() {
        let one = Candidates::from([("D", vec!["X-D".into()])]);
        assert!(repeated_topics(one.clone()).is_empty());
        let tied = Candidates::from([
            ("S", vec!["X-S".into(), "Y-S".into()]),
            ("M", vec!["Y-M".into(), "Z-M".into()]),
        ]);
        let mut candidates = tied.clone();
        candidates.extend(one);
        assert_eq!(repeated_topics(candidates.clone()), tied);
        let strongest = vec!["X-R".into(), "Y-R".into(), "Z-R".into()];
        candidates.insert("R", strongest.clone());
        assert_eq!(
            repeated_topics(candidates),
            Candidates::from([("R", strongest)])
        );
    }

    #[test]
    fn losing_one_comparison_group_is_not_stable_evidence() {
        let within = [1, 0, 0, 1];
        assert!(consistent_across_events(within, [1, 1, 0, 0]));
        assert!(!consistent_across_events(within, [1, 0, 0, 1]));
        assert!(!consistent_across_events(within, [1, 0, 1, 0]));
        assert!(!consistent_across_events(within, [0, 2, 0, 0]));
        assert!(!consistent_across_events([1, 0, 1, 0], [2, 0, 0, 0]));
    }

    #[test]
    fn opponent_gap_is_shared_but_the_personal_hint_is_directional() {
        let group = |n: u32, own: f64, other: f64| {
            json!({
                "matchCount":n, "subjectMean":own, "opponentMean":other
            })
        };
        // Both players have the same gap contrast. Only one improves more.
        let ahead = group(3, 1.5, 2.5);
        let behind = group(4, 3.0, 2.0);
        assert_eq!(
            subject_moves_more(Metric::Revenue, &ahead, &behind),
            Ok(true)
        );
        assert_eq!(
            subject_moves_more(Metric::Revenue, &group(4, 2.0, 3.0), &group(3, 2.5, 1.5)),
            Ok(false)
        );
        assert_eq!(subject_moves_more(Metric::Shop, &behind, &ahead), Ok(true));
        // The pair averages are identical even with half-ranks and unequal counts.
        assert_eq!(
            subject_moves_more(Metric::Revenue, &ahead, &group(7, 2.5, 1.5)),
            Ok(false)
        );
    }
}
