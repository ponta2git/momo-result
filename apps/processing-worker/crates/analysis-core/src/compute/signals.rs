//! Each rank is sampled without replacement within a four-player match. The cut points
//! below describe chance differences in that model, not probabilities of future wins.

use crate::{
    numeric::count_as_f64,
    stats::{MINIMUM_OK_SAMPLE_SIZE, MOMENTUM_OK_SAMPLE_SIZE},
};

// P50/P75/P90 of the range of k independent standard normals. These are the roots of
// k ∫ φ(x)[Φ(x+q)−Φ(x)]^(k−1) dx = p, with φ and Φ the standard density and CDF.
// Keep the quantiles unrounded until the final comparison. Even a five-decimal
// approximation moves the P90 threshold by a whole rank-sum tick at 276 games.
const FOUR_WAY_RANGE: [f64; 3] = [
    1.978_320_485_539_712_5,
    2.616_224_282_645_232_4,
    3.240_446_220_927_358_6,
];

pub(super) fn rank_spread_signal(spread: Option<f64>, match_count: usize) -> &'static str {
    let (Some(value), Some(n)) = (spread, count_as_f64(match_count)) else {
        return "insufficient";
    };
    if match_count < MINIMUM_OK_SAMPLE_SIZE {
        return "insufficient";
    }
    // Each rank has variance 5/4 and pairwise covariance -5/12. Subtracting a shared
    // mean from four independent variables of variance 5/3 gives the same covariance
    // matrix and leaves their range unchanged. Compare on the integer rank-sum grid.
    let scale = (5.0 * n / 3.0).sqrt();
    let [small, visible, large] = FOUR_WAY_RANGE.map(|q| (q * scale).round());
    let gap = (value * n).round();
    if gap >= large {
        "large"
    } else if gap >= visible {
        "visible"
    } else if gap >= small {
        "small"
    } else {
        "flat"
    }
}

/// First majority win counts whose two-sided fair-coin tail probabilities are closest
/// to 25% and 10%. Use probabilities relative to the central bin so even very long
/// scopes never need to compute 2^-n or a factorial.
fn majority_cuts(n: u32) -> (u32, u32) {
    let weights = || {
        let mut mass = 1.0;
        (n.div_ceil(2)..=n).map(move |k| {
            let weight = if k == n - k { 0.5 } else { mass };
            mass *= f64::from(n - k) / (f64::from(k) + 1.0);
            (k, weight)
        })
    };
    let total = weights()
        .map(|(_, weight)| weight)
        .take_while(|weight| *weight >= f64::EPSILON)
        .sum::<f64>();
    let mut slight = None;
    let mut cumulative = 0.0;
    for (wins, weight) in weights() {
        // The midpoint of successive tail probabilities selects the nearest cutoff.
        let middle = 0.5_f64.mul_add(weight, cumulative);
        if middle >= 0.75 * total {
            slight.get_or_insert(wins);
        }
        if middle >= 0.90 * total {
            return (slight.unwrap_or(wins), wins);
        }
        cumulative += weight;
    }
    (slight.unwrap_or(n), n)
}

pub(super) fn head_to_head_signal(match_count: usize, better_count: usize) -> &'static str {
    if match_count == 0 {
        return "no_target";
    }
    let (Ok(n), Ok(wins)) = (u32::try_from(match_count), u32::try_from(better_count)) else {
        return "reference";
    };
    if match_count < MINIMUM_OK_SAMPLE_SIZE || wins > n {
        return "reference";
    }
    // Only the observed majority determines the direction. The separate average rank
    // difference can describe asymmetric margins but cannot reverse that majority.
    let losses = n - wins;
    let majority = wins.max(losses);
    let (slight, strong) = majority_cuts(n);
    if majority < slight || wins == losses {
        "neutral"
    } else {
        match (wins > losses, majority >= strong && majority > slight) {
            (true, true) => "strong_advantage",
            (true, false) => "slight_advantage",
            (false, true) => "strong_disadvantage",
            (false, false) => "slight_disadvantage",
        }
    }
}

pub(super) struct PlayOrderComparison {
    pub(super) best: Option<i32>,
    pub(super) best_average: Option<f64>,
    pub(super) worst: Option<i32>,
    pub(super) worst_average: Option<f64>,
    pub(super) spread: Option<f64>,
    pub(super) signal: &'static str,
}

