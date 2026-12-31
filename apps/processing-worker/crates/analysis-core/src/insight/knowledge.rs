//! Decide what the player can do before asking the selector. Multiple
//! decisions may use one contrast. Identical tactical material is sent once
//! even when several opponents support it.
mod revenue;
mod route;
mod shop;

use super::{EvidenceUse, Metric, PrepareError, Prepared, Rules, Source};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Move {
    pub(super) when: &'static str,
    pub(super) goal: &'static str,
    pub(super) choose: &'static str,
    pub(super) benefit: &'static str,
    pub(super) concession: &'static str,
    pub(super) watch: &'static str,
    pub(super) switch: &'static str,
}

// Exclusivity is an authored property of the two conditions, never inferred
// from the mere fact that their wording differs.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Moves {
    Single(&'static [Move; 1]),
    Branch(&'static [Move; 2]),
    Tradeoff(&'static [Move; 2]),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Guide {
    key: &'static str,
    pub(super) question: &'static str,
    pub(super) headline: &'static str,
    pub(super) mechanism: &'static str,
    pub(super) reasoning: &'static str,
    pub(super) alternative: &'static str,
    moves: Moves,
}

impl Guide {
    pub(super) const fn moves(&self) -> &'static [Move] {
        match self.moves {
            Moves::Single(one) => one,
            Moves::Branch(two) | Moves::Tradeoff(two) => two,
        }
    }

    pub(super) fn form(&self) -> &'static str {
        match self.moves {
            Moves::Single(_) => "single",
            Moves::Tradeoff([a, b]) if a.when == b.when && a.goal != b.goal => "tradeoff",
            Moves::Branch([a, b]) if a.when != b.when => "branch",
            Moves::Branch(_) | Moves::Tradeoff(_) => "list",
        }
    }

    fn material(&self, metric: Metric) -> Value {
        let options = self
            .moves()
            .iter()
            .map(|m| [m.when, m.goal, m.choose])
            .collect::<Vec<_>>();
        json!({"metric":metric.key(),"question":self.question,"options":options,"form":self.form()})
    }
}

const fn rules(metric: Metric) -> &'static str {
    match metric {
        Metric::Revenue => {
            "通常は現金と物件評価額が総資産。3月末に収益を受け取り、独占で収益が変わる。決算後に再加算しない。"
        }
        Metric::Destination => "移動カードは進路の選択肢。手札や先着の可否は盤面で確かめる。",
        Metric::Shop => {
            "売り場はカード駅とは別。停車しても売買や使用の有無は不明。品ぞろえ・予算・空き枠は盤面で確認。"
        }
        Metric::Minus => "通常、赤マスは支出。停車回数から金額や他の経路は分からない。",
    }
}

pub(super) fn guides(id: &str, metric: Metric) -> &'static [Guide] {
    match metric {
        Metric::Revenue => revenue::guides(id),
        Metric::Shop => shop::guides(id),
        Metric::Destination => route::destination(id),
        Metric::Minus => route::minus(id),
    }
}

pub(super) struct Book {
    pub(super) choices: Vec<String>,
    pub(super) material: Value,
}

pub(super) fn project(
    ruleset: Rules,
    sources: &BTreeMap<String, Source>,
    references: &[String],
) -> Result<Book, PrepareError> {
    let Rules::Momotetsu2OneYear = ruleset;
    if !sources.values().any(|s| s.usage == EvidenceUse::Action) {
        return Ok(Book {
            choices: references.to_vec(),
            material: Value::Null,
        });
    }
    let mut topics = BTreeMap::new();
    let mut plans = BTreeMap::new();
    let mut choices = Vec::new();
    for id in references {
        let source = sources.get(id).ok_or(PrepareError::Evidence)?;
        let metric = source.metric.ok_or(PrepareError::Evidence)?;
        let offered = guides(id, metric);
        if source.usage != EvidenceUse::Action || offered.is_empty() {
            return Err(PrepareError::Evidence);
        }
        topics.insert(metric.key(), rules(metric));
        for guide in offered {
            let plan = guide.material(metric);
            if plans.get(guide.key).is_some_and(|saved| saved != &plan) {
                return Err(PrepareError::Evidence);
            }
            plans.insert(guide.key, plan);
            choices.push(format!("{id}/{}", guide.key));
        }
    }
    let material = json!({
        "edition":"2026-12-29.2",
        "table":"桃鉄2・いつもの桃鉄1年・東西共通。3月末の決算後に終了。月数でなく実際に動ける手番で判断。",
        "rules":"総資産で勝敗が決まる。先着者は援助金を得て目的地が替わる。通常は最遠者に貧乏神。同距離や例外は未確定。",
        "topics":topics, "plans":plans
    });
    Ok(Book { choices, material })
}

