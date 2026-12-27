use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use crate::{
    model::PlayerMatchInput,
    numeric::{ceil_i64, count_as_f64, exact_i64_as_f64, floor_i64},
    stats::{average, percentile_f64, percentile_i32, quality_status, rate},
};

use super::{grouping::MatchGroup, presentation::object};

pub(super) fn trends(
    players: &[String],
    player_matches_by_member: &BTreeMap<String, Vec<&PlayerMatchInput>>,
) -> Vec<Value> {
    TrendKind::ALL
        .into_iter()
        .flat_map(|kind| {
            players.iter().map(move |member_id| {
                let rows = player_matches_by_member.get(member_id).map_or(&[][..], Vec::as_slice);
                let mut accumulator = TrendAccumulator::new(kind);
                let points = rows
                    .iter()
                    .enumerate()
                    .map(|(index, row)| {
                        let value = accumulator.push(row);
                        json!({
                            "itemId": format!("trend:{}:{}:{}", kind.wire(), member_id, row.match_id),
                            "index": index + 1,
                            "matchId": row.match_id,
                            "playedAt": row.played_at,
                            "value": value,
                        })
                    })
                    .collect::<Vec<_>>();
                object([("kind", kind.wire().into()), ("memberId", member_id.as_str().into()), ("points", points.into())])
            })
        })
        .collect()
}

#[derive(Clone, Copy)]
enum TrendKind {
    RankAverage,
    RankStandardDeviation,
    PodiumRate,
    LowerHalfRate,
    GinjiCount,
}

impl TrendKind {
    const ALL: [Self; 5] = [
        Self::RankAverage,
        Self::RankStandardDeviation,
        Self::PodiumRate,
        Self::LowerHalfRate,
        Self::GinjiCount,
    ];

    const fn wire(self) -> &'static str {
        match self {
            Self::RankAverage => "rank_cumulative_average",
            Self::RankStandardDeviation => "rank_cumulative_standard_deviation",
            Self::PodiumRate => "podium_cumulative_rate",
            Self::LowerHalfRate => "lower_half_cumulative_rate",
            Self::GinjiCount => "ginji_cumulative_count",
        }
    }
}

enum TrendAccumulator {
    RankAverage { total: f64, count: usize },
    RankStandardDeviation(RunningPopulationStdDev),
    PodiumRate { matches: usize, podiums: usize },
    LowerHalfRate { matches: usize, lower_halves: usize },
    GinjiCount(f64),
}

impl TrendAccumulator {
    fn new(kind: TrendKind) -> Self {
        match kind {
            TrendKind::RankAverage => Self::RankAverage {
                total: 0.0,
                count: 0,
            },
            TrendKind::RankStandardDeviation => {
                Self::RankStandardDeviation(RunningPopulationStdDev::default())
            }
            TrendKind::PodiumRate => Self::PodiumRate {
                matches: 0,
                podiums: 0,
            },
            TrendKind::LowerHalfRate => Self::LowerHalfRate {
                matches: 0,
                lower_halves: 0,
            },
            TrendKind::GinjiCount => Self::GinjiCount(0.0),
        }
    }

    fn push(&mut self, row: &PlayerMatchInput) -> f64 {
        match self {
            Self::RankAverage { total, count } => {
                *total += f64::from(row.rank);
                *count = count.saturating_add(1);
                count_as_f64(*count).map_or(0.0, |count| *total / count)
            }
            Self::RankStandardDeviation(standard_deviation) => {
                standard_deviation.push(f64::from(row.rank))
            }
            Self::PodiumRate { matches, podiums } => {
                *matches = matches.saturating_add(1);
                *podiums = podiums.saturating_add(usize::from(row.rank <= 2));
                rate(*podiums, *matches).unwrap_or(0.0)
            }
            Self::LowerHalfRate {
                matches,
                lower_halves,
            } => {
                *matches = matches.saturating_add(1);
                *lower_halves = lower_halves.saturating_add(usize::from(row.rank >= 3));
                rate(*lower_halves, *matches).unwrap_or(0.0)
            }
            Self::GinjiCount(total) => {
                *total += f64::from(row.incidents.suri_no_ginji);
                *total
            }
        }
    }
}

