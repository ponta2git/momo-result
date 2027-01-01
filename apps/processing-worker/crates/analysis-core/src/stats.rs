use std::borrow::Borrow;

use crate::numeric::{ceil_usize, count_as_f64, exact_i64_as_f64, floor_usize};

pub(super) const MINIMUM_OK_SAMPLE_SIZE: usize = 3;
pub(super) const MOMENTUM_OK_SAMPLE_SIZE: usize = 8;
pub(super) const MATURE_SAMPLE_SIZE: usize = 50;

#[must_use]
pub(super) fn average<I, T>(values: I) -> Option<f64>
where
    I: IntoIterator<Item = T>,
    T: Borrow<f64>,
{
    let (total, count) = values
        .into_iter()
        .try_fold((0.0_f64, 0_usize), |(total, count), value| {
            Some((total + value.borrow(), count.checked_add(1)?))
        })?;
    let count = count_as_f64(count)?;
    (count > 0.0).then_some(total / count)
}

#[must_use]
pub(super) fn median_i32(values: &[i32]) -> Option<f64> {
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    if sorted.is_empty() {
        None
    } else if sorted.len() % 2 == 1 {
        sorted.get(sorted.len() / 2).copied().map(f64::from)
    } else {
        let upper = sorted.len() / 2;
        let lower_value = sorted.get(upper.checked_sub(1)?)?;
        let upper_value = sorted.get(upper)?;
        Some(f64::midpoint(
            f64::from(*lower_value),
            f64::from(*upper_value),
        ))
    }
}

#[must_use]
pub(super) fn median_f64(values: &[f64]) -> Option<f64> {
    percentile_f64(values, 0.5)
}

/// Linear interpolation for whole percentiles. Keep the rank and weighted sum exact
/// so an integer boundary can be scored inclusively without a tolerance.
#[must_use]
pub(super) fn percentile_i32(values: &[i32], percentile: u8) -> Option<f64> {
    if percentile > 100 {
        return None;
    }
    let rank = values
        .len()
        .checked_sub(1)?
        .checked_mul(usize::from(percentile))?;
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    let lower = i64::from(*sorted.get(rank / 100)?);
    let upper = i64::from(*sorted.get(rank.div_ceil(100))?);
    let weight = i64::try_from(rank % 100).ok()?;
    // Even the extreme i32 values weighted by 100 fit exactly in a binary64.
    let numerator = lower * (100 - weight) + upper * weight;
    Some(exact_i64_as_f64(numerator)? / 100.0)
}

#[must_use]
#[expect(
    clippy::suboptimal_flops,
    reason = "series-analysis checksums bind the existing interpolation operation order"
)]
pub(super) fn percentile_f64(values: &[f64], probability: f64) -> Option<f64> {
    let mut sorted = values
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect::<Vec<_>>();
    sorted.sort_by(f64::total_cmp);
    if sorted.is_empty() {
        return None;
    }
    let rank = probability.clamp(0.0, 1.0) * count_as_f64(sorted.len().checked_sub(1)?)?;
    let lower = floor_usize(rank)?;
    let upper = ceil_usize(rank)?;
    let lower_value = *sorted.get(lower)?;
    let upper_value = *sorted.get(upper)?;
    let weight = rank - count_as_f64(lower)?;
    Some(lower_value + (upper_value - lower_value) * weight)
}

#[must_use]
pub(super) fn population_stddev(values: &[f64]) -> Option<f64> {
    let count = count_as_f64(values.len())?;
    average(values).map(|mean| {
        (values
            .iter()
            .map(|value| (value - mean).powi(2))
            .sum::<f64>()
            / count)
            .sqrt()
    })
}

#[must_use]
pub(super) fn rate(count: usize, denominator: usize) -> Option<f64> {
    let numerator = count_as_f64(count)?;
    let denominator = count_as_f64(denominator)?;
    (denominator > 0.0).then(|| numerator / denominator)
}

#[must_use]
pub(super) const fn quality_status(target_count: usize) -> &'static str {
    if target_count == 0 {
        "no_target"
    } else if target_count < MINIMUM_OK_SAMPLE_SIZE {
        "reference"
    } else {
        "ok"
    }
}