// Rebuild from locally checked sources. Never accept the selector's wording,
// a plan attached to a different reference, or an obsolete knowledge edition.
pub(super) fn selected(
    p: &Prepared,
    id: &str,
    key: &str,
    metric: Metric,
) -> Option<&'static Guide> {
    let book = project(Rules::Momotetsu2OneYear, &p.sources, &p.choices).ok()?;
    if p.request.input.get("knowledge")? != &book.material
        || p.request.input.get("choices")? != &json!(book.choices)
    {
        return None;
    }
    guides(id, metric).iter().find(|g| g.key == key)
}

pub(super) const fn note(metric: Metric) -> &'static str {
    match metric {
        Metric::Revenue => revenue::NOTE,
        Metric::Shop => shop::NOTE,
        Metric::Destination => route::DESTINATION_NOTE,
        Metric::Minus => route::MINUS_NOTE,
    }
}

#[cfg(test)]
mod tests {
    use super::{BTreeMap, Metric, guides};
    use std::collections::BTreeSet;

    #[test]
    fn the_shortcut_needs_an_affordable_payoff_in_the_relevant_race() {
        for g in guides("H2", Metric::Minus) {
            assert!(
                matches!(g.moves(),[skip, take] if skip.when.contains("最終手番")
                && take.when.contains("物件代") && take.when.contains("増収")
                && !take.choose.contains("先着"))
            );
        }
        for id in ["H1", "H7"] {
            for g in guides(id, Metric::Minus) {
                assert!(
                    matches!(g.moves(),[skip, take] if skip.when.contains("最終手番")
                    && skip.choose.contains("最遠") && take.when.contains("出費")
                    && take.choose.contains("援助金"))
                );
                if id == "H1" {
                    assert!(
                        g.moves()
                            .iter()
                            .all(|m| !m.when.contains("下位") && m.goal.contains("優勝"))
                    );
                }
            }
        }
        for id in ["H1", "H3", "H5", "H7", "H8", "X-D"] {
            for g in guides(id, Metric::Destination) {
                assert!(
                    g.moves()
                        .iter()
                        .any(|m| m.choose.contains("最遠") || m.switch.contains("最遠"))
                );
            }
        }
    }

    #[test]
    fn every_allowed_comparison_has_complete_and_unambiguous_decisions() {
        let mut material = BTreeMap::new();
        let metrics = [
            Metric::Revenue,
            Metric::Destination,
            Metric::Minus,
            Metric::Shop,
        ];
        let mut matrix = [
            ("H1", "DMS"),
            ("H2", "RMS"),
            ("H3", "RDM"),
            ("H4", "RMS"),
            ("H5", "RDM"),
            ("H6", "RMS"),
            ("H7", "RDM"),
            ("H8", "RD"),
            ("N-S", "S"),
            ("P-S", "S"),
        ]
        .map(|(id, keys)| (id.to_owned(), keys))
        .to_vec();
        for peer in ["X", "Y", "Z"] {
            for metric in metrics {
                matrix.push((format!("{peer}-{}", metric.key()), metric.key()));
            }
        }
        for (id, allowed) in matrix {
            let mut ids = BTreeSet::new();
            for metric in metrics {
                let plans = guides(&id, metric);
                assert_eq!(
                    !plans.is_empty(),
                    allowed.contains(metric.key()),
                    "{id} {metric:?}"
                );
                for g in plans {
                    assert!(ids.insert(g.key) && !g.key.contains('/'));
                    assert!(
                        [
                            g.key,
                            g.headline,
                            g.mechanism,
                            g.reasoning,
                            g.question,
                            g.alternative
                        ]
                        .iter()
                        .all(|s| !s.is_empty())
                    );
                    assert_ne!(g.form(), "list", "invalid relation in {}", g.key);
                    for m in g.moves() {
                        assert!(
                            [
                                m.when,
                                m.goal,
                                m.choose,
                                m.benefit,
                                m.concession,
                                m.watch,
                                m.switch
                            ]
                            .iter()
                            .all(|s| !s.is_empty())
                        );
                        assert_ne!(m.goal, m.benefit);
                    }
                    if let [a, b] = g.moves() {
                        assert_ne!(a.choose, b.choose);
                    }
                    let prior = material.entry(g.key).or_insert((metric, g));
                    assert_eq!(*prior, (metric, g), "ambiguous decision {}", g.key);
                }
            }
        }
    }
}
