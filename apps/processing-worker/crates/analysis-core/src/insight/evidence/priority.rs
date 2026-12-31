use std::{cmp::Reverse, collections::BTreeMap};

use super::{BAD, EvidenceUse, Result, Source, rows};
use crate::insight::{HoldPriority, facts::MIN_GROUP};

// Group by meaning before expanding a source into its possible plans.
// The source map provides a stable ID order within a tie, never a tie-break.
#[derive(Eq, PartialEq, Ord, PartialOrd)]
enum Priority {
    Standard(usize),
    NoArrivalShop,
    OverallShop,
    Opponent(Reverse<usize>, Reverse<u64>),
    Hold(HoldPriority),
}

fn proposal_priority(
    id: &str,
    source: &Source,
    preferred: &[&str],
    topics: &BTreeMap<&str, usize>,
) -> Result<Priority> {
    let [a, b] = rows(&source.input, "counts")? else {
        return Err(BAD);
    };
    let smaller = a.as_u64().ok_or(BAD)?.min(b.as_u64().ok_or(BAD)?);
    if smaller < u64::from(MIN_GROUP) {
        return Err(BAD);
    }
    if let Some(position) = preferred.iter().position(|key| *key == id) {
        return Ok(Priority::Standard(position));
    }
    Ok(match id {
        "N-S" => Priority::NoArrivalShop,
        "P-S" => Priority::OverallShop,
        key if key.starts_with(['X', 'Y', 'Z']) => {
            let metric = source.metric.ok_or(BAD)?.key();
            Priority::Opponent(Reverse(*topics.get(metric).ok_or(BAD)?), Reverse(smaller))
        }
        _ => return Err(BAD),
    })
}

pub(super) fn groups<'a>(
    sources: &'a BTreeMap<String, Source>,
    preferred: &[&str],
    hold: bool,
) -> Result<Vec<Vec<&'a str>>> {
    let mut topics = BTreeMap::new();
    // One source per opponent and metric. Breadth only orders the review.
    for (id, source) in sources {
        if source.usage == EvidenceUse::Action && id.starts_with(['X', 'Y', 'Z']) {
            *topics.entry(source.metric.ok_or(BAD)?.key()).or_default() += 1;
        }
    }
    let mut groups = BTreeMap::<_, Vec<&str>>::new();
    for (id, source) in sources {
        let key = match source.usage {
            EvidenceUse::Hold(rank) if hold => Priority::Hold(rank),
            EvidenceUse::Hold(_) => continue,
            EvidenceUse::Action => proposal_priority(id, source, preferred, &topics)?,
        };
        groups.entry(key).or_default().push(id);
    }
    Ok(groups.into_values().collect())
}

#[cfg(test)]
mod tests {
    use super::{BAD, BTreeMap, EvidenceUse, Source, groups};
    use crate::insight::Metric;

    use serde_json::{Value, json};

    fn source(metric: Metric, input: Value) -> Source {
        Source {
            citation: Value::Null,
            input,
            statement: String::new(),
            related: None,
            metric: Some(metric),
            usage: EvidenceUse::Action,
        }
    }

    #[test]
    fn priority_preserves_the_published_order_and_groups_only_true_ties() {
        let sources = [
            ("H1", Metric::Shop, [10, 10]),
            ("H6", Metric::Revenue, [4, 10]),
            ("H2", Metric::Shop, [10, 6]),
            ("P-S", Metric::Shop, [12, 12]),
            ("N-S", Metric::Shop, [10, 6]),
            ("X-D", Metric::Destination, [3, 21]),
            ("Y-D", Metric::Destination, [6, 18]),
            ("Z-D", Metric::Destination, [18, 6]),
            ("X-R", Metric::Revenue, [12, 12]),
        ]
        .map(|(id, metric, counts)| (id.to_owned(), source(metric, json!({"counts":counts}))))
        .into_iter()
        .collect();
        assert_eq!(
            groups(&sources, &["H6", "H1", "H6", "H2"], false),
            Ok(vec![
                vec!["H6"],
                vec!["H1"],
                vec!["H2"],
                vec!["N-S"],
                vec!["P-S"],
                vec!["Y-D", "Z-D"],
                vec!["X-D"],
                vec!["X-R"]
            ])
        );
    }

    #[test]
    fn an_inconsistent_proposal_cannot_get_a_default_sample_size() {
        for counts in [json!([5]), json!([null, 5]), json!([5, 2])] {
            let s = source(Metric::Destination, json!({"counts":counts}));
            assert_eq!(
                groups(&BTreeMap::from([("X-D".into(), s)]), &[], false),
                Err(BAD)
            );
        }
    }

    #[test]
    fn a_missing_standard_position_cannot_fall_back_to_sample_size() {
        let s = source(Metric::Revenue, json!({"counts":[5,6]}));
        let sources = BTreeMap::from([("H2".into(), s)]);
        assert_eq!(groups(&sources, &[], false), Err(BAD));
    }
}
