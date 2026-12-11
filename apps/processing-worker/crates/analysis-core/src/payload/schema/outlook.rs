//! Bounded saved facts used by the rank outlook. Scenario inputs are never persisted here.

use super::{ID, OVERALL_SCOPE, QUALITY, SEASON_SCOPE, Schema, field};
use crate::outlook::{EXAMPLE_SIZE, MAX_TITLE_MATCHES, MAX_WINDOW, Reference, Summary};

const MATCH_COUNT: Schema = Schema::Count {
    minimum: 0,
    maximum: MAX_TITLE_MATCHES,
};
const RANK_SUM: Schema = Schema::Count {
    minimum: 0,
    maximum: 100_000,
};
const AVERAGE: Schema = Schema::NumberRange {
    minimum: 1.0,
    maximum: 4.0,
};
const RECENT_COUNT: Schema = Schema::Count {
    minimum: 0,
    maximum: EXAMPLE_SIZE,
};
const WINDOW_SIZE: Schema = Schema::Count {
    minimum: 1,
    maximum: MAX_WINDOW,
};
const SEQUENCE: Schema = Schema::Count {
    minimum: 1,
    maximum: MAX_TITLE_MATCHES,
};
const TIMESTAMP: Schema = Schema::String { non_empty: true };
const RANK_COUNTS: Schema =
    Schema::Tuple(&[&RECENT_COUNT, &RECENT_COUNT, &RECENT_COUNT, &RECENT_COUNT]);
const JOINT_COUNTS: Schema =
    Schema::Tuple(&[&RANK_COUNTS, &RANK_COUNTS, &RANK_COUNTS, &RANK_COUNTS]);

const PERIOD: Schema = Schema::Object(&[
    field("startMatchId", &ID),
    field("endMatchId", &ID),
    field("startedAt", &TIMESTAMP),
    field("endedAt", &TIMESTAMP),
    field("startSequence", &SEQUENCE),
    field("endSequence", &SEQUENCE),
]);
const NULLABLE_PERIOD: Schema = Schema::Nullable(&PERIOD);
const WINDOW: Schema = Schema::Object(&[
    field("windowSize", &WINDOW_SIZE),
    field("rankSum", &RANK_SUM),
    field("averageRank", &AVERAGE),
    field("period", &PERIOD),
]);
const NULLABLE_WINDOW: Schema = Schema::Nullable(&WINDOW);
const SOURCE: Schema = Schema::Object(&[
    field("gameTitleId", &ID),
    field("titleMatchCount", &MATCH_COUNT),
]);
const PLAYER: Schema = Schema::Object(&[
    field("memberId", &ID),
    field("rankSum", &RANK_SUM),
    field("averageRank", &AVERAGE),
]);
const PLAYERS: Schema = Schema::Array {
    item: &PLAYER,
    maximum: 4,
};
const RECENT_PLAYER: Schema = Schema::Object(&[
    field("memberId", &ID),
    field("rankCounts", &RANK_COUNTS),
    field("rankSum", &RANK_SUM),
    field("averageRank", &AVERAGE),
]);
const RECENT_PLAYERS: Schema = Schema::Array {
    item: &RECENT_PLAYER,
    maximum: 4,
};
const JOINT: Schema = Schema::Object(&[
    field("memberAId", &ID),
    field("memberBId", &ID),
    field("rankCounts", &JOINT_COUNTS),
]);
const JOINTS: Schema = Schema::Array {
    item: &JOINT,
    maximum: 6,
};
const RECENT: Schema = Schema::Object(&[
    field("matchCount", &RECENT_COUNT),
    field("qualityStatus", &QUALITY),
    field("period", &NULLABLE_PERIOD),
    field("players", &RECENT_PLAYERS),
    field("jointRanks", &JOINTS),
]);
const AVAILABILITY: Schema = Schema::StringEnum(&["available", "insufficient"]);
const BEST_PREVIEW: Schema = Schema::Object(&[
    field("memberId", &ID),
    field("windowSize", &WINDOW_SIZE),
    field("status", &AVAILABILITY),
    field("window", &NULLABLE_WINDOW),
]);
const BEST_PREVIEWS: Schema = Schema::Array {
    item: &BEST_PREVIEW,
    maximum: 8,
};
const SUMMARY_SCOPE: Schema = Schema::OneOf(&[&OVERALL_SCOPE, &SEASON_SCOPE]);

pub(super) const SUMMARY: Schema = Schema::Object(&[
    field("schemaVersion", &Schema::Version(Summary::SCHEMA_VERSION)),
    field("scope", &SUMMARY_SCOPE),
    field("source", &SOURCE),
    field("qualityStatus", &QUALITY),
    field("period", &NULLABLE_PERIOD),
    field("players", &PLAYERS),
    field("recent", &RECENT),
    field("bestWindows", &BEST_PREVIEWS),
]);

const BEST_WINDOWS: Schema = Schema::Array {
    item: &WINDOW,
    maximum: MAX_WINDOW,
};
const EXAMPLE: Schema =
    Schema::Object(&[field("rankCounts", &RANK_COUNTS), field("window", &WINDOW)]);
const EXAMPLES: Schema = Schema::Object(&[
    field("status", &AVAILABILITY),
    field(
        "types",
        &Schema::Array {
            item: &EXAMPLE,
            maximum: 1_771,
        },
    ),
]);
pub(super) const REFERENCE: Schema = Schema::Object(&[
    field("schemaVersion", &Schema::Version(Reference::SCHEMA_VERSION)),
    field("scope", &OVERALL_SCOPE),
    field("source", &SOURCE),
    field("memberId", &ID),
    field("recentRankCounts", &RANK_COUNTS),
    field("bestWindows", &BEST_WINDOWS),
    field("examples", &EXAMPLES),
]);