/// Incremental population standard deviation using constant memory.
///
/// The previous implementation retained every rank and recomputed the mean
/// and squared deviations for every point.  Besides making a long trend
/// quadratic in work and linear in memory, that operation order amplified
/// cancellation when ranks were accumulated over large inputs.  Welford's
/// recurrence keeps the same population-statistic definition while making
/// each observation O(1).  The small floating-point operation-order change is
/// intentional and covered by the algorithm-version change at the worker
/// boundary.
#[derive(Clone, Copy, Default)]
struct RunningPopulationStdDev {
    count: usize,
    mean: f64,
    sum_squared_deviations: f64,
}

impl RunningPopulationStdDev {
    fn push(&mut self, value: f64) -> f64 {
        let Some(next_count) = self.count.checked_add(1) else {
            return 0.0;
        };
        let Some(count) = count_as_f64(next_count) else {
            return 0.0;
        };
        let delta = value - self.mean;
        self.mean += delta / count;
        let corrected_delta = value - self.mean;
        self.sum_squared_deviations = delta.mul_add(corrected_delta, self.sum_squared_deviations);
        self.count = next_count;
        (self.sum_squared_deviations.max(0.0) / count).sqrt()
    }
}

pub(super) fn asset_histogram(
    rows: &[&PlayerMatchInput],
    players: &[String],
    value: impl Fn(&PlayerMatchInput) -> i32 + Copy,
) -> Value {
    const SINGLE_SIDE_BIN_COUNT: i64 = 6;
    const MIXED_NONPOSITIVE_BIN_COUNT: i64 = 2;
    const MIXED_POSITIVE_BIN_COUNT: i64 = 5;

    let all_values = rows.iter().map(|row| value(row)).collect::<Vec<_>>();
    if all_values.is_empty() {
        return json!({ "bins": [], "series": [] });
    }
    let nonpositive_values = all_values
        .iter()
        .copied()
        .filter(|candidate| *candidate <= 0)
        .collect::<Vec<_>>();
    let positive_values = all_values
        .iter()
        .copied()
        .filter(|candidate| *candidate > 0)
        .collect::<Vec<_>>();
    let (nonpositive_bin_count, positive_bin_count) =
        match (nonpositive_values.is_empty(), positive_values.is_empty()) {
            (false, false) => (MIXED_NONPOSITIVE_BIN_COUNT, MIXED_POSITIVE_BIN_COUNT),
            (false, true) => (SINGLE_SIDE_BIN_COUNT, 0),
            (true, false) => (0, SINGLE_SIDE_BIN_COUNT),
            (true, true) => return json!({ "bins": [], "series": [] }),
        };
    let mut bins = partition_histogram_bins(&nonpositive_values, nonpositive_bin_count, Some(1))
        .unwrap_or_default();
    bins.extend(
        partition_histogram_bins(&positive_values, positive_bin_count, None).unwrap_or_default(),
    );
    histogram_json(rows, players, value, &bins)
}

pub(super) fn revenue_histogram(
    rows: &[&PlayerMatchInput],
    players: &[String],
    value: impl Fn(&PlayerMatchInput) -> i32 + Copy,
) -> Value {
    let all_values = rows.iter().map(|row| value(row)).collect::<Vec<_>>();
    if all_values.is_empty() {
        return json!({ "bins": [], "series": [] });
    }
    let values_for_boundaries = all_values
        .iter()
        .copied()
        .filter(|candidate| *candidate != 0)
        .collect::<Vec<_>>();
    let Some(base_bins) = fixed_histogram_bins(&values_for_boundaries) else {
        if all_values.contains(&0) {
            return histogram_json(rows, players, value, &[HistogramBin::zero()]);
        }
        return json!({ "bins": [], "series": [] });
    };
    let bins = if all_values.contains(&0) {
        bins_with_isolated_zero(base_bins, &values_for_boundaries)
    } else {
        base_bins
    };
    histogram_json(rows, players, value, &bins)
}

