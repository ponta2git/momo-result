//! Apply the frozen condition before splitting by result. In particular, the
//! previous result belongs to the scope, not to the filtered subsequence.
use super::{BAD, MatchContext, Player, Result};
use crate::stats::percentile_i32;

#[derive(Clone, Copy)]
pub(in crate::insight) enum Condition {
    All,
    Revenue,
    NoDestination,
    LowAssets(f64),
    Order(Option<u8>),
    Ginji,
    AfterLoss,
    Arrival,
    Accident,
}

impl Condition {
    pub(in crate::insight) fn freeze(
        id: &str,
        contexts: &[MatchContext],
        subject: &str,
        worst_order: Option<u8>,
    ) -> Result<Self> {
        Ok(match id {
            "H1" => Self::Revenue,
            "H2" | "N-S" => Self::NoDestination,
            "H3" => {
                let assets = contexts
                    .iter()
                    .map(|game| game.player(subject).map(|p| p.total_assets_man_yen))
                    .collect::<Result<Vec<_>>>()?;
                Self::LowAssets(percentile_i32(&assets, 0.25).ok_or(BAD)?)
            }
            "H4" => Self::Order(worst_order),
            "H5" => Self::Ginji,
            "H6" => Self::AfterLoss,
            "H7" => Self::Arrival,
            "H8" => Self::Accident,
            _ => Self::All,
        })
    }

    pub(in crate::insight) const fn threshold(self) -> Option<f64> {
        if let Self::LowAssets(limit) = self {
            Some(limit)
        } else {
            None
        }
    }

    pub(in crate::insight) fn includes(self, player: &Player, previous_rank: Option<u8>) -> bool {
        match self {
            Self::All => true,
            Self::Revenue => player.revenue_rank <= 1.5,
            Self::NoDestination => player.destination_count == 0,
            Self::LowAssets(limit) => f64::from(player.total_assets_man_yen) <= limit,
            Self::Order(order) => Some(player.play_order) == order,
            Self::Ginji => player.ginji_count > 0,
            Self::AfterLoss => previous_rank.is_some_and(|rank| rank > 2),
            Self::Arrival => player.destination_count > 0,
            Self::Accident => player.ginji_count > 0 || player.minus_station_count > 0,
        }
    }

    pub(super) fn records<'a>(
        self,
        games: &'a [MatchContext],
        subject: &str,
        opponent: Option<&str>,
        mut previous: Option<u8>,
    ) -> Result<Vec<Record<'a>>> {
        let mut records = Vec::new();
        for game in games {
            let own = game.player(subject)?;
            if self.includes(own, previous) {
                let other = opponent.map(|id| game.player(id)).transpose()?;
                let positive = other.map_or_else(
                    || {
                        if matches!(self, Self::Revenue) {
                            own.rank == 1
                        } else {
                            own.rank <= 2
                        }
                    },
                    |p| own.rank < p.rank,
                );
                records.push(Record {
                    game,
                    own,
                    other,
                    positive,
                });
            }
            previous = Some(own.rank);
        }
        Ok(records)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Record<'a> {
    pub(super) game: &'a MatchContext,
    pub(super) own: &'a Player,
    pub(super) other: Option<&'a Player>,
    pub(super) positive: bool,
}
