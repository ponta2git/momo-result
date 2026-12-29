#![expect(
    clippy::panic_in_result_fn,
    reason = "propagate fixture and IO errors while assertions identify failed replay invariants"
)]

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{collections::BTreeMap, env, fs, io::BufWriter};

use serde_json::{Value, json};

use super::{
    AnalysisInput, EventShuffle, Replay, Result, ScopeRef, Summary, calculate, diagnostics, follow,
    history, run,
};
use crate::insight::facts::fixture;

#[test]
#[ignore = "requires an approved local AnalysisInput and a fresh private output path"]
fn replay_local() -> Result<()> {
    let data = serde_json::from_slice(&fs::read(env::var("MOMO_AUDIT_INPUT")?)?)?;
    let east = env::var("MOMO_AUDIT_EAST")?;
    let code = env::var("MOMO_AUDIT_CODE")?;
    let seed = env::var("MOMO_AUDIT_SEED")?.parse()?;
    let draws = env::var("MOMO_AUDIT_DRAWS").map_or(Ok(8), |n| n.parse())?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let file = options.open(env::var("MOMO_AUDIT_OUTPUT")?)?;
    run(data, &east, &code, seed, draws, &mut BufWriter::new(file))
}

fn sample() -> AnalysisInput {
    let mut input = fixture(4, 4);
    for row in &mut input.player_matches {
        // A destination level never seen in training must remain unavailable.
        if row.held_event_id == "event-3" {
            row.incidents.destination = 2;
        }
        row.incidents.card_shop = i32::from(
            row.member_id == "member-0" && ((row.rank <= 2) != (row.held_event_id == "event-3")),
        );
    }
    input
}

#[test]
fn permutation_preserves_each_event_and_the_future_cannot_change_a_prefix() -> Result<()> {
    let input = sample().try_into_normalized()?;
    let replay = Replay::new(&input, "east")?;
    let variant = replay.variant(4, Some(&mut EventShuffle::new(54)))?;
    let mut assignments = BTreeMap::<_, BTreeMap<_, _>>::new();
    for (old, new) in input.player_matches().iter().zip(&variant.player_matches) {
        assert_eq!(
            old.owner_member_id == old.member_id,
            new.owner_member_id == new.member_id
        );
        let members = assignments.entry(&old.held_event_id).or_default();
        let assigned = members.entry(&old.member_id).or_insert(&new.member_id);
        assert_eq!(
            **assigned, new.member_id,
            "each player's matches must stay together"
        );
        assert_eq!(
            (&old.incidents, old.rank, old.play_order),
            (&new.incidents, new.rank, new.play_order)
        );
    }
    assert!(
        assignments
            .values()
            .any(|a| Some(a) != assignments.values().next())
    );
    assert!(variant.clone().try_into_normalized().is_ok());
    assert_eq!(
        variant,
        replay.variant(4, Some(&mut EventShuffle::new(54)))?
    );

    let mut invalid = sample();
    for row in &mut invalid.player_matches {
        row.owner_member_id = "outsider".into();
    }
    assert!(invalid.try_into_normalized().is_err());

    let mut changed = sample();
    for row in &mut changed.player_matches {
        if row.held_event_id == "event-3" {
            row.incidents.card_shop += 10;
            row.total_assets_man_yen *= 2;
        }
    }
    changed.player_matches.reverse();
    let future = changed.try_into_normalized()?;
    let before = replay.variant(3, None)?;
    let after = Replay::new(&future, "east")?.variant(3, None)?;
    let select = |data| super::synthetic(data, "member-0", ["A", "B", "C", "D"]);
    let (past, replayed) = (select(&before)?, select(&after)?);
    assert_eq!(past.request().input, replayed.request().input);
    assert_eq!(past.choices, replayed.choices);
    assert_eq!(diagnostics::facts(&past), diagnostics::facts(&replayed));
    Ok(())
}