fn fixed_histogram_bins(values: &[i32]) -> Option<Vec<HistogramBin>> {
    const BIN_COUNT: i64 = 6;
    let lower = percentile_i32(values, 0.05).and_then(floor_i64)?;
    let upper = percentile_i32(values, 0.95).and_then(ceil_i64)?;
    let width = ((upper - lower).max(1) + 5) / 6;
    let bins = (0..BIN_COUNT)
        .map(|index| {
            let from = lower + index * width;
            HistogramBin {
                lower_inclusive: from,
                upper_exclusive: (index < BIN_COUNT - 1).then_some(from + width),
            }
        })
        .collect();
    Some(bins)
}

fn partition_histogram_bins(
    values: &[i32],
    maximum_bin_count: i64,
    final_upper_exclusive: Option<i64>,
) -> Option<Vec<HistogramBin>> {
    if values.is_empty() || maximum_bin_count <= 0 {
        return None;
    }
    let minimum = values.iter().min().copied().map(i64::from)?;
    let lower = percentile_i32(values, 0.05).and_then(floor_i64)?;
    let upper = percentile_i32(values, 0.95).and_then(ceil_i64)?;
    let span = (upper - lower).max(0);
    let bin_count = maximum_bin_count.min(span.checked_add(1)?).max(1);
    let bins = (0..bin_count)
        .map(|index| {
            let lower_inclusive = if index == 0 {
                minimum
            } else {
                histogram_cut(lower, span, index, bin_count)
            };
            let upper_exclusive = if index == bin_count - 1 {
                final_upper_exclusive
            } else {
                Some(histogram_cut(lower, span, index + 1, bin_count))
            };
            HistogramBin {
                lower_inclusive,
                upper_exclusive,
            }
        })
        .collect();
    Some(bins)
}

const fn histogram_cut(lower: i64, span: i64, index: i64, bin_count: i64) -> i64 {
    lower + (span * index + bin_count - 1) / bin_count
}

fn bins_with_isolated_zero(bins: Vec<HistogramBin>, nonzero_values: &[i32]) -> Vec<HistogramBin> {
    let has_negative = nonzero_values.iter().any(|candidate| *candidate < 0);
    let has_positive = nonzero_values.iter().any(|candidate| *candidate > 0);
    let mut negative = Vec::with_capacity(bins.len());
    let mut positive = Vec::with_capacity(bins.len());
    for bin in bins {
        if bin.upper_exclusive.is_some_and(|upper| upper <= 0) {
            negative.push(bin);
        } else if bin.lower_inclusive >= 1 {
            positive.push(bin);
        } else {
            if has_negative && bin.lower_inclusive < 0 {
                negative.push(HistogramBin {
                    lower_inclusive: bin.lower_inclusive,
                    upper_exclusive: Some(0),
                });
            }
            if has_positive && bin.upper_exclusive.is_none_or(|upper| upper > 1) {
                positive.push(HistogramBin {
                    lower_inclusive: 1,
                    upper_exclusive: bin.upper_exclusive,
                });
            }
        }
    }
    negative.push(HistogramBin::zero());
    negative.extend(positive);
    negative
}

fn histogram_json(
    rows: &[&PlayerMatchInput],
    players: &[String],
    value: impl Fn(&PlayerMatchInput) -> i32 + Copy,
    bins: &[HistogramBin],
) -> Value {
    let bin_rows = bins
        .iter()
        .enumerate()
        .map(|(index, bin)| {
            json!({
                "index": index,
                "lowerInclusive": bin.lower_inclusive,
                "upperExclusive": bin.upper_exclusive,
                "label": bin.label(),
            })
        })
        .collect::<Vec<_>>();
    let series = players
        .iter()
        .map(|member_id| {
            let player_values = rows
                .iter()
                .filter(|row| row.member_id == *member_id)
                .map(|row| value(row))
                .collect::<Vec<_>>();
            let counts = bins
                .iter()
                .map(|bin| {
                    player_values
                        .iter()
                        .filter(|candidate| bin.contains(i64::from(**candidate)))
                        .count()
                })
                .collect::<Vec<_>>();
            json!({ "memberId": member_id, "counts": counts })
        })
        .collect::<Vec<_>>();
    json!({ "bins": bin_rows, "series": series })
}

