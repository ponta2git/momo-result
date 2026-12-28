use super::*;

fn player(rank: i32, revenue_rank: f64, destination: i32) -> Score {
    Score {
        rank,
        revenue_rank,
        destination,
        minus_station: destination,
        card_shop: destination,
    }
}

#[test]
fn fractional_ties_and_simpsons_reversal_stay_visible() {
    // Both events have smaller arrival gaps in the ahead group. The pooled gap
    // goes the other way because more ahead games are in the high-arrival event.
    let samples = [
        (1, 1, 3),
        (1, 1, 3),
        (1, 1, 3),
        (1, 2, 4),
        (2, 1, 0),
        (2, 2, 1),
        (2, 2, 1),
        (2, 2, 1),
    ];
    let games = samples.map(|(event, rank, n)| Game {
        event,
        scores: vec![player(rank, 1.5, n), player(3 - rank, 3.0, 0)],
    });
    let result = comparisons(&["a", "b"], &games);
    let value = |path| result.pointer(path).cloned().unwrap_or_default();
    assert_eq!(value("/0/metrics/0/ahead/gapMean"), 1.5);
    assert_eq!(value("/0/metrics/1/contrast"), 0.5);
    assert_eq!(value("/0/metrics/1/within/negative"), 2);
    assert_eq!(value("/0/metrics/1/omit/negative"), 2);
    assert_eq!(value("/0/metrics/1/ahead/positive"), 3);
    assert_eq!(value("/0/metrics/1/ahead/zero"), 1);
    assert_eq!(value("/0/metrics/2/contrast"), -0.5);
    assert_eq!(value("/0/metrics/3/contrast"), 0.5);
    assert_eq!(value("/1/metrics/1/behind/gapMean"), -2.25);
    assert_eq!(value("/1/metrics/1/contrast"), 0.5);
    assert_eq!(value("/0/metrics/1/support/ahead/matchIndex"), 3);
    assert_eq!(value("/0/metrics/1/support/behind/matchIndex"), 8);
    assert_eq!(value("/0/metrics/1/counter/ahead/matchIndex"), 5);
    assert_eq!(value("/0/metrics/1/counter/behind/matchIndex"), 8);
}

#[test]
fn all_short_histories_match_exhaustive_strict_pairs() {
    // Enumerate both outcome groups and negative, zero, positive gaps independently.
    for mut pattern in 0..6_usize.pow(4) {
        let mut rows = Vec::new();
        let mut a = Vec::new();
        let mut b = Vec::new();
        for index in 1..=4 {
            let n = i32::try_from(pattern % 3).unwrap_or_default();
            let first = pattern % 6 < 3;
            pattern /= 6;
            let rank = if first { 1 } else { 2 };
            rows.push((index, 1, player(rank, 2.5, n), player(3 - rank, 2.5, 1)));
            (if first { &mut a } else { &mut b }).push((index, n - 1));
        }
        let result = describe(Metric::Destination, &rows);
        for (group, name) in [(&a, "ahead"), (&b, "behind")] {
            assert_eq!(
                result.pointer(&format!("/{name}/matchCount")),
                Some(&json!(group.len()))
            );
            assert_eq!(
                result
                    .pointer(&format!("/{name}/gapMean"))
                    .is_some_and(Value::is_null),
                group.is_empty()
            );
        }
        let distance = |group: &[(usize, i32)], gap: i32| {
            let mut sorted = group.iter().map(|(_, v)| *v).collect::<Vec<_>>();
            sorted.sort_unstable();
            (gap * 2
                - sorted
                    .get((sorted.len() - 1) / 2)
                    .copied()
                    .unwrap_or_default()
                - sorted.get(sorted.len() / 2).copied().unwrap_or_default())
            .abs()
        };
        for (key, direction) in [("support", 1), ("counter", -1)] {
            let mut pairs = Vec::new();
            for &(i, x) in &a {
                for &(j, y) in &b {
                    if (x - y) * direction > 0 {
                        pairs.push((
                            distance(&a, x) + distance(&b, y),
                            std::cmp::Reverse(i.min(j)),
                            std::cmp::Reverse(i.max(j)),
                            i,
                            j,
                        ));
                    }
                }
            }
            let expected = pairs
                .into_iter()
                .min()
                .map(|(_, _, _, i, j)| (json!(i), json!(j)));
            let actual = result
                .pointer(&format!("/{key}/ahead/matchIndex"))
                .cloned()
                .zip(
                    result
                        .pointer(&format!("/{key}/behind/matchIndex"))
                        .cloned(),
                );
            assert_eq!(actual, expected);
        }
    }
}
