//! Deterministic, side-effect-free series-analysis kernel.
//!
//! This crate owns calculation semantics and versioned artifact contracts. Runtime concerns such
//! as `PostgreSQL`, processes, environment variables, clocks, and filesystems belong to the
//! outer `momo-processing-worker` crate. Keeping this boundary free of runtime infrastructure makes
//! calculation changes reusable, locally testable, and impossible to couple accidentally to
//! worker infrastructure.

pub mod achievements;
pub mod canonical;
pub mod child;
mod competition_rank;
pub mod compute;
pub mod contract;
mod expected_rank_gap;
pub mod insight;
pub mod model;
mod numeric;
mod outcome_model;
mod outlook;
pub mod payload;
pub mod radar;
mod stats;

#[cfg(test)]
fn property_config() -> proptest::test_runner::Config {
    use proptest::test_runner::{Config, RngSeed};

    Config {
        cases: 128,
        rng_seed: RngSeed::Fixed(0),
        // Promote minimized failures to explicit regression tests instead of writing seed files.
        failure_persistence: None,
        ..Config::default()
    }
}

#[cfg(test)]
#[expect(
    clippy::panic,
    reason = "fixture setup must abort immediately with a precise message when checked-in vectors drift"
)]
mod fixture;
