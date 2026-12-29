//! Shared selection for standard and head-to-head evidence.

#[derive(Clone, Copy)]
pub(crate) struct Observation<T> {
    pub(crate) row: T,
    pub(crate) index: usize,
    pub(crate) score: f64,
    pub(crate) distance: f64,
}

pub(crate) fn sort_by_score<T>(items: &mut [Observation<T>]) -> Option<()> {
    items.sort_unstable_by(|left, right| left.score.total_cmp(&right.score));
    let median = f64::midpoint(
        items.get(items.len().checked_sub(1)? / 2)?.score,
        items.get(items.len() / 2)?.score,
    );
    for item in items {
        item.distance = (item.score - median).abs();
    }
    Some(())
}

/// Sweep the two sorted groups once. For each higher value, only the closest eligible
/// lower value can improve the pair. Equal scores are evidence for neither direction.
pub(crate) fn closest_pair<T: Copy>(
    higher: &[Observation<T>],
    lower: &[Observation<T>],
) -> Option<(Observation<T>, Observation<T>)> {
    let mut remaining = lower.iter().copied().peekable();
    let mut closest = None::<Observation<T>>;
    higher
        .iter()
        .copied()
        .filter_map(|high| {
            while let Some(low) = remaining.next_if(|low| low.score < high.score) {
                if closest.is_none_or(|old| {
                    low.distance
                        .total_cmp(&old.distance)
                        .then_with(|| old.index.cmp(&low.index))
                        .is_lt()
                }) {
                    closest = Some(low);
                }
            }
            closest.map(|low| (high, low))
        })
        .min_by(|(a, b), (c, d)| {
            (a.distance + b.distance)
                .total_cmp(&(c.distance + d.distance))
                .then_with(|| c.index.min(d.index).cmp(&a.index.min(b.index)))
                .then_with(|| c.index.max(d.index).cmp(&a.index.max(b.index)))
        })
}
