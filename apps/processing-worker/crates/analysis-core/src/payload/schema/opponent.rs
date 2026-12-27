use super::{COUNT, ID, NULLABLE_NUMBER, NUMBER, QUALITY, RANK, Schema, field};

const GROUP: Schema = Schema::Object(&[
    field("matchCount", &COUNT),
    field("eventCount", &COUNT),
    field("subjectMean", &NULLABLE_NUMBER),
    field("opponentMean", &NULLABLE_NUMBER),
    field("gapMean", &NULLABLE_NUMBER),
    field("positive", &COUNT),
    field("zero", &COUNT),
    field("negative", &COUNT),
]);
const SIGNS: Schema = Schema::Object(&[
    field("positive", &COUNT),
    field("zero", &COUNT),
    field("negative", &COUNT),
    field("unavailable", &COUNT),
]);
const OBSERVATION: Schema = Schema::Object(&[
    field("matchIndex", &COUNT),
    field("eventIndex", &COUNT),
    field("rank", &RANK),
    field("opponentRank", &RANK),
    field("value", &NUMBER),
    field("opponentValue", &NUMBER),
]);
const PAIR: Schema = Schema::Nullable(&Schema::Object(&[
    field("ahead", &OBSERVATION),
    field("behind", &OBSERVATION),
]));
const METRIC: Schema = Schema::Object(&[
    field(
        "metricId",
        &Schema::StringEnum(&["revenueRank", "destination", "minusStation", "cardShop"]),
    ),
    field("ahead", &GROUP),
    field("behind", &GROUP),
    field("contrast", &NULLABLE_NUMBER),
    field("within", &SIGNS),
    field("omit", &SIGNS),
    field("support", &PAIR),
    field("counter", &PAIR),
]);
pub(super) const COMPARISONS: Schema = Schema::Array {
    item: &Schema::Object(&[
        field("subjectMemberId", &ID),
        field("opponentMemberId", &ID),
        field("qualityStatus", &QUALITY),
        field(
            "metrics",
            &Schema::Array {
                item: &METRIC,
                maximum: 4,
            },
        ),
    ]),
    maximum: 12,
};
