use std::collections::BTreeMap;

use crate::model::PlayerMatchInput;

pub(super) type CompetitionRanks<'a> = BTreeMap<(&'a str, &'a str), Standing>;

/// The mean rank alone loses both the tie and the leader for a three-way tie.
/// Keep the two counts needed to derive every representation from the same game.
#[derive(Clone, Copy)]
pub(super) struct Standing {
    higher: u32,
    equal: u32,
}

impl Standing {
    pub(super) fn of(target: i32, values: impl Iterator<Item = i32>) -> Self {
        let mut standing = Self {
            higher: 0,
            equal: 0,
        };
        for value in values {
            match value.cmp(&target) {
                std::cmp::Ordering::Greater => standing.higher += 1,
                std::cmp::Ordering::Equal => standing.equal += 1,
                std::cmp::Ordering::Less => {}
            }
        }
        standing
    }

    pub(super) fn average(self) -> f64 {
        1.0 + f64::from(self.higher) + (f64::from(self.equal) - 1.0) / 2.0
    }

    pub(super) const fn is_top(self) -> bool {
        self.higher == 0
    }

    pub(super) const fn is_tied(self) -> bool {
        self.equal > 1
    }

    /// Only the four-row conversion matrix rounds a half rank to the next row.
    pub(super) const fn matrix_row(self) -> u32 {
        1 + self.higher + self.equal / 2
    }
}

/// Computes average competition rank for each player within each match.
///
/// Keys borrow stable identifiers from the input snapshot; callers therefore avoid allocating two
/// new `String`s for every lookup while the map cannot outlive its source player matches.
pub(super) fn calculate_by_match<'a>(
    player_matches: &[&'a PlayerMatchInput],
    metric_value: impl Fn(&PlayerMatchInput) -> i32,
) -> CompetitionRanks<'a> {
    let mut player_matches_by_match = BTreeMap::<&str, Vec<&PlayerMatchInput>>::new();
    for player_match in player_matches {
        player_matches_by_match
            .entry(&player_match.match_id)
            .or_default()
            .push(player_match);
    }

    let mut competition_ranks = BTreeMap::new();
    for player_matches_in_match in player_matches_by_match.into_values() {
        for player_match in &player_matches_in_match {
            let standing = Standing::of(
                metric_value(player_match),
                player_matches_in_match.iter().map(|row| metric_value(row)),
            );
            // The input validator bounds the whole title to 100,000 rows,
            // and an individual game to four.
            competition_ranks.insert(
                (
                    player_match.match_id.as_str(),
                    player_match.member_id.as_str(),
                ),
                standing,
            );
        }
    }
    competition_ranks
}

pub(super) fn rank_for(
    competition_ranks: &CompetitionRanks<'_>,
    player_match: &PlayerMatchInput,
) -> Option<f64> {
    standing_for(competition_ranks, player_match).map(Standing::average)
}

pub(super) fn standing_for(
    competition_ranks: &CompetitionRanks<'_>,
    player_match: &PlayerMatchInput,
) -> Option<Standing> {
    competition_ranks
        .get(&(
            player_match.match_id.as_str(),
            player_match.member_id.as_str(),
        ))
        .copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::IncidentCounts;

    fn player_match(member_id: &str, revenue: i32) -> PlayerMatchInput {
        PlayerMatchInput {
            match_id: String::from("match-1"),
            match_revision: 1,
            played_at: String::from("2026-08-10T00:00:00.000000Z"),
            held_event_id: String::from("event-1"),
            match_no_in_event: 1,
            season_master_id: String::from("season-1"),
            map_master_id: String::from("map-1"),
            owner_member_id: String::from("member-1"),
            member_id: String::from(member_id),
            play_order: 1,
            rank: 1,
            total_assets_man_yen: 0,
            revenue_man_yen: revenue,
            incidents: IncidentCounts::default(),
        }
    }

    #[test]
    fn ties_receive_the_average_competition_rank() {
        let player_matches = [
            player_match("a", 30),
            player_match("b", 20),
            player_match("c", 20),
            player_match("d", 10),
        ];
        let borrowed_matches = player_matches.iter().collect::<Vec<_>>();
        let competition_ranks = calculate_by_match(&borrowed_matches, |player_match| {
            player_match.revenue_man_yen
        });

        assert_eq!(
            player_matches
                .iter()
                .map(|player_match| rank_for(&competition_ranks, player_match))
                .collect::<Vec<_>>(),
            vec![Some(1.0), Some(2.5), Some(2.5), Some(4.0)]
        );
    }
}