#[must_use]
pub(super) const fn momentum_status(target_count: usize) -> &'static str {
    if target_count == 0 {
        "no_target"
    } else if target_count < MOMENTUM_OK_SAMPLE_SIZE {
        "reference"
    } else {
        "ok"
    }
}

#[must_use]
pub(super) const fn sample_maturity(target_count: usize) -> &'static str {
    if target_count >= MATURE_SAMPLE_SIZE {
        "mature"
    } else {
        "early"
    }
}

/// Counts all cross-group comparisons in the chosen direction. Ties stay in the denominator.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PairCounts {
    pub(crate) total: u64,
    pub(crate) favorable: u64,
    pub(crate) tied: u64,
    pub(crate) unfavorable: u64,
}

impl PairCounts {
    pub(crate) fn delta(self) -> Option<f64> {
        if self.total == 0 {
            return None;
        }
        let favorable = i64::try_from(self.favorable).ok()?;
        let unfavorable = i64::try_from(self.unfavorable).ok()?;
        Some(
            exact_i64_as_f64(favorable - unfavorable)?
                / exact_i64_as_f64(i64::try_from(self.total).ok()?)?,
        )
    }
}

/// Count both strict directions using the same sorted sample as Cliff's delta.
/// Unordered comparisons (NaN in statistical tests) stay neutral, as before.
pub(super) fn pair_counts(left: &[f64], right: &[f64]) -> Option<PairCounts> {
    let total = u64::try_from(left.len())
        .ok()?
        .checked_mul(u64::try_from(right.len()).ok()?)?;
    if total == 0 {
        return Some(PairCounts::default());
    }
    let mut sorted_right = right
        .iter()
        .copied()
        .filter(|value| !value.is_nan())
        .collect::<Vec<_>>();
    sorted_right.sort_by(f64::total_cmp);
    let mut favorable = 0_u64;
    let mut unfavorable = 0_u64;
    for a in left {
        if a.is_nan() {
            continue;
        }
        let lower = sorted_right.partition_point(|value| value < a);
        let upper = sorted_right.partition_point(|value| value <= a);
        // These disjoint counts sum to at most the checked product.
        favorable += u64::try_from(lower).ok()?;
        unfavorable += u64::try_from(sorted_right.len() - upper).ok()?;
    }
    Some(PairCounts {
        total,
        favorable,
        tied: total - favorable - unfavorable,
        unfavorable,
    })
}

#[must_use]
pub(super) fn cliffs_delta(left: &[f64], right: &[f64]) -> f64 {
    pair_counts(left, right)
        .and_then(PairCounts::delta)
        .unwrap_or_default()
}

#[must_use]
pub(super) fn round(value: f64, digits: i32) -> f64 {
    if value == 0.0 {
        return 0.0;
    }
    let factor = 10_f64.powi(digits);
    (value * factor).round() / factor
}

#[cfg(test)]
mod tests {
    use proptest::{collection::vec, prop_assert, proptest, strategy::Strategy};

    use super::*;

    fn reference_cliffs_delta(left: &[f64], right: &[f64]) -> f64 {
        let score = left
            .iter()
            .flat_map(|a| right.iter().map(move |b| (a, b)))
            .map(|(a, b)| {
                if a > b {
                    1.0
                } else if a < b {
                    -1.0
                } else {
                    0.0
                }
            })
            .sum::<f64>();
        score / count_as_f64(left.len().saturating_mul(right.len())).unwrap_or(1.0)
    }

    #[test]
    fn cliffs_delta_matches_pairwise_reference_for_ties_and_non_finite_values() {
        let cases = [
            (vec![1.0, 2.0, 2.0, 4.0], vec![0.0, 2.0, 3.0]),
            (vec![f64::NAN, 1.0], vec![f64::NAN, 0.0]),
            (vec![f64::NEG_INFINITY, 0.0], vec![0.0, f64::INFINITY]),
        ];
        for (left, right) in cases {
            let actual = cliffs_delta(&left, &right);
            let expected = reference_cliffs_delta(&left, &right);
            assert!((actual - expected).abs() < f64::EPSILON);
        }
    }

