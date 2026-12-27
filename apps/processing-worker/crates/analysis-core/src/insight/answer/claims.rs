//! Bind explicit measurements in a single field to its own citations. These
//! checks intentionally do not infer the meaning of a strategic paraphrase.
use std::cmp::Reverse;

use super::{EvidenceUse, Metric, Prepared, Result, Source, contains, fold, invalid};

const METRICS: [Metric; 4] = [
    Metric::Revenue,
    Metric::Destination,
    Metric::Minus,
    Metric::Shop,
];

// A reference to a shop as a possible detour is not a claim about shop visits.
// Enforce every explicit measurement, preserving the broader topic check for
// descriptions which mention several aspects of play without naming a count.
const fn labels(metric: Metric) -> &'static [&'static str] {
    match metric {
        Metric::Revenue => &["収益順位", "収益"],
        Metric::Destination => &["到着", "先着", "目的地に着"],
        Metric::Minus => &["赤マス", "マイナス駅"],
        Metric::Shop => &["売り場", "売場"],
    }
}

fn measured(metric: Metric, words: &str) -> bool {
    labels(metric).iter().any(|label| {
        words.split(label).skip(1).any(|tail| {
            let tail = tail.strip_prefix('の').unwrap_or(tail);
            [
                "差",
                "平均",
                "回数",
                "数",
                "利用回数",
                "訪問回数",
                "停車回数",
            ]
            .iter()
            .any(|suffix| tail.starts_with(suffix))
        })
    })
}

fn supports<'a>(
    words: &str,
    topics: &[Metric],
    sources: impl Iterator<Item = &'a Source> + Clone,
) -> bool {
    if sources.clone().next().is_none() {
        return false;
    }
    let mut metrics = sources.filter_map(|s| s.metric).peekable();
    if metrics.peek().is_none() {
        // A condition without a selected indicator can explain why no
        // comparison was possible. Such a reference never authorizes action.
        return true;
    }
    let cited = |metric| metrics.clone().any(|m| m == metric);
    let mut local = topics
        .iter()
        .copied()
        .filter(|&m| contains(words, labels(m)))
        .peekable();
    if local.peek().is_none() {
        // A shared predicate ("A and B") still needs the metric for each.
        return topics.is_empty() || topics.iter().copied().any(cited);
    }
    let mut related = false;
    for metric in local {
        if cited(metric) {
            related = true;
        } else if measured(metric, words) {
            return false;
        }
    }
    related
}

fn claims_equality(sentence: &str) -> bool {
    [
        "差はありません",
        "差がありません",
        "差はありませんでした",
        "差がありませんでした",
        "差はない",
        "差がない",
        "差がなかった",
    ]
    .iter()
    .any(|ending| sentence.ends_with(ending))
}

// A hold can cite both a missing comparison and a measured one. Recheck the
// clause reporting a tie against only the measured sources for its subject.
fn supports_equality(
    clause: &str,
    topics: &[Metric],
    opponents: &[String],
    sources: &[&Source],
) -> bool {
    let compared = sources
        .iter()
        .copied()
        .filter(|s| s.usage != EvidenceUse::Uncompared);
    if opponents.iter().any(|name| clause.contains(&fold(name))) {
        return opponents_match(clause, topics, opponents, &compared.collect::<Vec<_>>());
    }
    // An unnamed claim about a standard condition cannot borrow the
    // all-games comparison for a player named elsewhere in the field.
    let has_condition = sources.iter().any(|s| s.opponent.is_none());
    supports(
        clause,
        topics,
        compared.filter(|s| !has_condition || s.opponent.is_none()),
    )
}

// An opponent comparison splits every game at the two players' final ranks.
// It never measures the same difference just among winners or inside H1–H8.
// Match explicit reports of a result, not the situation proposed for next time.
fn restricted_comparison(sentence: &str) -> bool {
    let result = sentence.strip_suffix("です").unwrap_or(sentence);
    let reported = [
        "でした",
        "ました",
        "だった",
        "かった",
        "多い",
        "少ない",
        "高い",
        "低い",
        "大きい",
        "小さい",
        "有利",
        "不利",
        "傾向",
        "差があります",
        "差がある",
    ]
    .iter()
    .any(|ending| result.ends_with(ending));
    let uncertain = ["ませんでした", "できなかった", "分からなかった"]
        .iter()
        .any(|ending| sentence.ends_with(ending));
    if !claims_equality(sentence) && (!reported || uncertain) {
        return false;
    }
    ["試合", "とき", "時"].iter().any(|marker| {
        sentence
            .match_indices(marker)
            .any(|(start, _)| sentence.get(..start).is_some_and(subgroup_label))
    })
}

