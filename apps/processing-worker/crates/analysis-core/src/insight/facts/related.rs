//! One predetermined context per primary metric. Count games, not stops.
//! Only the pooled frequency goes to the selector. The split stays local.
use super::{Condition, Metric, Record, Value, json};
use crate::compute::conditional_quality_status;

#[derive(Clone, Copy)]
enum Activity {
    Shop,
    CardStation,
    Arrival,
}

impl Activity {
    const fn occurred(self, row: &Record<'_>) -> bool {
        match self {
            Self::Shop => row.own.card_shop_count > 0,
            Self::CardStation => row.own.card_station_count > 0,
            Self::Arrival => row.own.destination_count > 0,
        }
    }

    const fn label(self) -> &'static str {
        match self {
            Self::Shop => "カード売り場に停車",
            Self::CardStation => "カード駅に停車",
            Self::Arrival => "目的地に到着",
        }
    }
}

pub(in crate::insight) struct Related {
    activity: Activity,
    question: &'static str,
    labels: [&'static str; 2],
    counts: [u32; 2],
    games: [u32; 2],
}

impl Related {
    pub(super) fn measure(
        metric: Metric,
        condition: Condition,
        opponent: bool,
        records: &[Record<'_>],
        counts: [u32; 2],
    ) -> Option<Self> {
        if conditional_quality_status(records.len()) != "ok" {
            return None;
        }
        let (activity, question) = match metric {
            Metric::Revenue => (
                Activity::Shop,
                "売り場に寄るなら、カード代を引いても狙う物件を買えますか？",
            ),
            Metric::Destination => (
                Activity::Shop,
                "売り場に寄っても、ほかの人より先に目的地に着けそうですか？",
            ),
            Metric::Shop => (
                Activity::CardStation,
                "カード駅に止まった後なら、売り場に寄らずに今の手札で狙う駅に届きますか？",
            ),
            Metric::Minus if matches!(condition, Condition::NoDestination | Condition::Arrival) => {
                return None;
            }
            Metric::Minus => (
                Activity::Arrival,
                "赤マスに止まる近道なら、目的地に先着できる見込みはありますか？",
            ),
        };
        let mut games = [0_u32; 2];
        for row in records {
            if activity.occurred(row) {
                if row.positive {
                    games[0] += 1;
                } else {
                    games[1] += 1;
                }
            }
        }
        if games == [0, 0] || games == counts {
            return None;
        }
        let labels = if opponent {
            ["相手より上位の", "相手より下位の"]
        } else if matches!(condition, Condition::Revenue) {
            ["優勝した", "優勝以外の"]
        } else {
            ["入賞した", "下位の"]
        };
        Some(Self {
            activity,
            question,
            labels,
            counts,
            games,
        })
    }

    pub(in crate::insight) fn input(&self) -> Value {
        let [a, b] = self.games;
        let [n, m] = self.counts;
        json!([
            self.activity.label(),
            u64::from(a) + u64::from(b),
            u64::from(n) + u64::from(m)
        ])
    }

    pub(in crate::insight) fn append(&self, observation: &mut String) {
        let [a, b] = self.games;
        let [n, m] = self.counts;
        let [first, second] = self.labels;
        let note = format!(
            "同じ条件で、自分が{}したのは{first}{n}戦中{a}戦、{second}{m}戦中{b}戦です。{}",
            self.activity.label(),
            self.question
        );
        if observation.len() + note.len() <= super::super::MAX_TEXT_BYTES {
            observation.push_str(&note);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Activity, Related};
    use crate::insight::MAX_TEXT_BYTES;

    #[test]
    fn append_the_whole_note_or_none_at_the_byte_limit() {
        let related = Related {
            activity: Activity::CardStation,
            question: "カード駅に止まった後なら、売り場に寄らずに今の手札で狙う駅に届きますか？",
            labels: ["相手より上位の", "相手より下位の"],
            counts: [u32::MAX; 2],
            games: [u32::MAX - 1; 2],
        };
        let mut note = String::new();
        related.append(&mut note);
        assert!(note.contains("4294967295戦中4294967294戦"));
        let mut exact = "a".repeat(MAX_TEXT_BYTES - note.len());
        let mut over = format!("{exact}a");
        related.append(&mut exact);
        assert_eq!(exact.len(), MAX_TEXT_BYTES);
        assert!(exact.ends_with(&note));
        related.append(&mut over);
        assert!(over.bytes().all(|b| b == b'a'));
    }
}