pub(super) fn compare_play_orders(
    cells: impl Iterator<Item = (i32, Option<f64>, usize)>,
) -> PlayOrderComparison {
    let mut observed = false;
    let mut ranks = cells
        .filter_map(|(order, average, count)| {
            observed |= count > 0;
            (count >= MINIMUM_OK_SAMPLE_SIZE).then_some((order, average?, count_as_f64(count)?))
        })
        .collect::<Vec<_>>();
    // The least supported tied extreme sets the conservative comparison scale.
    ranks.sort_by(|left, right| left.1.total_cmp(&right.1));
    let [first, .., last] = ranks.as_slice() else {
        return PlayOrderComparison {
            best: None,
            best_average: None,
            worst: None,
            worst_average: None,
            spread: None,
            signal: if observed {
                "insufficient"
            } else {
                "no_target"
            },
        };
    };
    let extreme = |entry: &(i32, f64, f64)| {
        let mut tied = ranks.iter().filter(|row| row.1.total_cmp(&entry.1).is_eq());
        let minimum = tied.clone().map(|row| row.2).fold(entry.2, f64::min);
        let unique = tied.nth(1).is_none().then_some(entry.0);
        (unique, minimum)
    };
    let (best, best_count) = extreme(first);
    let (worst, worst_count) = extreme(last);
    let spread = last.1 - first.1;
    // The two extreme order means have independent samples. Use their harmonic
    // sample size to account for imbalance, and the actual number of eligible orders.
    let scale = (1.25 * f64::midpoint(best_count.recip(), worst_count.recip())).sqrt();
    let [hint, visible, large] = match ranks.len() {
        2 => [
            0.953_872_552_408_939_5,
            1.626_839_695_195_236_9,
            2.326_174_307_353_347,
        ],
        3 => [
            1.587_787_750_446_347,
            2.248_346_039_919_976_4,
            2.902_380_213_428_252,
        ],
        _ => FOUR_WAY_RANGE,
    };
    let signal = if spread >= large * scale {
        "large"
    } else if spread >= visible * scale {
        "visible"
    } else if spread >= hint * scale {
        "hint"
    } else {
        "flat"
    };
    PlayOrderComparison {
        best,
        best_average: Some(first.1),
        worst,
        worst_average: Some(last.1),
        spread: Some(spread),
        signal,
    }
}

pub(super) fn momentum_signal(
    total: usize,
    target: usize,
    baseline: Option<f64>,
    delta: Option<f64>,
    inverse: bool,
) -> &'static str {
    if target == 0 {
        return "none";
    }
    let (Some(n), Some(k), Some(p), Some(difference)) =
        (count_as_f64(total), count_as_f64(target), baseline, delta)
    else {
        return "insufficient";
    };
    if target < 4 || target >= total {
        return "insufficient";
    }
    // Approximate the target as a subset of the player's matches. The finite-population
    // correction accounts for its overlap with the baseline. Require the two-sided
    // P90 distance and at least one outcome of separation from the expected count.
    let error = (p * (1.0 - p) * (n - k) / (k * (n - 1.0))).sqrt();
    let hint = target < MOMENTUM_OK_SAMPLE_SIZE;
    if difference.abs() + 1e-12 < (1.645 * error).max(k.recip()) {
        return if hint { "insufficient" } else { "none" };
    }
    match ((difference > 0.0) != inverse, hint) {
        (true, true) => "strength_hint",
        (false, true) => "risk_hint",
        (true, false) => "strength",
        (false, false) => "risk",
    }
}

pub(super) fn signal_intensity(signal: &str) -> &'static str {
    match signal {
        "strong_advantage" | "strong_disadvantage" => "high",
        "slight_advantage" | "slight_disadvantage" => "medium",
        "neutral" => "low",
        _ => "none",
    }
}

pub(super) fn relative_intensity(value: Option<f64>) -> &'static str {
    match value.map(f64::abs) {
        Some(value) if value >= 0.75 => "high",
        Some(value) if value >= 0.5 => "medium",
        Some(value) if value > 0.0 => "low",
        _ => "none",
    }
}