#[derive(Clone, Copy)]
struct HistogramBin {
    lower_inclusive: i64,
    upper_exclusive: Option<i64>,
}

impl HistogramBin {
    const fn zero() -> Self {
        Self {
            lower_inclusive: 0,
            upper_exclusive: Some(1),
        }
    }

    fn contains(self, candidate: i64) -> bool {
        candidate >= self.lower_inclusive
            && self.upper_exclusive.is_none_or(|upper| candidate < upper)
    }

    fn label(self) -> String {
        self.upper_exclusive.map_or_else(
            || format!("{}以上", self.lower_inclusive),
            |upper| format!("{}〜{}", self.lower_inclusive, upper - 1),
        )
    }
}

pub(super) fn match_digest(groups: &[MatchGroup<'_>]) -> Value {
    let all = timeline_rows(groups);
    let start = all.len().saturating_sub(8);
    let recent = all.get(start..).unwrap_or_default().to_vec();
    let mut flag_counts = BTreeMap::<String, usize>::new();
    for row in &all {
        if let Some(flags) = row.get("flags").and_then(Value::as_array) {
            for flag in flags.iter().filter_map(Value::as_str) {
                *flag_counts.entry(String::from(flag)).or_default() += 1;
            }
        }
    }
    json!({
        "totalCount": all.len(),
        "shownCount": recent.len(),
        "hiddenCount": all.len().saturating_sub(recent.len()),
        "flagCounts": flag_counts,
        "recent": recent,
    })
}

/// Relative asset-gap cut points for close finishes and blowouts.
///
/// A close finish has a first-to-second gap within the lowest quarter of the reference matches,
/// and a blowout has a first-to-last gap within the highest quarter. Fewer than three reference
/// matches produce no relative cut point.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct AssetGapThresholds {
    close_finish: Option<f64>,
    asset_blowout: Option<f64>,
}