fn replay_interleaved_fixture() -> Result<Vec<Value>> {
    let mut buf = Vec::new();
    let mut input = sample();
    for row in &mut input.player_matches {
        if row.held_event_id == "event-0" && row.match_no_in_event == 4 {
            row.played_at = "2026-01-02T12:00:00.000000Z".into();
        }
    }
    run(input, "east", "fixture", 54, 1, &mut buf)?;
    let log = std::str::from_utf8(&buf)?;
    for key in ["memberId", "matchId", "playedAt", "member-0", "match-0-0"] {
        assert!(!log.contains(key), "raw evidence identifier in local log");
    }
    let rows = log
        .lines()
        .map(serde_json::from_str)
        .collect::<std::result::Result<Vec<Value>, _>>()?;
    let total = rows
        .last()
        .and_then(|r| r.get("results"))
        .ok_or("missing summary")?;
    assert_eq!(total.get("observed").and_then(Value::as_u64), Some(24));
    for row in rows
        .iter()
        .filter(|row| row.get("phase") == Some(&json!("observed")))
    {
        for key in ["facts", "candidates"] {
            assert_eq!(
                row.get(key)
                    .and_then(Value::as_object)
                    .map(serde_json::Map::len),
                Some(22)
            );
        }
    }
    assert!(
        total
            .pointer("/shopGaps/noBaseline")
            .and_then(Value::as_u64)
            .is_some_and(|n| n > 0)
    );
    for gap in rows.iter().filter_map(|row| row.pointer("/check/rankGap")) {
        if super::list(gap, "refs")?.is_empty() {
            assert!(super::list(gap, "levels")?.is_empty());
        }
    }
    assert_eq!(total.get("overlappingScopes"), Some(&json!(4)));
    assert_eq!(total.get("reassigned").and_then(Value::as_u64), Some(24));
    assert!(
        rows.iter()
            .any(|r| r.get("through").and_then(Value::as_u64) == Some(1)
                && r.get("overlap").and_then(Value::as_bool) == Some(true)),
        "an interleaved event has no clean future comparison"
    );
    Ok(rows)
}

#[test]
fn fixed_choices_are_compared_to_the_next_event_without_refitting() -> Result<()> {
    let rows = replay_interleaved_fixture()?;
    let cut = rows
        .iter()
        .find(|r| {
            r.get("through").and_then(Value::as_u64) == Some(3)
                && r.get("subject").and_then(Value::as_str) == Some("甲")
                && r.pointer("/scope/kind").and_then(Value::as_str) == Some("overall")
        })
        .ok_or("missing historical observation")?;
    let check = cut.get("check").ok_or("missing checks")?;
    assert_eq!(
        check.get("assetThreshold").and_then(Value::as_f64),
        Some(675.0)
    );
    assert_eq!(
        check
            .pointer("/rankGap/layers/0/count")
            .and_then(Value::as_u64),
        Some(48)
    );
    let levels = check
        .pointer("/rankGap/levels")
        .and_then(Value::as_array)
        .ok_or("missing layers")?;
    assert_eq!(levels.len(), 2);
    assert!(levels.iter().any(
        |level| level.get("unseen").and_then(Value::as_u64) == Some(4)
            && level.get("direction").and_then(Value::as_str) == Some("noBaseline")
    ));
    assert!(
        levels
            .iter()
            .any(|level| level.get("pastCounts") == Some(&json!([6, 6]))
                && level.get("direction").and_then(Value::as_str) == Some("unavailable"))
    );
    let choices = super::list(check, "checked")?;
    assert!(choices.iter().any(
        |choice| choice.get("ref").and_then(Value::as_str) == Some("N-S")
            && choice.get("immediate").and_then(Value::as_str) == Some("unavailable")
    ));
    assert!(
        choices.iter().any(
            |choice| choice.get("past").and_then(Value::as_f64) == Some(1.0)
                && choice.get("next").and_then(Value::as_f64) == Some(-1.0)
                && choice.get("immediate").and_then(Value::as_str) == Some("reverse")
        ),
        "every podium had one shop stop in training, and none in the final event"
    );
    Ok(())
}

