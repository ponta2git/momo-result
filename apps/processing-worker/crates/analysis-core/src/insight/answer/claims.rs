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

fn claims_equality(words: &str) -> bool {
    words.split(['。', '!', '?']).any(|sentence| {
        [
            "差はありません",
            "差がありません",
            "差はない",
            "差がない",
            "差がなかった",
        ]
        .iter()
        .any(|ending| sentence.ends_with(ending))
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
    if sources.iter().all(|s| s.usage == EvidenceUse::Uncompared) && claims_equality(&words) {
        return Err(invalid(field, "insufficient_evidence"));
    }
    let topics = METRICS
        .into_iter()
        .filter(|&m| contains(&words, labels(m)))
        .collect::<Vec<_>>();
    if !supports(&words, &topics, sources.iter().copied()) {
        return Err(invalid(field, "metric_mismatch"));
    }
    if !opponents_match(&words, &topics, &prepared.opponents, &sources) {
        return Err(invalid(field, "opponent_mismatch"));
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