impl AssetGapThresholds {
    pub(super) fn new(groups: &[MatchGroup<'_>]) -> Self {
        if groups.len() < 3 {
            return Self::default();
        }
        let gaps = groups
            .iter()
            .filter_map(|group| {
                let winner = group.player_matches.iter().find(|row| row.rank == 1)?;
                let second = group.player_matches.iter().find(|row| row.rank == 2)?;
                let last = group.player_matches.iter().find(|row| row.rank == 4)?;
                Some((
                    i64::from(winner.total_assets_man_yen) - i64::from(second.total_assets_man_yen),
                    i64::from(winner.total_assets_man_yen) - i64::from(last.total_assets_man_yen),
                ))
            })
            .collect::<Vec<_>>();
        Self {
            close_finish: percentile_f64(
                &gaps
                    .iter()
                    .filter_map(|value| exact_i64_as_f64(value.0))
                    .collect::<Vec<_>>(),
                0.25,
            ),
            asset_blowout: percentile_f64(
                &gaps
                    .iter()
                    .filter_map(|value| exact_i64_as_f64(value.1))
                    .collect::<Vec<_>>(),
                0.75,
            ),
        }
    }

    pub(super) fn is_close_finish(self, first_to_second: i64) -> bool {
        self.close_finish.is_some_and(|threshold| {
            exact_i64_as_f64(first_to_second).is_some_and(|value| value <= threshold)
        })
    }

    pub(super) fn is_asset_blowout(self, first_to_last: i64) -> bool {
        self.asset_blowout.is_some_and(|threshold| {
            exact_i64_as_f64(first_to_last).is_some_and(|value| value >= threshold)
        })
    }
}

fn timeline_rows(groups: &[MatchGroup<'_>]) -> Vec<Value> {
    let gap_thresholds = AssetGapThresholds::new(groups);
    groups
        .iter()
        .enumerate()
        .map(|(index, group)| {
            let winner = group.player_matches.iter().find(|row| row.rank == 1);
            let second = group.player_matches.iter().find(|row| row.rank == 2);
            let last = group.player_matches.iter().find(|row| row.rank == 4);
            let max_revenue = group
                .player_matches
                .iter()
                .map(|row| row.revenue_man_yen)
                .max();
            let revenue_leaders = max_revenue.map_or_else(Vec::new, |maximum| {
                group
                    .player_matches
                    .iter()
                    .filter(|row| row.revenue_man_yen == maximum)
                    .map(|row| row.member_id.clone())
                    .collect::<Vec<_>>()
            });
            let first_second = winner.zip(second).map(|(left, right)| {
                i64::from(left.total_assets_man_yen) - i64::from(right.total_assets_man_yen)
            });
            let first_last = winner.zip(last).map(|(left, right)| {
                i64::from(left.total_assets_man_yen) - i64::from(right.total_assets_man_yen)
            });
            let ginji = group
                .player_matches
                .iter()
                .map(|row| i64::from(row.incidents.suri_no_ginji))
                .sum::<i64>();
            let mut flags = Vec::new();
            if winner.is_some_and(|row| revenue_leaders.iter().any(|id| id != &row.member_id)) {
                flags.push("revenue_top_no_win");
            }
            if ginji >= 2 {
                flags.push("ginji_storm");
            }
            if first_second.is_some_and(|gap| gap_thresholds.is_close_finish(gap)) {
                flags.push("close_finish");
            }
            if first_last.is_some_and(|gap| gap_thresholds.is_asset_blowout(gap)) {
                flags.push("asset_blowout");
            }
            json!({
                "itemId": format!("match:{}", group.match_id),
                "matchIndex": index + 1,
                "matchId": group.match_id,
                "playedAt": group.played_at,
                "heldEventId": group.held_event_id,
                "matchNoInEvent": group.match_no_in_event,
                "assetGapFirstToSecond": first_second,
                "assetGapFirstToLast": first_last,
                "totalGinjiCount": ginji,
                "revenueTopMemberIds": revenue_leaders,
                "winnerMemberId": winner.map(|row| &row.member_id),
                "flags": flags,
                "qualityStatus": quality_status(groups.len()),
            })
        })
        .collect()
}

pub(super) fn match_no_in_event(players: &[String], rows: &[&PlayerMatchInput]) -> Value {
    let numbers = rows
        .iter()
        .map(|row| row.match_no_in_event)
        .collect::<BTreeSet<_>>();
    let entries = numbers
        .iter()
        .map(|number| {
            let player_rows = players
                .iter()
                .map(|member_id| {
                    let target = || {
                        rows.iter().filter(|row| {
                            row.member_id == *member_id && row.match_no_in_event == *number
                        })
                    };
                    let target_count = target().count();
                    json!({
                        "memberId": member_id,
                        "targetCount": target_count,
                        "averageRank": average(target().map(|row| f64::from(row.rank))),
                        "podiumRate": rate(target().filter(|row| row.rank <= 2).count(), target_count),
                        "qualityStatus": quality_status(target_count),
                    })
                })
                .collect::<Vec<_>>();
            json!({
                "matchNoInEvent": number,
                "category": if *number <= 4 { "regular" } else { "additional" },
                "players": player_rows,
            })
        })
        .collect::<Vec<_>>();
    json!({ "entries": entries })
}

#[cfg(test)]
mod tests {
    use super::RunningPopulationStdDev;

    #[test]
    fn running_population_standard_deviation_matches_reference_values() {
        let mut accumulator = RunningPopulationStdDev::default();
        let values = [1.0, 2.0, 3.0, 4.0];

        let actual = values
            .into_iter()
            .map(|value| accumulator.push(value))
            .last()
            .unwrap_or(0.0);

        assert!((actual - 1.118_033_988_749_895).abs() < 1.0e-15);
    }

    #[test]
    fn running_population_standard_deviation_handles_large_offset_values() {
        let mut accumulator = RunningPopulationStdDev::default();
        let values = [1.0e12 + 1.0, 1.0e12 + 2.0, 1.0e12 + 3.0];

        let actual = values
            .into_iter()
            .map(|value| accumulator.push(value))
            .last()
            .unwrap_or(0.0);

        assert!((actual - 0.816_496_580_927_726).abs() < 1.0e-9);
    }
}