#[test]
fn terminal_scopes_are_separate_and_season_ordinals_start_at_the_first_scoped_match() -> Result<()>
{
    let mut input = fixture(3, 4);
    for row in &mut input.player_matches {
        let (season, map) = match row.held_event_id.as_str() {
            "event-0" => ("season-z", "west"),
            "event-1" => ("season-b", "east"),
            _ => ("season-a", "east"),
        };
        row.season_master_id = season.into();
        row.map_master_id = map.into();
    }
    input.player_matches.reverse();
    let data = input.try_into_normalized()?;
    let replay = Replay::new(&data, "east")?;
    let panels = calculate(&data, "east")?;
    let east = panels
        .get(&ScopeRef::Map {
            map_master_id: "east".into(),
        })
        .ok_or("missing eastern scope")?;
    let actual = east
        .contexts
        .iter()
        .map(|game| (game.match_index(), game.season_index()))
        .collect::<Vec<_>>();
    assert_eq!(
        actual,
        [
            (1, 1),
            (2, 1),
            (3, 1),
            (4, 1),
            (5, 2),
            (6, 2),
            (7, 2),
            (8, 2)
        ]
    );
    let mut summary = Summary::default();
    history(&replay, &panels, 1, &mut std::io::sink(), &mut summary)?;
    assert_eq!(summary.terminal_scopes, 3);
    assert_eq!(summary.withheld_prefixes, 4);
    assert_eq!(json!(summary.next).get("unavailable"), Some(&json!(0)));
    assert_eq!(json!(summary.shop_gaps).get("unavailable"), Some(&json!(0)));
    Ok(())
}

#[test]
fn gap_residuals_are_zero_without_rounding_exact_candidate_contrasts() {
    let residuals = [2.0, 2.0, 3.0].map(|rank| 7.0 / 3.0 - rank);
    let mut counts = follow::Counts::default();
    let gap = follow::gap_contrast(&residuals, &[0.0]);
    assert_eq!(counts.compare(Some(1.0), gap), "zero");
    assert_eq!(counts.compare(gap, Some(-1.0)), "baselineZero");
    assert_eq!(counts.compare(None, Some(1.0)), "noBaseline");
    assert_eq!(counts.compare(Some(1.0), None), "unavailable");
    assert_eq!(counts.compare(Some(1.0), Some(f64::EPSILON)), "same");
    assert_eq!(counts.compare(Some(1.0), Some(-1.0)), "reverse");
    assert_eq!(
        json!(counts),
        json!({"noBaseline":1,"baselineZero":1,"zero":1,"unavailable":1,"same":1,"reverse":1})
    );
}

#[test]
fn shuffled_personal_differences_are_also_checked_with_the_original_metric() -> Result<()> {
    let mut input = fixture(8, 4);
    for row in &mut input.player_matches {
        row.incidents.card_shop = i32::from(row.member_id == "member-0" && row.rank <= 2);
    }
    let normalized = input.try_into_normalized()?;
    let replay = Replay::new(&normalized, "east")?;
    let mut summary = Summary::default();
    let base = super::profiles(
        &replay,
        &calculate(&normalized, "east")?,
        0,
        None,
        &mut Vec::new(),
        &mut summary,
    )?;
    let variant = replay
        .variant(8, Some(&mut EventShuffle::new(54)))?
        .try_into_normalized()?;
    let mut log = Vec::new();
    super::profiles(
        &replay,
        &calculate(&variant, "east")?,
        1,
        Some(&base),
        &mut log,
        &mut summary,
    )?;
    assert!(summary.personal > 0);
    let text = std::str::from_utf8(&log)?;
    assert_eq!(text.matches("fixedDirection").count(), summary.personal);
    assert!(
        text.contains(r#""fixedDirection":"same""#) || text.contains(r#""fixedDirection":"zero""#)
    );
    Ok(())
}
