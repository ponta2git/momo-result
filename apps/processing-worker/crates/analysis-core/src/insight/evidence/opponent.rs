//! Each opponent and metric has its own citeable reference. The portable examples
//! are labeled by direction of the observed contrast, never by action quality.
use std::collections::BTreeMap;

use serde_json::{Value, json};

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

struct Comparison<'a> {
    target: &'a Target,
    snapshot: Snapshot<'a>,
    other: &'a str,
    alias: &'static str,
    display: &'a str,
}

impl Comparison<'_> {
    fn metric(&self, row: &Value, sources: &mut BTreeMap<String, Source>) -> Result<Value> {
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
            Some(0.0) => EvidenceUse::Context,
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
        let difference = match metric {
            Metric::Revenue | Metric::Minus => "相手から本人を引いた",
            Metric::Destination | Metric::Shop => "本人から相手を引いた",
        };
        let label = format!("{}との{}の差", self.display, metric.label());
        let comparison = format!("対象の全試合を最終順位で分け、{difference}差の平均を比べます。");
        let groups=[("相手より上位",ahead),("相手より下位",behind)].map(|(group_label,g)|{
            json!({"label":group_label,"count":g.get("matchCount").and_then(Value::as_u64),"mean":g.get("gapMean").and_then(Value::as_f64)})
        });
        add(
            sources,
            &id,
            Source {
                citation: json!({"id":id,"label":label,"comparison":comparison,"groups":groups,
                "unit":format!("差（{}）",metric.unit()),"examples":examples.local}),
                opponent: Some(self.display.to_owned()),
                metric: Some(metric),
                usage,
            },
        )?;
        Ok(
            json!({"ref":id,"metric":metric.key(),"use":usage == EvidenceUse::Action,"ahead":group(ahead)?,"behind":group(behind)?,
            "contrast":contrast,"within":signs(row.get("within").ok_or(BAD)?)?,"omit":signs(row.get("omit").ok_or(BAD)?)?,
            "support":support,"counter":counter}),
        )
    }
}

pub(super) fn build(
    target: &Target,
    snapshot: Snapshot<'_>,
    sources: &mut BTreeMap<String, Source>,
) -> Result<(Value, Vec<String>)> {
    let comparisons = rows(snapshot.review, "opponentComparisons")?;
    let heads = rows(snapshot.aggregate.get("headToHead").ok_or(BAD)?, "entries")?;
    let mut opponents = Vec::new();
    let mut names = Vec::new();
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
        let comparison = Comparison {
            target,
            snapshot,
            other,
            alias,
            display,
        };
        let metrics = rows(pair, "metrics")?
            .iter()
            .map(|m| comparison.metric(m, sources))
            .collect::<Result<Vec<_>>>()?;
        if metrics.len() != 4 {
            return Err(BAD);
        }
        names.push(display.clone());
        opponents.push(json!({"alias":alias,"displayName":display,"quality":name(pair,"qualityStatus")?,
            "betterRankRate":number(head,"betterRankRate")?,"rankDiff":number(head,"averageRankDiff")?,
            "assetDiff":number(head,"averageAssetsDiff")?,"metrics":metrics}));
    }
    Ok((
        json!({
            "read":"対象の全試合。上位率、平均順位差（相手−本人）、平均資産差（本人−相手、万円）。本人が相手より上位のaheadと下位のbehindは[戦数,開催数,本人平均,相手平均,差平均,差が正,同じ,負の戦数]。差はRとMで相手−本人、DとSで本人−相手。contrastはaheadの差平均からbehindを引いた値。withinは同一開催、omitは開催を順に除いた結果で[正,ゼロ,負,比較不能]の開催数。supportはcontrastの向きと合う例。referenceは少数のため試す候補に限ります。",
            "players":opponents
        }),
        names,
    ))
}