pub(super) fn change_direction(
    before: Option<f64>,
    after: f64,
    lower_is_better: bool,
) -> &'static str {
    before.map_or("first_observation", |before| {
        let delta = after - before;
        if delta.abs() < 1e-12 {
            "unchanged"
        } else if (delta < 0.0) == lower_is_better {
            "improved"
        } else {
            "declined"
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spread_uses_rank_sum_ticks_for_each_scope() {
        assert_eq!(rank_spread_signal(None, 50), "insufficient");
        assert_eq!(rank_spread_signal(Some(3.0), 2), "insufficient");
        for (n, small, visible, large) in [
            (20, 11, 15, 19),
            (30, 14, 18, 23),
            (40, 16, 21, 26),
            (49, 18, 24, 29),
            (50, 18, 24, 30),
            (276, 42, 56, 69),
        ] {
            for (sum, expected) in [
                (small - 1, "flat"),
                (small, "small"),
                (visible - 1, "small"),
                (visible, "visible"),
                (large - 1, "visible"),
                (large, "large"),
            ] {
                let spread = 2.0_f64 + f64::from(sum) / f64::from(n) - 2.0;
                assert_eq!(
                    rank_spread_signal(Some(spread), usize::try_from(n).unwrap_or_default()),
                    expected,
                    "{sum} / {n}"
                );
            }
        }
    }

    #[test]
    fn fair_coin_boundaries_are_symmetric_and_use_actual_win_counts() {
        assert_eq!(head_to_head_signal(0, 0), "no_target");
        assert_eq!(head_to_head_signal(2, 2), "reference");
        assert_eq!(head_to_head_signal(3, 3), "slight_advantage");
        assert_eq!(head_to_head_signal(50, 25), "neutral");
        // A shared cutoff is weak at the boundary, not for the entire tail.
        assert_eq!(head_to_head_signal(12, 9), "slight_advantage");
        assert_eq!(head_to_head_signal(12, 10), "strong_advantage");
        assert_eq!(head_to_head_signal(12, 2), "strong_disadvantage");
        // Exact two-sided binomial tails closest to 25% and 10%, respectively.
        for (n, slight, strong) in [
            (20, 13, 14),
            (30, 19, 20),
            (40, 24, 26),
            (49, 29, 31),
            (50, 30, 31),
            (100, 56, 59),
        ] {
            assert_eq!(head_to_head_signal(n, slight - 1), "neutral");
            assert_eq!(head_to_head_signal(n, slight), "slight_advantage");
            assert_eq!(head_to_head_signal(n, n - slight), "slight_disadvantage");
            assert_eq!(head_to_head_signal(n, strong - 1), "slight_advantage");
            assert_eq!(head_to_head_signal(n, strong), "strong_advantage");
            assert_eq!(head_to_head_signal(n, n - strong), "strong_disadvantage");
        }
        assert_eq!(head_to_head_signal(1_000_000, 500_001), "neutral");
        assert_eq!(head_to_head_signal(1_000_000, 501_000), "strong_advantage");
    }

    #[test]
    fn order_extremes_exclude_rare_orders_and_never_break_ties_by_position() {
        let compare =
            |rows: &[(i32, Option<f64>, usize)]| compare_play_orders(rows.iter().copied());
        assert_eq!(compare(&[(1, None, 0)]).signal, "no_target");
        let rare = (1, Some(1.0), 1);
        let normal = (2, Some(2.0), 10);
        let tied = (3, Some(2.0), 10);
        let worse = (4, Some(3.0), 10);
        let incomplete = compare(&[rare, normal]);
        assert_eq!(incomplete.signal, "insufficient");
        assert_eq!(incomplete.spread, None);
        let flat = compare(&[normal, tied]);
        assert_eq!(
            (flat.best, flat.worst, flat.spread),
            (None, None, Some(0.0))
        );
        assert_eq!(flat.signal, "flat");
        let partial = compare(&[rare, normal, tied, worse]);
        assert_eq!((partial.best, partial.worst), (None, Some(4)));
        assert_eq!(partial.signal, "visible");
        assert_eq!(
            (partial.best_average, partial.worst_average),
            (Some(2.0), Some(3.0))
        );
        assert_eq!(compare(&[normal, worse]).signal, "large");
        assert_eq!(compare(&[normal, (4, Some(2.5), 4)]).signal, "hint");
        // The standardized difference 2.248368... is just above the three-way P75.
        let close = compare(&[
            (1, Some(30.0 / 19.0), 19),
            (2, Some(67.0 / 32.0), 32),
            (3, Some(2.0), 3),
        ]);
        assert_eq!(close.signal, "visible");
    }

    #[test]
    fn switching_separates_insufficient_from_none_and_inverts_post_podium_risk() {
        for (k, delta, inverse, expected) in [
            (0, 0.0, false, "none"),
            (3, 0.5, false, "insufficient"),
            (4, 0.25, false, "insufficient"),
            (4, 0.50, false, "strength_hint"),
            (4, 0.50, true, "risk_hint"),
            (7, -0.5, true, "strength_hint"),
            (8, -0.25, false, "risk"),
            (8, 0.125, false, "none"),
            (8, -0.25, true, "strength"),
        ] {
            assert_eq!(
                momentum_signal(20, k, Some(0.5), Some(delta), inverse),
                expected,
                "{k} / {delta}"
            );
        }
        // With a low baseline the one-outcome minimum still blocks a small blip.
        assert_eq!(
            momentum_signal(100, 5, Some(0.01), Some(0.19), false),
            "insufficient"
        );
    }
}