    #[test]
    fn counts_exceed_the_single_group_bound_and_keep_ties_in_the_denominator() {
        let half = crate::model::MAXIMUM_PLAYER_MATCH_ROWS / 8;
        let high = vec![1.0; half];
        let low = vec![0.0; half];
        let all = u64::try_from(half).unwrap_or_default().pow(2);
        assert!(all > 1_000_000);
        assert_eq!(
            pair_counts(&high, &low),
            Some(PairCounts {
                total: all,
                favorable: all,
                tied: 0,
                unfavorable: 0
            })
        );
        assert_eq!(
            pair_counts(&low, &high),
            Some(PairCounts {
                total: all,
                favorable: 0,
                tied: 0,
                unfavorable: all
            })
        );
        assert_eq!(
            pair_counts(&high, &high),
            Some(PairCounts {
                total: all,
                favorable: 0,
                tied: all,
                unfavorable: 0
            })
        );
        assert_eq!(pair_counts(&[], &low).and_then(PairCounts::delta), None);
    }

    #[test]
    fn cliffs_delta_is_zero_when_either_sample_is_empty() {
        assert!(cliffs_delta(&[], &[1.0]).abs() < f64::EPSILON);
        assert!(cliffs_delta(&[1.0], &[]).abs() < f64::EPSILON);
    }

    fn nonempty_sample() -> impl Strategy<Value = Vec<f64>> {
        // A narrow range exercises ties. The reference requires nonempty samples.
        vec((-8_i32..=8).prop_map(f64::from), 1..=16)
    }

    proptest! {
        #![proptest_config(crate::property_config())]

        #[test]
        fn cliffs_delta_matches_all_pairs(left in nonempty_sample(), right in nonempty_sample()) {
            let actual = cliffs_delta(&left, &right);
            let expected = reference_cliffs_delta(&left, &right);
            prop_assert!((actual - expected).abs() < f64::EPSILON, "{actual} != {expected}");
            let mut reference = PairCounts::default();
            for a in &left {
                for b in &right {
                    reference.total += 1;
                    match a.total_cmp(b) {
                        std::cmp::Ordering::Greater => reference.favorable += 1,
                        std::cmp::Ordering::Equal => reference.tied += 1,
                        std::cmp::Ordering::Less => reference.unfavorable += 1,
                    }
                }
            }
            proptest::prop_assert_eq!(pair_counts(&left, &right), Some(reference));
        }
    }

    #[test]
    fn percentile_uses_linear_interpolation() {
        assert_eq!(percentile_i32(&[0, 10, 20, 30], 25), Some(7.5));
        let extremes = [i32::MAX, i32::MIN];
        assert_eq!(percentile_i32(&extremes, 0), Some(f64::from(i32::MIN)));
        assert_eq!(percentile_i32(&extremes, 50), Some(-0.5));
        assert_eq!(percentile_i32(&extremes, 100), Some(f64::from(i32::MAX)));
        assert_eq!(percentile_i32(&extremes, 101), None);
        assert_eq!(percentile_i32(&[], 90), None);
        assert_eq!(
            percentile_i32(&[-110, -10, -10, -10, -10, -10, -10, -10], 10),
            Some(-40.0)
        );
        assert_eq!(median_i32(&[4, 1, 3, 2]), Some(2.5));
    }

    #[test]
    fn denominator_and_sample_status_boundaries_are_explicit() {
        assert_eq!(rate(1, 0), None);
        assert_eq!(quality_status(0), "no_target");
        assert_eq!(quality_status(MINIMUM_OK_SAMPLE_SIZE - 1), "reference");
        assert_eq!(quality_status(MINIMUM_OK_SAMPLE_SIZE), "ok");
        assert_eq!(momentum_status(0), "no_target");
        assert_eq!(momentum_status(MOMENTUM_OK_SAMPLE_SIZE - 1), "reference");
        assert_eq!(momentum_status(MOMENTUM_OK_SAMPLE_SIZE), "ok");
        assert_eq!(sample_maturity(MATURE_SAMPLE_SIZE - 1), "early");
        assert_eq!(sample_maturity(MATURE_SAMPLE_SIZE), "mature");
    }
}