fn subgroup_label(prefix: &str) -> bool {
    let prefix = prefix.strip_suffix('全').unwrap_or(prefix);
    let group = prefix.strip_suffix('の').unwrap_or(prefix);
    let group = group.strip_suffix("した").unwrap_or(group);
    [
        "優勝",
        "勝利",
        "優勝以外",
        "優勝できなかった",
        "入賞",
        "入賞できなかった",
        "収益上位",
        "目的地未達",
        "目的地に着けなかった",
        "目的地に到着しなかった",
        "目的地に到着できなかった",
        "低資産",
        "苦手番手",
        "銀次の被害があった",
        "銀次に遭った",
        "前戦が下位",
        "目的地に到着",
        "目的地に着いた",
        "事故があった",
    ]
    .iter()
    .any(|label| group.ends_with(label))
}

// A standard condition or another opponent may be reported separately in the same field.
fn comparison_clauses(words: &str) -> impl Iterator<Item = &str> {
    words
        .split(['。', '!', '?'])
        .flat_map(|s| s.split("一方"))
        .flat_map(|s| s.split("、全試合で"))
        .flat_map(|s| s.split(",全試合で"))
}

fn mixes_groups(words: &str, sources: &[&Source]) -> bool {
    if !sources.iter().any(|s| s.opponent.is_some()) {
        return false;
    }
    let opponent_only = sources.iter().all(|s| s.opponent.is_some());
    comparison_clauses(words).any(|clause| {
        restricted_comparison(clause)
            && (opponent_only
                || sources.iter().any(|s| {
                    s.opponent
                        .as_deref()
                        .is_some_and(|name| clause.contains(&fold(name)))
                }))
    })
}

pub(super) fn check(
    prepared: &Prepared,
    ids: &[&str],
    words: &str,
    field: &'static str,
) -> Result<()> {
    let sources = ids
        .iter()
        .filter_map(|key| prepared.sources.get(*key))
        .collect::<Vec<_>>();
    let words = fold(words);
    let topics = METRICS
        .into_iter()
        .filter(|&m| contains(&words, labels(m)))
        .collect::<Vec<_>>();
    if sources.iter().any(|s| s.usage == EvidenceUse::Uncompared)
        && comparison_clauses(&words).any(|clause| {
            claims_equality(clause)
                && !supports_equality(clause, &topics, &prepared.opponents, &sources)
        })
    {
        return Err(invalid(field, "insufficient_evidence"));
    }
    if !supports(&words, &topics, sources.iter().copied()) {
        return Err(invalid(field, "metric_mismatch"));
    }
    if !opponents_match(&words, &topics, &prepared.opponents, &sources) {
        return Err(invalid(field, "opponent_mismatch"));
    }
    if mixes_groups(&words, &sources) {
        return Err(invalid(field, "condition_mismatch"));
    }
    Ok(())
}

fn opponents_match(
    words: &str,
    topics: &[Metric],
    opponents: &[String],
    sources: &[&Source],
) -> bool {
    let mut names = opponents
        .iter()
        .map(|display| (fold(display), display))
        .filter(|(name, _)| !name.is_empty() && words.contains(name))
        .collect::<Vec<_>>();
    if names.is_empty() {
        return true;
    }
    // Prefer the complete name when one player's name is a prefix of another.
    names.sort_unstable_by_key(|(name, _)| Reverse(name.len()));
    let mut end = 0;
    let mut actors = words
        .char_indices()
        .filter_map(|(i, _)| {
            if i < end {
                return None;
            }
            let tail = words.get(i..)?;
            let (name, display) = names.iter().find(|(name, _)| tail.starts_with(name))?;
            end = i + name.len();
            Some((i, *display))
        })
        .peekable();
    let mut start = 0;
    while let Some((position, actor)) = actors.next() {
        // The measured quantity may precede or follow the name. Delimit clauses
        // at the last punctuation before the next name, or at the name itself.
        let until = actors.peek().map_or(words.len(), |(next, _)| {
            words
                .get(position..*next)
                .and_then(|part| part.rsplit_once(['、', ',', '。', '!', '?']))
                .map_or(*next, |(_, prefix)| *next - prefix.len())
        });
        let Some(phrase) = words.get(start..until) else {
            return false;
        };
        let local = sources
            .iter()
            .copied()
            .filter(|s| s.opponent.as_ref() == Some(actor));
        if !supports(phrase, topics, local) {
            return false;
        }
        start = until;
    }
    true
}
