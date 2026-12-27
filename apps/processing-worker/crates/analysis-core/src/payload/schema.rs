use serde_json::Value;

use super::PayloadError;
use crate::contract::{
    AGGREGATE_SCHEMA_VERSION, DRILLDOWN_SCHEMA_VERSION, DrilldownMetric,
    MATCH_CONTEXT_SCHEMA_VERSION, REVIEW_SCHEMA_VERSION,
};
use crate::expected_rank_gap::{self, Item, Variable};

mod achievements;
mod opponent;
mod outlook;
mod radar;

const MAX_ITEMS: usize = 1_000_000;
const MAX_TEXT_BYTES: usize = 4_096;

pub(super) fn validate_achievements(value: &Value) -> Result<(), PayloadError> {
    validate(value, &achievements::ACHIEVEMENTS)
}

#[derive(Clone, Copy)]
enum Schema {
    Bool,
    Version(u32),
    ExactCount(usize),
    Integer { minimum: i64, maximum: i64 },
    Count { minimum: usize, maximum: usize },
    Number,
    NumberRange { minimum: f64, maximum: f64 },
    String { non_empty: bool },
    StringEnum(&'static [&'static str]),
    Nullable(&'static Self),
    Array { item: &'static Self, maximum: usize },
    Tuple(&'static [&'static Self]),
    Object(&'static [Field]),
    MergedObject(&'static [&'static [Field]]),
    StringMap(&'static Self),
    OneOf(&'static [&'static Self]),
}

#[derive(Clone, Copy)]
struct Field {
    name: &'static str,
    schema: &'static Schema,
    required: bool,
}

const fn field(name: &'static str, schema: &'static Schema) -> Field {
    Field {
        name,
        schema,
        required: true,
    }
}

const fn optional_field(name: &'static str, schema: &'static Schema) -> Field {
    Field {
        name,
        schema,
        required: false,
    }
}

const BOOL: Schema = Schema::Bool;
const COUNT: Schema = Schema::Count {
    minimum: 0,
    maximum: 1_000_000,
};
const INDEX: Schema = Schema::Count {
    minimum: 0,
    maximum: 1_000_000,
};
const I32: Schema = Schema::Integer {
    minimum: -2_147_483_648,
    maximum: 2_147_483_647,
};
const I64: Schema = Schema::Integer {
    minimum: i64::MIN,
    maximum: i64::MAX,
};
const RANK: Schema = Schema::Integer {
    minimum: 1,
    maximum: 4,
};
const PLAY_ORDER: Schema = RANK;
const NUMBER: Schema = Schema::Number;
const RATE: Schema = Schema::NumberRange {
    minimum: 0.0,
    maximum: 1.0,
};
const NON_NEGATIVE_NUMBER: Schema = Schema::NumberRange {
    minimum: 0.0,
    maximum: f64::MAX,
};
const ID: Schema = Schema::String { non_empty: true };
const NULLABLE_NUMBER: Schema = Schema::Nullable(&NUMBER);
const NULLABLE_RATE: Schema = Schema::Nullable(&RATE);
const NULLABLE_I32: Schema = Schema::Nullable(&I32);
const NULLABLE_RANK: Schema = Schema::Nullable(&RANK);
const NULLABLE_ID: Schema = Schema::Nullable(&ID);

const QUALITY: Schema = Schema::StringEnum(&["ok", "reference", "no_target"]);
const STABILITY: Schema = Schema::StringEnum(&["high", "medium", "low"]);
const INTENSITY: Schema = Schema::StringEnum(&["high", "medium", "low", "none"]);
const CHANGE_DIRECTION: Schema =
    Schema::StringEnum(&["first_observation", "improved", "declined", "unchanged"]);
const MEMBER_REF_FIELDS: &[Field] = &[field("memberId", &ID)];
const MEMBER_REF: Schema = Schema::Object(MEMBER_REF_FIELDS);
const MEMBER_REFS: Schema = Schema::Array {
    item: &MEMBER_REF,
    maximum: 4,
};
const IDS: Schema = Schema::Array {
    item: &ID,
    maximum: MAX_ITEMS,
};

const OVERALL_SCOPE_FIELDS: &[Field] = &[
    field("kind", &Schema::StringEnum(&["overall"])),
    field("matchCount", &COUNT),
];
const OVERALL_SCOPE: Schema = Schema::Object(OVERALL_SCOPE_FIELDS);
const SEASON_SCOPE_FIELDS: &[Field] = &[
    field("kind", &Schema::StringEnum(&["season"])),
    field("seasonMasterId", &ID),
    field("matchCount", &COUNT),
];
const SEASON_SCOPE: Schema = Schema::Object(SEASON_SCOPE_FIELDS);
const MAP_SCOPE_FIELDS: &[Field] = &[
    field("kind", &Schema::StringEnum(&["map"])),
    field("mapMasterId", &ID),
    field("matchCount", &COUNT),
];
const MAP_SCOPE: Schema = Schema::Object(MAP_SCOPE_FIELDS);
const SEASON_MAP_SCOPE_FIELDS: &[Field] = &[
    field("kind", &Schema::StringEnum(&["season_map"])),
    field("seasonMasterId", &ID),
    field("mapMasterId", &ID),
    field("matchCount", &COUNT),
];
const SEASON_MAP_SCOPE: Schema = Schema::Object(SEASON_MAP_SCOPE_FIELDS);
const SCOPE: Schema =
    Schema::OneOf(&[&OVERALL_SCOPE, &SEASON_SCOPE, &MAP_SCOPE, &SEASON_MAP_SCOPE]);

const QUALITY_SUMMARY_FIELDS: &[Field] = &[
    field("okCount", &COUNT),
    field("referenceCount", &COUNT),
    field("noTargetCount", &COUNT),
];
const QUALITY_SUMMARY: Schema = Schema::Object(QUALITY_SUMMARY_FIELDS);

const DATA_QUALITY_ITEM_FIELDS: &[Field] = &[
    field("metricId", &ID),
    field("memberId", &ID),
    field("denominator", &COUNT),
    field("targetCount", &COUNT),
    field("qualityStatus", &QUALITY),
    field("hasTies", &BOOL),
];
const DATA_QUALITY_ITEM: Schema = Schema::Object(DATA_QUALITY_ITEM_FIELDS);
const DATA_QUALITY_ITEMS: Schema = Schema::Array {
    item: &DATA_QUALITY_ITEM,
    maximum: MAX_ITEMS,
};
const DATA_QUALITY_FIELDS: &[Field] = &[
    field("items", &DATA_QUALITY_ITEMS),
    field("summary", &QUALITY_SUMMARY),
];
const DATA_QUALITY: Schema = Schema::Object(DATA_QUALITY_FIELDS);

const BASELINE_FIELDS: &[Field] = &[
    field("matchCount", &COUNT),
    field("playerCount", &COUNT),
    field("qualityStatus", &QUALITY),
];
const BASELINE: Schema = Schema::Object(BASELINE_FIELDS);
const PLAYBOOK_CATEGORY: Schema = Schema::StringEnum(&[
    "revenue",
    "destination",
    "assets",
    "playOrder",
    "ginji",
    "recovery",
    "destinationPositive",
    "accident",
]);
const SYMPTOM_UNIT: Schema = Schema::StringEnum(&["rate", "score"]);
const DRIVER_UNIT: Schema = Schema::StringEnum(&["score", "count"]);
const COMMON_TOPIC_FIELDS: &[Field] = &[
    field("topicId", &ID),
    field("category", &PLAYBOOK_CATEGORY),
    field("heading", &ID),
    field("detail", &ID),
    field("playerIds", &IDS),
];
const COMMON_TOPIC: Schema = Schema::Object(COMMON_TOPIC_FIELDS);
const COMMON_TOPICS: Schema = Schema::Array {
    item: &COMMON_TOPIC,
    maximum: 2,
};
const SYMPTOM_EVIDENCE_FIELDS: &[Field] = &[
    field("metricId", &ID),
    field("label", &ID),
    field("unit", &SYMPTOM_UNIT),
    field("value", &NUMBER),
    field("denominator", &COUNT),
    field("targetCount", &COUNT),
    field("qualityStatus", &QUALITY),
    field("stabilityBand", &STABILITY),
];
const SYMPTOM_EVIDENCE: Schema = Schema::Object(SYMPTOM_EVIDENCE_FIELDS);
const NULLABLE_METHOD: Schema =
    Schema::Nullable(&Schema::StringEnum(&["event_cluster_bootstrap_v1"]));
const DRIVER_EVIDENCE_FIELDS: &[Field] = &[
    field("metricId", &ID),
    field("label", &ID),
    field("unit", &DRIVER_UNIT),
    field("value", &NUMBER),
    field("effectEstimate", &NUMBER),
    field("method", &NULLABLE_METHOD),
    field("confidenceLow", &NULLABLE_NUMBER),
    field("confidenceHigh", &NULLABLE_NUMBER),
    field("stability", &NULLABLE_RATE),
    field("denominator", &COUNT),
    field("targetCount", &COUNT),
    field("supportCount", &COUNT),
    field("qualityStatus", &QUALITY),
    field("stabilityBand", &STABILITY),
];
const DRIVER_EVIDENCE: Schema = Schema::Object(DRIVER_EVIDENCE_FIELDS);
const CARD_EVIDENCE_ARRAY: Schema = Schema::Tuple(&[&SYMPTOM_EVIDENCE, &DRIVER_EVIDENCE]);
const CLASSIFICATION: Schema = Schema::StringEnum(&["reproduce", "revise", "verify"]);
const COMPARISON_GROUP: Schema = Schema::Object(&[
    field("count", &COUNT),
    field("ginjiOnly", &COUNT),
    field("minusOnly", &COUNT),
    field("both", &COUNT),
]);
// Four seats per match. A balanced split of all matches maximizes the cross product.
const MAX_GROUP_SIZE_FOR_PAIRS: usize = crate::model::MAXIMUM_PLAYER_MATCH_ROWS / 8;
const PAIR_COUNT: Schema = Schema::Count {
    minimum: 0,
    maximum: MAX_GROUP_SIZE_FOR_PAIRS * MAX_GROUP_SIZE_FOR_PAIRS,
};
const PAIR_COUNTS: Schema = Schema::Object(&[
    field("total", &PAIR_COUNT),
    field("favorable", &PAIR_COUNT),
    field("tied", &PAIR_COUNT),
    field("unfavorable", &PAIR_COUNT),
]);
const DELTA: Schema = Schema::NumberRange {
    minimum: -1.0,
    maximum: 1.0,
};
const COMPARISON_METRIC: Schema = Schema::Object(&[
    field(
        "metricId",
        &Schema::StringEnum(&[
            "playbook.driver.revenueRankScore",
            "playbook.driver.destinationCount",
            "playbook.driver.minusStationAvoidance",
            "playbook.driver.cardShopCount",
        ]),
    ),
    field("positiveMean", &NON_NEGATIVE_NUMBER),
    field("negativeMean", &NON_NEGATIVE_NUMBER),
    field("effectEstimate", &DELTA),
    field("pairs", &PAIR_COUNTS),
    field("withinEventPairs", &PAIR_COUNTS),
    field("withinEventEffect", &Schema::Nullable(&DELTA)),
    field("eventDirections", &PAIR_COUNTS),
    field("minimumEffect", &RATE),
    field(
        "decision",
        &Schema::StringEnum(&[
            "selected",
            "tie_break",
            "weaker",
            "below_threshold",
            "non_positive",
            "weak_symptom",
        ]),
    ),
]);
const COMPARISON_EXAMPLE: Schema = Schema::Object(&[
    field("matchId", &ID),
    field(
        "matchIndex",
        &Schema::Count {
            minimum: 1,
            maximum: MAX_ITEMS,
        },
    ),
    field("playedAt", &ID),
    field("rank", &RANK),
    field("value", &NON_NEGATIVE_NUMBER),
]);
const EXAMPLE_PAIR: Schema = Schema::Object(&[
    field("positive", &COMPARISON_EXAMPLE),
    field("negative", &COMPARISON_EXAMPLE),
]);
const COMPARISON_EXAMPLES: Schema = Schema::Object(&[
    field("supporting", &EXAMPLE_PAIR),
    field("counter", &Schema::Nullable(&EXAMPLE_PAIR)),
]);
const OUTCOME_SPLIT: Schema = Schema::StringEnum(&["win", "podium"]);
const UNCOMPARED: Schema = Schema::Object(&[
    field("category", &PLAYBOOK_CATEGORY),
    field("split", &OUTCOME_SPLIT),
    field("playOrder", &Schema::Nullable(&PLAY_ORDER)),
    field("positiveCount", &Schema::Nullable(&COUNT)),
    field("negativeCount", &Schema::Nullable(&COUNT)),
    field(
        "reason",
        &Schema::StringEnum(&[
            "no_matches",
            "too_few",
            "one_sided",
            "insufficient_orders",
            "tied_orders",
        ]),
    ),
]);
const COMPARISON: Schema = Schema::Object(&[
    field("category", &PLAYBOOK_CATEGORY),
    field("split", &OUTCOME_SPLIT),
    field("sharedWithRepresentative", &Schema::Nullable(&COUNT)),
    field("playOrder", &Schema::Nullable(&PLAY_ORDER)),
    field(
        "symptomDifference",
        &Schema::NumberRange {
            minimum: -3.0,
            maximum: 3.0,
        },
    ),
    field(
        "eventSupport",
        &Schema::Nullable(&Schema::StringEnum(&[
            "consistent",
            "small_group",
            "event_dependent",
        ])),
    ),
    field("positive", &COMPARISON_GROUP),
    field("negative", &COMPARISON_GROUP),
    field("eventCount", &COUNT),
    field(
        "status",
        &Schema::StringEnum(&[
            "primary",
            "secondary",
            "related",
            "common",
            "limit",
            "weak_symptom",
            "no_driver",
        ]),
    ),
    field("classification", &Schema::Nullable(&CLASSIFICATION)),
    field(
        "metrics",
        &Schema::Array {
            item: &COMPARISON_METRIC,
            maximum: 3,
        },
    ),
    field("examples", &Schema::Nullable(&COMPARISON_EXAMPLES)),
]);
const CONDITION_COVERAGE: Schema = Schema::Object(&[
    field("distinctMatchCount", &COUNT),
    field("overlappingMatchCount", &COUNT),
]);
const CARD_FIELDS: &[Field] = &[
    field("cardId", &ID),
    field("conditionCoverage", &CONDITION_COVERAGE),
    field("classification", &CLASSIFICATION),
    field("category", &PLAYBOOK_CATEGORY),
    field(
        "relatedCategories",
        &Schema::Array {
            item: &PLAYBOOK_CATEGORY,
            maximum: 7,
        },
    ),
    field("heading", &ID),
    field("actionHypothesis", &ID),
    field("triggerCondition", &ID),
    field("recommendedAction", &ID),
    field("avoidAction", &ID),
    field("dataReason", &ID),
    field("postMatchCheck", &ID),
    field("plainReason", &ID),
    field("evidenceStrength", &STABILITY),
    field("targetCount", &COUNT),
    field("evidence", &CARD_EVIDENCE_ARRAY),
    field("qualityStatus", &QUALITY),
    field("stabilityBand", &STABILITY),
    field("supportCount", &COUNT),
    field("actionAdviceScore", &NUMBER),
];
const CARD: Schema = Schema::Object(CARD_FIELDS);
const NULLABLE_CARD: Schema = Schema::Nullable(&CARD);
const CARDS: Schema = Schema::Array {
    item: &CARD,
    maximum: 2,
};
const PLAYBOOK_FIELDS: &[Field] = &[
    field("player", &MEMBER_REF),
    field("primaryCard", &NULLABLE_CARD),
    field("secondaryCards", &CARDS),
    field(
        "comparisons",
        &Schema::Array {
            item: &COMPARISON,
            maximum: 8,
        },
    ),
    field(
        "uncompared",
        &Schema::Array {
            item: &UNCOMPARED,
            maximum: 8,
        },
    ),
];
const PLAYBOOK: Schema = Schema::Object(PLAYBOOK_FIELDS);
const PLAYBOOKS: Schema = Schema::Array {
    item: &PLAYBOOK,
    maximum: 4,
};

const REVIEW_BODY_FIELDS: &[Field] = &[
    field("baseline", &BASELINE),
    field("commonPlaybookTopics", &COMMON_TOPICS),
    field("playbookByPlayer", &PLAYBOOKS),
    field("opponentComparisons", &opponent::COMPARISONS),
    field("dataQuality", &DATA_QUALITY),
];

const RANK_HISTORY_SUMMARY_FIELDS: &[Field] = &[
    field("targetCount", &COUNT),
    field("currentAverageRank", &NULLABLE_NUMBER),
    field("averageRankDeltaFromFirst", &NULLABLE_NUMBER),
    field("latestHeldEventAverageRankDelta", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
];
const RANK_HISTORY_SUMMARY: Schema = Schema::Object(RANK_HISTORY_SUMMARY_FIELDS);
const RANK_HISTORY_MATCH_ROW_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("matchIndex", &INDEX),
    field("matchId", &ID),
    field("playedAt", &ID),
    field("heldEventId", &ID),
    field("matchNoInEvent", &I32),
    field("rank", &RANK),
    field("previousRank", &NULLABLE_RANK),
    field("rankDelta", &NULLABLE_I32),
    field("cumulativeAverageRank", &NUMBER),
    field("cumulativeAverageRankDelta", &NULLABLE_NUMBER),
    field("changeDirection", &CHANGE_DIRECTION),
];
const RANK_HISTORY_MATCH_ROW: Schema = Schema::Object(RANK_HISTORY_MATCH_ROW_FIELDS);
const RANK_HISTORY_MATCH_ROWS: Schema = Schema::Array {
    item: &RANK_HISTORY_MATCH_ROW,
    maximum: MAX_ITEMS,
};
const RANK_HISTORY_EVENT_ROW_FIELDS: &[Field] = &[
    field("heldEventId", &ID),
    field("firstPlayedAt", &NULLABLE_ID),
    field("matchCount", &COUNT),
    field(
        "ranks",
        &Schema::Array {
            item: &RANK,
            maximum: MAX_ITEMS,
        },
    ),
    field("eventAverageRank", &NUMBER),
    field("eventAverageRankDelta", &NULLABLE_NUMBER),
    field("eventRankDelta", &NULLABLE_I32),
    field("cumulativeAverageBefore", &NULLABLE_NUMBER),
    field("cumulativeAverageAfter", &NUMBER),
    field("cumulativeAverageDelta", &NULLABLE_NUMBER),
    field("changeDirection", &CHANGE_DIRECTION),
];
const RANK_HISTORY_EVENT_ROW: Schema = Schema::Object(RANK_HISTORY_EVENT_ROW_FIELDS);
const RANK_HISTORY_EVENT_ROWS: Schema = Schema::Array {
    item: &RANK_HISTORY_EVENT_ROW,
    maximum: MAX_ITEMS,
};
const RANK_HISTORY_FIELDS: &[Field] = &[
    field(
        "kind",
        &Schema::StringEnum(&[DrilldownMetric::RankAverageHistory.payload_kind()]),
    ),
    field("summary", &RANK_HISTORY_SUMMARY),
    field("matchRows", &RANK_HISTORY_MATCH_ROWS),
    field("eventRows", &RANK_HISTORY_EVENT_ROWS),
];
const RANK_HISTORY: Schema = Schema::Object(RANK_HISTORY_FIELDS);

const PLAY_ORDER_COUNT_FIELDS: &[Field] =
    &[field("playOrder", &PLAY_ORDER), field("matchCount", &COUNT)];
const PLAY_ORDER_COUNT: Schema = Schema::Object(PLAY_ORDER_COUNT_FIELDS);
const PLAY_ORDER_COUNTS: Schema = Schema::Array {
    item: &PLAY_ORDER_COUNT,
    maximum: 4,
};
const PLAY_ORDER_SUMMARY_FIELDS: &[Field] = &[
    field("targetCount", &COUNT),
    field("currentAverageRank", &NULLABLE_NUMBER),
    field("bestPlayOrder", &NULLABLE_RANK),
    field("bestPlayOrderAverageRank", &NULLABLE_NUMBER),
    field("worstPlayOrder", &NULLABLE_RANK),
    field("worstPlayOrderAverageRank", &NULLABLE_NUMBER),
    field("spread", &NULLABLE_NUMBER),
    field("countsByPlayOrder", &PLAY_ORDER_COUNTS),
    field("qualityStatus", &QUALITY),
];
const PLAY_ORDER_SUMMARY: Schema = Schema::Object(PLAY_ORDER_SUMMARY_FIELDS);
const PLAY_ORDER_SERIES_ROW_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("matchIndex", &INDEX),
    field("matchId", &ID),
    field("playedAt", &ID),
    field("heldEventId", &ID),
    field("matchNoInEvent", &I32),
    field("playOrder", &PLAY_ORDER),
    field("rank", &RANK),
    field("occurrenceIndex", &INDEX),
    field("cumulativeAverageRank", &NUMBER),
    field("previousCumulativeAverageRank", &NULLABLE_NUMBER),
    field("changeDirection", &CHANGE_DIRECTION),
];
const PLAY_ORDER_SERIES_ROW: Schema = Schema::Object(PLAY_ORDER_SERIES_ROW_FIELDS);
const PLAY_ORDER_SERIES_ROWS: Schema = Schema::Array {
    item: &PLAY_ORDER_SERIES_ROW,
    maximum: MAX_ITEMS,
};
const RANK_CELL_FIELDS: &[Field] = &[
    field("rank", &RANK),
    field("count", &COUNT),
    field("rate", &NULLABLE_RATE),
];
const RANK_CELL: Schema = Schema::Object(RANK_CELL_FIELDS);
const RANK_CELLS: Schema = Schema::Array {
    item: &RANK_CELL,
    maximum: 4,
};
const PLAY_ORDER_ROW_FIELDS: &[Field] = &[
    field("playOrder", &PLAY_ORDER),
    field("targetCount", &COUNT),
    field("rankAverage", &NULLABLE_NUMBER),
    field("rankDistribution", &RANK_CELLS),
    field("podiumCount", &COUNT),
    field("podiumRate", &NULLABLE_RATE),
    field("lowerHalfCount", &COUNT),
    field("lowerHalfRate", &NULLABLE_RATE),
    field("baselineRankAverage", &NULLABLE_NUMBER),
    field("baselineDelta", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
];
const PLAY_ORDER_ROW: Schema = Schema::Object(PLAY_ORDER_ROW_FIELDS);
const PLAY_ORDER_ROWS: Schema = Schema::Array {
    item: &PLAY_ORDER_ROW,
    maximum: 4,
};
const PLAY_ORDER_HISTORY_FIELDS: &[Field] = &[
    field(
        "kind",
        &Schema::StringEnum(&[DrilldownMetric::PlayOrderRankHistory.payload_kind()]),
    ),
    field("summary", &PLAY_ORDER_SUMMARY),
    field("seriesByPlayOrder", &PLAY_ORDER_SERIES_ROWS),
    field("rows", &PLAY_ORDER_ROWS),
];
const PLAY_ORDER_HISTORY: Schema = Schema::Object(PLAY_ORDER_HISTORY_FIELDS);

const REASON_CODE: Schema = Schema::StringEnum(&[
    "insufficient_matches",
    "insufficient_events",
    "model_not_better",
    "unstable_signals",
    "model_not_converged",
    "calculation_failed",
    "invalid_dataset",
]);
const REASON_CODES: Schema = Schema::Array {
    item: &REASON_CODE,
    maximum: 4,
};
const MATCH_RECORD_EVIDENCE_FIELDS: &[Field] = &[
    field("revenueManYen", &I32),
    field("destinationCount", &I32),
    field("plusStationCount", &I32),
    field("minusStationCount", &I32),
    field("cardStationCount", &I32),
    field("cardShopCount", &I32),
    field("ginjiCount", &I32),
];
const MATCH_RECORD_EVIDENCE: Schema = Schema::Object(MATCH_RECORD_EVIDENCE_FIELDS);

const GAP_REASON_CODE: Schema = Schema::StringEnum(&["insufficient_matches"]);
const GAP_REASON_CODES: Schema = Schema::Array {
    item: &GAP_REASON_CODE,
    maximum: 1,
};
const GAP_ITEM: Schema = Schema::StringEnum(&[
    Item::CardShop.code(),
    Item::PlusStation.code(),
    Item::CardStation.code(),
    Item::MinusStation.code(),
    Item::Ginji.code(),
]);
const GAP_VARIABLE: Schema = Schema::StringEnum(&[
    Variable::RevenueShare.code(),
    Variable::TotalAssets.code(),
    Item::CardShop.code(),
    Item::PlusStation.code(),
    Item::CardStation.code(),
    Item::MinusStation.code(),
    Item::Ginji.code(),
]);
const GAP_SIGNAL: Schema = Schema::Nullable(&Schema::StringEnum(&["trend", "hint", "chance"]));
const GAP_RANK: Schema = Schema::NumberRange {
    minimum: 1.0,
    maximum: 4.0,
};
const NULLABLE_GAP_RANK: Schema = Schema::Nullable(&GAP_RANK);
const GAP: Schema = Schema::NumberRange {
    minimum: -3.0,
    maximum: 3.0,
};
const NULLABLE_GAP: Schema = Schema::Nullable(&GAP);
const NULLABLE_BAND: Schema = Schema::Nullable(&Schema::NumberRange {
    minimum: 0.0,
    maximum: 3.0,
});
const NON_NEGATIVE_COUNT: Schema = Schema::Integer {
    minimum: 0,
    maximum: 2_147_483_647,
};
const GAP_SUMMARY_FIELDS: &[Field] = &[
    field("count", &COUNT),
    field("share", &RATE),
    field("expectedRank", &NULLABLE_GAP_RANK),
    field("averageRank", &NULLABLE_GAP_RANK),
    field("meanGap", &NULLABLE_GAP),
    field("quality", &QUALITY),
    field("signal", &GAP_SIGNAL),
    field("band", &NULLABLE_BAND),
];
const GAP_SUMMARY: Schema = Schema::Object(GAP_SUMMARY_FIELDS);
const GAP_MEMBER_SUMMARY: Schema = Schema::MergedObject(&[MEMBER_REF_FIELDS, GAP_SUMMARY_FIELDS]);
const GAP_MEMBER_SUMMARIES: Schema = Schema::Array {
    item: &GAP_MEMBER_SUMMARY,
    maximum: 4,
};
const GAP_LAYER_FIELDS: &[Field] = &[
    field("revenueRank", &RANK),
    field(
        "destinationLevels",
        &Schema::Array {
            item: &Schema::Integer {
                minimum: 0,
                maximum: 2,
            },
            maximum: 3,
        },
    ),
    field("count", &COUNT),
    field("expectedRank", &GAP_RANK),
];
const GAP_LAYER: Schema = Schema::Object(GAP_LAYER_FIELDS);
const GAP_LEVEL_FIELDS: &[Field] = &[
    field("minimumCount", &NON_NEGATIVE_COUNT),
    field("maximumCount", &Schema::Nullable(&NON_NEGATIVE_COUNT)),
    field("overall", &GAP_SUMMARY),
    field("byPlayer", &GAP_MEMBER_SUMMARIES),
];
const GAP_LEVEL: Schema = Schema::Object(GAP_LEVEL_FIELDS);
const GAP_BACKGROUND_VALUE: Schema =
    Schema::Object(&[field("value", &NUMBER), field("marked", &BOOL)]);
const GAP_BACKGROUND_ROW: Schema = Schema::Object(&[
    field(
        "levelIndex",
        &Schema::Count {
            minimum: 0,
            maximum: 2,
        },
    ),
    field(
        "values",
        &Schema::Array {
            item: &GAP_BACKGROUND_VALUE,
            maximum: 6,
        },
    ),
]);
const GAP_BACKGROUND_FIELDS: &[Field] = &[
    field("summary", &Schema::String { non_empty: true }),
    field(
        "variables",
        &Schema::Array {
            item: &GAP_VARIABLE,
            maximum: 6,
        },
    ),
    field(
        "rows",
        &Schema::Array {
            item: &GAP_BACKGROUND_ROW,
            maximum: expected_rank_gap::MAXIMUM_LEVEL_COUNT,
        },
    ),
];
const GAP_BACKGROUND: Schema = Schema::Object(GAP_BACKGROUND_FIELDS);
const GAP_ITEM_FIELDS: &[Field] = &[
    field("item", &GAP_ITEM),
    field(
        "conclusion",
        &Schema::Nullable(&Schema::String { non_empty: true }),
    ),
    field(
        "levels",
        &Schema::Array {
            item: &GAP_LEVEL,
            maximum: expected_rank_gap::MAXIMUM_LEVEL_COUNT,
        },
    ),
    field("background", &Schema::Nullable(&GAP_BACKGROUND)),
];
const GAP_ITEM_ROW: Schema = Schema::Object(GAP_ITEM_FIELDS);
const EXPECTED_RANK_GAP_FIELDS: &[Field] = &[
    field("status", &QUALITY),
    field("reasonCodes", &GAP_REASON_CODES),
    field("matchCount", &COUNT),
    field(
        "permutationCount",
        &Schema::ExactCount(expected_rank_gap::PERMUTATION_COUNT),
    ),
    field("hasMergedLayers", &BOOL),
    field(
        "layers",
        &Schema::Array {
            item: &GAP_LAYER,
            maximum: 12,
        },
    ),
    field("players", &GAP_MEMBER_SUMMARIES),
    field(
        "items",
        &Schema::Array {
            item: &GAP_ITEM_ROW,
            maximum: Item::ALL.len(),
        },
    ),
];
const EXPECTED_RANK_GAP: Schema = Schema::Object(EXPECTED_RANK_GAP_FIELDS);

const GAP_EVIDENCE_ROW_FIELDS: &[Field] = &[
    field("matchIndex", &INDEX),
    field("matchId", &ID),
    field("heldEventId", &ID),
    field("matchNoInEvent", &I32),
    field("playedAt", &ID),
    field("revenueRank", &RANK),
    field("expectedRank", &GAP_RANK),
    field("actualRank", &RANK),
    field("gap", &GAP),
    field("evidence", &MATCH_RECORD_EVIDENCE),
];
const GAP_EVIDENCE_ROW: Schema = Schema::Object(GAP_EVIDENCE_ROW_FIELDS);
const GAP_EVIDENCE_ROWS: Schema = Schema::Array {
    item: &GAP_EVIDENCE_ROW,
    maximum: expected_rank_gap::EVIDENCE_LIMIT,
};
const GAP_EVIDENCE_SUMMARY_FIELDS: &[Field] = &[
    field("status", &QUALITY),
    field("matchCount", &COUNT),
    field("aboveCount", &COUNT),
    field("belowCount", &COUNT),
];
const GAP_EVIDENCE_SUMMARY: Schema = Schema::Object(GAP_EVIDENCE_SUMMARY_FIELDS);
const GAP_EVIDENCE_DRILLDOWN_FIELDS: &[Field] = &[
    field(
        "kind",
        &Schema::StringEnum(&[DrilldownMetric::ExpectedRankGapEvidence.payload_kind()]),
    ),
    field("summary", &GAP_EVIDENCE_SUMMARY),
    field("above", &GAP_EVIDENCE_ROWS),
    field("below", &GAP_EVIDENCE_ROWS),
];
const GAP_EVIDENCE_DRILLDOWN: Schema = Schema::Object(GAP_EVIDENCE_DRILLDOWN_FIELDS);

const CONTEXT_PLAYER_FIELDS: &[Field] = &[
    field("playOrder", &PLAY_ORDER),
    field("destinationCount", &I32),
    field("minusStationCount", &I32),
    field("cardShopCount", &I32),
    field("memberId", &ID),
    field("rank", &RANK),
    field("totalAssetsManYen", &I32),
    field("revenueManYen", &I32),
    field("revenueRank", &NULLABLE_NUMBER),
    field("revenueAssetRate", &NULLABLE_NUMBER),
    field("previousRank", &NULLABLE_RANK),
    field("cumulativeAverageBefore", &NULLABLE_NUMBER),
    field("cumulativeAverageAfter", &NUMBER),
    field("cumulativeAverageDelta", &NULLABLE_NUMBER),
    field("cumulativeAverageDirection", &CHANGE_DIRECTION),
];
const CONTEXT_PLAYER: Schema = Schema::Object(CONTEXT_PLAYER_FIELDS);
const CONTEXT_PLAYERS: Schema = Schema::Array {
    item: &CONTEXT_PLAYER,
    maximum: 4,
};
const METRIC_EVIDENCE_FIELDS: &[Field] = &[
    field("metricId", &ID),
    field("unit", &Schema::StringEnum(&["count"])),
    field("value", &NULLABLE_NUMBER),
    field("denominator", &Schema::Nullable(&COUNT)),
    field("qualityStatus", &QUALITY),
];
const METRIC_EVIDENCE: Schema = Schema::Object(METRIC_EVIDENCE_FIELDS);
const METRIC_EVIDENCE_ARRAY: Schema = Schema::Array {
    item: &METRIC_EVIDENCE,
    maximum: 8,
};
const FEATURE_CODE: Schema = Schema::StringEnum(&[
    "close_finish",
    "asset_blowout",
    "revenue_top_no_win",
    "ginji_storm",
    "negative_assets",
    "no_destination",
]);
const FEATURE_SOURCE: Schema = Schema::StringEnum(&["match"]);
const FEATURE_TONE: Schema = Schema::StringEnum(&["neutral", "notice"]);
const CONTEXT_FEATURE_FIELDS: &[Field] = &[
    field("featureCode", &FEATURE_CODE),
    field("source", &FEATURE_SOURCE),
    field("priority", &I32),
    field("tone", &FEATURE_TONE),
    field("memberIds", &IDS),
    field("evidence", &METRIC_EVIDENCE_ARRAY),
];
const CONTEXT_FEATURE: Schema = Schema::Object(CONTEXT_FEATURE_FIELDS);
const CONTEXT_FEATURES: Schema = Schema::Array {
    item: &CONTEXT_FEATURE,
    maximum: 6,
};
const CONTEXT_MATCH_FIELDS: &[Field] = &[
    field("eventIndex", &INDEX),
    field("matchIndex", &INDEX),
    field("playedAt", &NULLABLE_ID),
    field("players", &CONTEXT_PLAYERS),
    field("focusedItemIds", &IDS),
    field("features", &CONTEXT_FEATURES),
];
const CONTEXT_MATCH: Schema = Schema::Object(CONTEXT_MATCH_FIELDS);

const AGGREGATE_SUMMARY_FIELDS: &[Field] = &[
    field("leaderMemberIds", &IDS),
    field("averageRankSpread", &NULLABLE_NUMBER),
    field(
        "rankSpreadSignal",
        &Schema::StringEnum(&["insufficient", "flat", "small", "visible", "large"]),
    ),
    field("totalGinjiCount", &COUNT),
    field("quality", &QUALITY_SUMMARY),
];
const AGGREGATE_SUMMARY: Schema = Schema::Object(AGGREGATE_SUMMARY_FIELDS);
const PLAYER_RANK_FIELDS: &[Field] = &[
    field("average", &NULLABLE_NUMBER),
    field("standardDeviation", &NULLABLE_NUMBER),
    field("distribution", &RANK_CELLS),
];
const PLAYER_RANK: Schema = Schema::Object(PLAYER_RANK_FIELDS);
const PLAYER_ASSETS_FIELDS: &[Field] = &[
    field("max", &NULLABLE_I32),
    field("min", &NULLABLE_I32),
    field("average", &NULLABLE_NUMBER),
    field("median", &NULLABLE_NUMBER),
];
const PLAYER_ASSETS: Schema = Schema::Object(PLAYER_ASSETS_FIELDS);
const PLAYER_REVENUE_FIELDS: &[Field] = &[
    field("max", &NULLABLE_I32),
    field("average", &NULLABLE_NUMBER),
    field("median", &NULLABLE_NUMBER),
];
const PLAYER_REVENUE: Schema = Schema::Object(PLAYER_REVENUE_FIELDS);
const COUNT_RATE_FIELDS: &[Field] = &[field("count", &COUNT), field("rate", &NULLABLE_RATE)];
const COUNT_RATE: Schema = Schema::Object(COUNT_RATE_FIELDS);
const PLAY_ORDER_METRIC_ROW_FIELDS: &[Field] = &[
    field("playOrder", &PLAY_ORDER),
    field("matchCount", &COUNT),
    field("rankAverage", &NULLABLE_NUMBER),
    field("assetsAverage", &NULLABLE_NUMBER),
    field("revenueAverage", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
];
const PLAY_ORDER_METRIC_ROW: Schema = Schema::Object(PLAY_ORDER_METRIC_ROW_FIELDS);
const PLAY_ORDER_METRIC_ROWS: Schema = Schema::Array {
    item: &PLAY_ORDER_METRIC_ROW,
    maximum: 4,
};
const PLAY_ORDER_METRICS_FIELDS: &[Field] = &[
    field("assetsDiff", &NULLABLE_NUMBER),
    field("revenueDiff", &NULLABLE_NUMBER),
    field("assetsIndex", &NULLABLE_NUMBER),
    field("revenueIndex", &NULLABLE_NUMBER),
    field("breakdown", &PLAY_ORDER_METRIC_ROWS),
];
const PLAY_ORDER_METRICS: Schema = Schema::Object(PLAY_ORDER_METRICS_FIELDS);
const GINJI_FIELDS: &[Field] = &[
    field("count", &COUNT),
    field("encounterMatches", &COUNT),
    field("encounterRate", &NULLABLE_RATE),
    field("multiEncounterMatchCount", &COUNT),
    field("maxInSingleMatch", &I32),
    field("resilienceRankAverage", &NULLABLE_NUMBER),
    field("resilienceAssetsAverage", &NULLABLE_NUMBER),
    field("resilienceRevenueAverage", &NULLABLE_NUMBER),
];
const GINJI: Schema = Schema::Object(GINJI_FIELDS);
const NON_REVENUE_FIELDS: &[Field] = &[
    field("rankDelta", &NULLABLE_NUMBER),
    field("highRevenueNoWinCount", &COUNT),
    field("highRevenueTopCount", &COUNT),
    field("highRevenueNoWinRate", &NULLABLE_RATE),
];
const NON_REVENUE: Schema = Schema::Object(NON_REVENUE_FIELDS);
const DESTINATION_FIELDS: &[Field] = &[
    field("conversionDelta", &NULLABLE_NUMBER),
    field("dependenceScore", &NULLABLE_NUMBER),
    field("upperTargetCount", &COUNT),
    field("lowerTargetCount", &COUNT),
];
const DESTINATION: Schema = Schema::Object(DESTINATION_FIELDS);
const CONDITIONAL_OUTCOME_FIELDS: &[Field] = &[
    field("targetCount", &COUNT),
    field("winCount", &COUNT),
    field("winRate", &NULLABLE_RATE),
    field("podiumCount", &COUNT),
    field("podiumRate", &NULLABLE_RATE),
    field("lowerHalfCount", &COUNT),
    field("lowerHalfRate", &NULLABLE_RATE),
    field("rankDistribution", &RANK_CELLS),
    field("qualityStatus", &QUALITY),
];
const CONDITIONAL_OUTCOME: Schema = Schema::Object(CONDITIONAL_OUTCOME_FIELDS);
const REVENUE_OUTCOME_FIELDS: &[Field] = &[
    field("top", &CONDITIONAL_OUTCOME),
    field("lowRevenue", &CONDITIONAL_OUTCOME),
    field("nonTopWinCount", &COUNT),
];
const REVENUE_OUTCOME: Schema = Schema::Object(REVENUE_OUTCOME_FIELDS);
const DESTINATION_OUTCOME_FIELDS: &[Field] = &[
    field("top", &CONDITIONAL_OUTCOME),
    field("lowDestination", &CONDITIONAL_OUTCOME),
    field("zeroDestination", &CONDITIONAL_OUTCOME),
];
const DESTINATION_OUTCOME: Schema = Schema::Object(DESTINATION_OUTCOME_FIELDS);
const PLAYER_METRICS_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("denominator", &COUNT),
    field("qualityStatus", &QUALITY),
    field("rank", &PLAYER_RANK),
    field("assets", &PLAYER_ASSETS),
    field("revenue", &PLAYER_REVENUE),
    field("podium", &COUNT_RATE),
    field("lowerHalf", &COUNT_RATE),
    field("playOrder", &PLAY_ORDER_METRICS),
    field("ginji", &GINJI),
    field("nonRevenue", &NON_REVENUE),
    field("destination", &DESTINATION),
    field("revenueOutcome", &REVENUE_OUTCOME),
    field("destinationOutcome", &DESTINATION_OUTCOME),
];
const PLAYER_METRICS: Schema = Schema::Object(PLAYER_METRICS_FIELDS);
const PLAYER_METRICS_ARRAY: Schema = Schema::Array {
    item: &PLAYER_METRICS,
    maximum: 4,
};

const DISTRIBUTION_CELL_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("rank", &RANK),
    field("count", &COUNT),
    field("rate", &NULLABLE_RATE),
];
const DISTRIBUTION_CELL: Schema = Schema::Object(DISTRIBUTION_CELL_FIELDS);
const DISTRIBUTION_CELLS: Schema = Schema::Array {
    item: &DISTRIBUTION_CELL,
    maximum: 4,
};
const RANK_DISTRIBUTION_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("total", &COUNT),
    field("qualityStatus", &QUALITY),
    field("cells", &DISTRIBUTION_CELLS),
];
const RANK_DISTRIBUTION: Schema = Schema::Object(RANK_DISTRIBUTION_FIELDS);
const RANK_DISTRIBUTIONS: Schema = Schema::Array {
    item: &RANK_DISTRIBUTION,
    maximum: 4,
};
const RECENT_RANK_ROW_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("matchId", &ID),
    field("playedAt", &ID),
    field("rank", &RANK),
];
const RECENT_RANK_ROW: Schema = Schema::Object(RECENT_RANK_ROW_FIELDS);
const RECENT_RANK_ROWS: Schema = Schema::Array {
    item: &RECENT_RANK_ROW,
    maximum: 20,
};
const RECENT_RANK_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("windowSize", &COUNT),
    field("targetCount", &COUNT),
    field("usedFallback", &BOOL),
    field("qualityStatus", &QUALITY),
    field("averageRank", &NULLABLE_NUMBER),
    field("podiumRate", &NULLABLE_RATE),
    field("winStreak", &COUNT),
    field("podiumStreak", &COUNT),
    field("lowerHalfStreak", &COUNT),
    field("rows", &RECENT_RANK_ROWS),
];
const RECENT_RANK: Schema = Schema::Object(RECENT_RANK_FIELDS);
const RECENT_RANKS: Schema = Schema::Array {
    item: &RECENT_RANK,
    maximum: 4,
};
const STRATEGY_POINT_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("matchIndex", &INDEX),
    field("matchId", &ID),
    field("playedAt", &ID),
    field("memberId", &ID),
    field("rank", &RANK),
    field("totalAssetsManYen", &I32),
    field("revenueManYen", &I32),
    field("revenueAssetRate", &NULLABLE_NUMBER),
    field("assetRank", &NULLABLE_NUMBER),
    field("revenueRank", &NULLABLE_NUMBER),
];
const STRATEGY_POINT: Schema = Schema::Object(STRATEGY_POINT_FIELDS);
const STRATEGY_POINTS: Schema = Schema::Array {
    item: &STRATEGY_POINT,
    maximum: MAX_ITEMS,
};
const STRATEGY_SCATTER_FIELDS: &[Field] = &[field("points", &STRATEGY_POINTS)];
const STRATEGY_SCATTER: Schema = Schema::Object(STRATEGY_SCATTER_FIELDS);

const PLAY_ORDER_SIGNAL: Schema = Schema::StringEnum(&[
    "no_target",
    "insufficient",
    "flat",
    "hint",
    "visible",
    "large",
]);
const PLAY_ORDER_COMPARISON_CELL_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("playOrder", &PLAY_ORDER),
    field("targetCount", &COUNT),
    field("rankAverage", &NULLABLE_NUMBER),
    field("podiumRate", &NULLABLE_RATE),
    field("qualityStatus", &QUALITY),
    field("relativeIntensity", &INTENSITY),
];
const PLAY_ORDER_COMPARISON_CELL: Schema = Schema::Object(PLAY_ORDER_COMPARISON_CELL_FIELDS);
const PLAY_ORDER_COMPARISON_CELLS: Schema = Schema::Array {
    item: &PLAY_ORDER_COMPARISON_CELL,
    maximum: 4,
};
const PLAY_ORDER_COMPARISON_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("bestPlayOrder", &NULLABLE_RANK),
    field("worstPlayOrder", &NULLABLE_RANK),
    field("spread", &NULLABLE_NUMBER),
    field("signal", &PLAY_ORDER_SIGNAL),
    field("cells", &PLAY_ORDER_COMPARISON_CELLS),
];
const PLAY_ORDER_COMPARISON: Schema = Schema::Object(PLAY_ORDER_COMPARISON_FIELDS);
const PLAY_ORDER_COMPARISONS: Schema = Schema::Array {
    item: &PLAY_ORDER_COMPARISON,
    maximum: 4,
};
const REVENUE_CONVERSION_CELL_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("revenueRank", &RANK),
    field("finalRank", &RANK),
    field("count", &COUNT),
    field("rate", &NULLABLE_RATE),
    field("hasRevenueTie", &BOOL),
    field("relativeIntensity", &INTENSITY),
];
const REVENUE_CONVERSION_CELL: Schema = Schema::Object(REVENUE_CONVERSION_CELL_FIELDS);
const REVENUE_CONVERSION_CELLS: Schema = Schema::Array {
    item: &REVENUE_CONVERSION_CELL,
    maximum: 16,
};
const REVENUE_CONVERSION_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("cells", &REVENUE_CONVERSION_CELLS),
];
const REVENUE_CONVERSION: Schema = Schema::Object(REVENUE_CONVERSION_FIELDS);
const REVENUE_CONVERSIONS: Schema = Schema::Array {
    item: &REVENUE_CONVERSION,
    maximum: 4,
};

const TREND_KIND: Schema = Schema::StringEnum(&[
    "rank_cumulative_average",
    "rank_cumulative_standard_deviation",
    "podium_cumulative_rate",
    "lower_half_cumulative_rate",
    "ginji_cumulative_count",
]);
const TREND_POINT_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("index", &INDEX),
    field("matchId", &ID),
    field("playedAt", &ID),
    field("value", &NUMBER),
];
const TREND_POINT: Schema = Schema::Object(TREND_POINT_FIELDS);
const TREND_POINTS: Schema = Schema::Array {
    item: &TREND_POINT,
    maximum: MAX_ITEMS,
};
const TREND_FIELDS: &[Field] = &[
    field("kind", &TREND_KIND),
    field("memberId", &ID),
    field("points", &TREND_POINTS),
];
const TREND: Schema = Schema::Object(TREND_FIELDS);
const TRENDS: Schema = Schema::Array {
    item: &TREND,
    maximum: 20,
};
const HISTOGRAM_BIN_FIELDS: &[Field] = &[
    field("index", &INDEX),
    field("lowerInclusive", &I32),
    field("upperExclusive", &NULLABLE_I32),
    field("label", &ID),
];
const HISTOGRAM_BIN: Schema = Schema::Object(HISTOGRAM_BIN_FIELDS);
const HISTOGRAM_BINS: Schema = Schema::Array {
    item: &HISTOGRAM_BIN,
    maximum: 7,
};
const COUNTS: Schema = Schema::Array {
    item: &COUNT,
    maximum: 7,
};
const HISTOGRAM_SERIES_FIELDS: &[Field] = &[field("memberId", &ID), field("counts", &COUNTS)];
const HISTOGRAM_SERIES_ENTRY: Schema = Schema::Object(HISTOGRAM_SERIES_FIELDS);
const HISTOGRAM_SERIES: Schema = Schema::Array {
    item: &HISTOGRAM_SERIES_ENTRY,
    maximum: 4,
};
const HISTOGRAM_FIELDS: &[Field] = &[
    field("bins", &HISTOGRAM_BINS),
    field("series", &HISTOGRAM_SERIES),
];
const HISTOGRAM: Schema = Schema::Object(HISTOGRAM_FIELDS);
const HISTOGRAMS_FIELDS: &[Field] = &[field("assets", &HISTOGRAM), field("revenue", &HISTOGRAM)];
const HISTOGRAMS: Schema = Schema::Object(HISTOGRAMS_FIELDS);

const HEAD_SIGNAL: Schema = Schema::StringEnum(&[
    "no_target",
    "reference",
    "neutral",
    "slight_advantage",
    "strong_advantage",
    "slight_disadvantage",
    "strong_disadvantage",
]);
const SELF_SIGNAL: Schema = Schema::StringEnum(&["self"]);
const SELF_HEAD_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("subjectMemberId", &ID),
    field("opponentMemberId", &ID),
    field("matchCount", &COUNT),
    field("betterRankCount", &COUNT),
    field("betterRankRate", &NULLABLE_RATE),
    field("averageRankDiff", &NULLABLE_NUMBER),
    field("averageAssetsDiff", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
    field("signal", &SELF_SIGNAL),
    field("relativeIntensity", &INTENSITY),
];
const SELF_HEAD: Schema = Schema::Object(SELF_HEAD_FIELDS);
const HEAD_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("subjectMemberId", &ID),
    field("opponentMemberId", &ID),
    field("matchCount", &COUNT),
    field("sampleMaturity", &Schema::StringEnum(&["early", "mature"])),
    field("betterRankCount", &COUNT),
    field("betterRankRate", &NULLABLE_RATE),
    field("averageRankDiff", &NULLABLE_NUMBER),
    field("averageAssetsDiff", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
    field("signal", &HEAD_SIGNAL),
    field("relativeIntensity", &INTENSITY),
];
const HEAD: Schema = Schema::Object(HEAD_FIELDS);
const HEAD_ENTRY: Schema = Schema::OneOf(&[&SELF_HEAD, &HEAD]);
const HEAD_ENTRIES: Schema = Schema::Array {
    item: &HEAD_ENTRY,
    maximum: 16,
};
const HEAD_TO_HEAD_FIELDS: &[Field] = &[field("entries", &HEAD_ENTRIES)];
const HEAD_TO_HEAD: Schema = Schema::Object(HEAD_TO_HEAD_FIELDS);

const MOMENTUM_SIGNAL: Schema = Schema::StringEnum(&[
    "strength",
    "risk",
    "none",
    "insufficient",
    "strength_hint",
    "risk_hint",
]);
const MOMENTUM_RATE_FIELDS: &[Field] = &[
    field("targetCount", &COUNT),
    field("successCount", &COUNT),
    field("rate", &NULLABLE_RATE),
    field("baselineRate", &NULLABLE_RATE),
    field("deltaFromBaseline", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
    field("signal", &MOMENTUM_SIGNAL),
];
const MOMENTUM_RATE: Schema = Schema::Object(MOMENTUM_RATE_FIELDS);
const MOMENTUM_CELL_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("previousRank", &RANK),
    field("nextRank", &RANK),
    field("targetCount", &COUNT),
    field("count", &COUNT),
    field("rate", &NULLABLE_RATE),
    field("qualityStatus", &QUALITY),
    field("relativeIntensity", &INTENSITY),
];
const MOMENTUM_CELL: Schema = Schema::Object(MOMENTUM_CELL_FIELDS);
const MOMENTUM_CELLS: Schema = Schema::Array {
    item: &MOMENTUM_CELL,
    maximum: 16,
};
const MOMENTUM_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("denominator", &COUNT),
    field("transitionCount", &COUNT),
    field("afterLower", &MOMENTUM_RATE),
    field("afterFourth", &MOMENTUM_RATE),
    field("afterPodium", &MOMENTUM_RATE),
    field("cells", &MOMENTUM_CELLS),
];
const MOMENTUM: Schema = Schema::Object(MOMENTUM_FIELDS);
const MOMENTUM_ARRAY: Schema = Schema::Array {
    item: &MOMENTUM,
    maximum: 4,
};

const NULLABLE_PROFILE: Schema = Schema::Nullable(&Schema::StringEnum(&[
    "steady_leader",
    "swing_leader",
    "steady_chaser",
    "swing_chaser",
]));
const NULLABLE_STRATEGY: Schema = Schema::Nullable(&Schema::StringEnum(&[
    "property_focused",
    "card_focused",
    "balanced",
]));
const PERFORMANCE_ENTRY_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("rankStandardDeviation", &NULLABLE_NUMBER),
    field("averageRankScore", &NULLABLE_NUMBER),
    field("averageRevenueAssetRate", &NULLABLE_NUMBER),
    field("profileKind", &NULLABLE_PROFILE),
    field("strategyKind", &NULLABLE_STRATEGY),
    field("qualityStatus", &QUALITY),
];
const PERFORMANCE_ENTRY: Schema = Schema::Object(PERFORMANCE_ENTRY_FIELDS);
const PERFORMANCE_ENTRIES: Schema = Schema::Array {
    item: &PERFORMANCE_ENTRY,
    maximum: 4,
};
const PERFORMANCE_FIELDS: &[Field] = &[
    field("rankStandardDeviationMedian", &NULLABLE_NUMBER),
    field("averageRankScoreMedian", &NULLABLE_NUMBER),
    field("averageRevenueAssetRateMedian", &NULLABLE_NUMBER),
    field("entries", &PERFORMANCE_ENTRIES),
];
const PERFORMANCE: Schema = Schema::Object(PERFORMANCE_FIELDS);

const ASSET_PRIMARY: Schema = Schema::StringEnum(&[
    "asset_explosion",
    "high_risk_breakthrough",
    "close_collector",
    "steady_accumulator",
    "upper_chaser",
    "balanced",
]);
const NULLABLE_ASSET_PRIMARY: Schema = Schema::Nullable(&ASSET_PRIMARY);
const ASSET_SHAPE: Schema = Schema::StringEnum(&[
    "two_tailed",
    "upper_side",
    "lower_tail",
    "thin_right_tail",
    "right_tail",
    "middle_heavy",
]);
const NULLABLE_ASSET_SHAPE: Schema = Schema::Nullable(&ASSET_SHAPE);
const ASSET_TAG: Schema = Schema::StringEnum(&[
    "high_variance",
    "mobility_collecting",
    "upper_chaser",
    "property_base",
    "downside_risk",
    "card_base",
    "close_finish",
]);
const ASSET_TAGS: Schema = Schema::Array {
    item: &ASSET_TAG,
    maximum: 7,
};
const ASSET_EVIDENCE_KIND: Schema =
    Schema::StringEnum(&["high_asset_rate", "low_asset_rate", "win_rate"]);
const ASSET_EVIDENCE_TONE: Schema = Schema::StringEnum(&["strength", "risk", "neutral"]);
const ASSET_EVIDENCE_FIELDS: &[Field] = &[
    field("kind", &ASSET_EVIDENCE_KIND),
    field("value", &NULLABLE_RATE),
    field("tone", &ASSET_EVIDENCE_TONE),
];
const ASSET_EVIDENCE: Schema = Schema::Object(ASSET_EVIDENCE_FIELDS);
const ASSET_EVIDENCE_ARRAY: Schema = Schema::Array {
    item: &ASSET_EVIDENCE,
    maximum: 3,
};
const ASSET_METRICS_FIELDS: &[Field] = &[
    field("p10Assets", &NULLABLE_NUMBER),
    field("medianAssets", &NULLABLE_NUMBER),
    field("p90Assets", &NULLABLE_NUMBER),
    field("p90P10Spread", &NULLABLE_NUMBER),
    field("highAssetCount", &COUNT),
    field("highAssetRate", &NULLABLE_RATE),
    field("lowAssetCount", &COUNT),
    field("lowAssetRate", &NULLABLE_RATE),
    field("winCount", &COUNT),
    field("winRate", &NULLABLE_RATE),
    field("podiumRate", &NULLABLE_RATE),
    field("secondCount", &COUNT),
    field("secondRate", &NULLABLE_RATE),
    field("lowerHalfRate", &NULLABLE_RATE),
    field("winMedianAssets", &NULLABLE_NUMBER),
    field("winMedianMargin", &NULLABLE_NUMBER),
    field("secondMedianGap", &NULLABLE_NUMBER),
    field("lowerHalfMedianGap", &NULLABLE_NUMBER),
    field("blowoutWinCount", &COUNT),
    field("nearMissSecondCount", &COUNT),
    field("heavyLossCount", &COUNT),
    field("averageRevenueAssetRate", &NULLABLE_NUMBER),
    field("destinationAverage", &NULLABLE_NUMBER),
    field("destinationPositiveRate", &NULLABLE_RATE),
];
const ASSET_METRICS: Schema = Schema::Object(ASSET_METRICS_FIELDS);
const ASSET_ENTRY_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("targetCount", &COUNT),
    field("primaryKind", &NULLABLE_ASSET_PRIMARY),
    field("secondaryKind", &Schema::Nullable(&ASSET_TAG)),
    field("shapeKind", &NULLABLE_ASSET_SHAPE),
    field("tags", &ASSET_TAGS),
    field("qualityStatus", &QUALITY),
    field("evidence", &ASSET_EVIDENCE_ARRAY),
    field("metrics", &ASSET_METRICS),
];
const ASSET_ENTRY: Schema = Schema::Object(ASSET_ENTRY_FIELDS);
const ASSET_ENTRIES: Schema = Schema::Array {
    item: &ASSET_ENTRY,
    maximum: 4,
};
// Ranks come from the recorded result. Either player may have the higher assets.
const NULLABLE_ASSET_GAP: Schema = Schema::Nullable(&Schema::Integer {
    minimum: -4_294_967_295,
    maximum: 4_294_967_295,
});
const ASSET_STYLE_FIELDS: &[Field] = &[
    field("lowAssetThreshold", &NULLABLE_I32),
    field("highAssetThreshold", &NULLABLE_I32),
    field("blowoutWinThreshold", &NULLABLE_ASSET_GAP),
    field("nearMissSecondThreshold", &NULLABLE_ASSET_GAP),
    field("heavyLossThreshold", &NULLABLE_ASSET_GAP),
    field("entries", &ASSET_ENTRIES),
];
const ASSET_STYLE: Schema = Schema::Object(ASSET_STYLE_FIELDS);

const CARD_SHOP_KIND: Schema = Schema::StringEnum(&[
    "destination_with_shop",
    "destination_without_shop",
    "no_destination_with_shop",
    "no_destination_without_shop",
]);
const CARD_SHOP_QUADRANT_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("kind", &CARD_SHOP_KIND),
    field("targetCount", &COUNT),
    field("rate", &NULLABLE_RATE),
    field("averageRank", &NULLABLE_NUMBER),
    field("winRate", &NULLABLE_RATE),
    field("podiumRate", &NULLABLE_RATE),
    field("averageAssets", &NULLABLE_NUMBER),
    field("averageRevenue", &NULLABLE_NUMBER),
    field("qualityStatus", &QUALITY),
];
const CARD_SHOP_QUADRANT: Schema = Schema::Object(CARD_SHOP_QUADRANT_FIELDS);
const CARD_SHOP_QUADRANTS: Schema = Schema::Array {
    item: &CARD_SHOP_QUADRANT,
    maximum: 4,
};
const CARD_SHOP_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("denominator", &COUNT),
    field("cardShopMatchCount", &COUNT),
    field("cardShopRate", &NULLABLE_RATE),
    field("cardShopWithoutDestinationCount", &COUNT),
    field("cardShopWithoutDestinationRate", &NULLABLE_RATE),
    field("quadrants", &CARD_SHOP_QUADRANTS),
];
const CARD_SHOP: Schema = Schema::Object(CARD_SHOP_FIELDS);
const CARD_SHOPS: Schema = Schema::Array {
    item: &CARD_SHOP,
    maximum: 4,
};

const MATCH_FLAG: Schema = Schema::StringEnum(&[
    "revenue_top_no_win",
    "ginji_storm",
    "close_finish",
    "asset_blowout",
]);
const MATCH_FLAGS: Schema = Schema::Array {
    item: &MATCH_FLAG,
    maximum: 4,
};
const MATCH_DIGEST_ROW_FIELDS: &[Field] = &[
    field("itemId", &ID),
    field("matchIndex", &INDEX),
    field("matchId", &ID),
    field("playedAt", &ID),
    field("heldEventId", &ID),
    field("matchNoInEvent", &I32),
    field("assetGapFirstToSecond", &Schema::Nullable(&I64)),
    field("assetGapFirstToLast", &Schema::Nullable(&I64)),
    field("totalGinjiCount", &COUNT),
    field("revenueTopMemberIds", &IDS),
    field("winnerMemberId", &NULLABLE_ID),
    field("flags", &MATCH_FLAGS),
    field("qualityStatus", &QUALITY),
];
const MATCH_DIGEST_ROW: Schema = Schema::Object(MATCH_DIGEST_ROW_FIELDS);
const MATCH_DIGEST_ROWS: Schema = Schema::Array {
    item: &MATCH_DIGEST_ROW,
    maximum: 8,
};
const FLAG_COUNTS: Schema = Schema::StringMap(&COUNT);
const MATCH_DIGEST_FIELDS: &[Field] = &[
    field("totalCount", &COUNT),
    field("shownCount", &COUNT),
    field("hiddenCount", &COUNT),
    field("flagCounts", &FLAG_COUNTS),
    field("recent", &MATCH_DIGEST_ROWS),
];
const MATCH_DIGEST: Schema = Schema::Object(MATCH_DIGEST_FIELDS);
const MATCH_NO_PLAYER_FIELDS: &[Field] = &[
    field("memberId", &ID),
    field("targetCount", &COUNT),
    field("averageRank", &NULLABLE_NUMBER),
    field("podiumRate", &NULLABLE_RATE),
    field("qualityStatus", &QUALITY),
];
const MATCH_NO_PLAYER: Schema = Schema::Object(MATCH_NO_PLAYER_FIELDS);
const MATCH_NO_PLAYERS: Schema = Schema::Array {
    item: &MATCH_NO_PLAYER,
    maximum: 4,
};
const MATCH_NO_ENTRY_FIELDS: &[Field] = &[
    field("matchNoInEvent", &I32),
    field("category", &Schema::StringEnum(&["regular", "additional"])),
    field("players", &MATCH_NO_PLAYERS),
];
const MATCH_NO_ENTRY: Schema = Schema::Object(MATCH_NO_ENTRY_FIELDS);
const MATCH_NO_ENTRIES: Schema = Schema::Array {
    item: &MATCH_NO_ENTRY,
    maximum: MAX_ITEMS,
};
const MATCH_NO_FIELDS: &[Field] = &[field("entries", &MATCH_NO_ENTRIES)];
const MATCH_NO: Schema = Schema::Object(MATCH_NO_FIELDS);

const FOLD_SCORE_FIELDS: &[Field] = &[
    field("fold", &COUNT),
    field("heldEventCount", &COUNT),
    field("comparisonCount", &COUNT),
    field("baselineLogLoss", &NON_NEGATIVE_NUMBER),
    field("fullLogLoss", &NON_NEGATIVE_NUMBER),
    field("baselineBrierScore", &NON_NEGATIVE_NUMBER),
    field("fullBrierScore", &NON_NEGATIVE_NUMBER),
    field("fullModelImproved", &BOOL),
];
const FOLD_SCORE: Schema = Schema::Object(FOLD_SCORE_FIELDS);
const FOLD_SCORES: Schema = Schema::Array {
    item: &FOLD_SCORE,
    maximum: crate::outcome_model::FOLD_COUNT,
};
const CROWN_SHARE_FIELDS: &[Field] = &[field("memberId", &ID), field("share", &RATE)];
const CROWN_SHARE: Schema = Schema::Object(CROWN_SHARE_FIELDS);
const CROWN_SHARES: Schema = Schema::Array {
    item: &CROWN_SHARE,
    maximum: 4,
};
const CROWN_FIELDS: &[Field] = &[
    field("status", &QUALITY),
    field("bootstrapIterations", &COUNT),
    field("successfulIterations", &COUNT),
    field("leaderChangeCount", &COUNT),
    field("shares", &CROWN_SHARES),
];
const CROWN: Schema = Schema::Object(CROWN_FIELDS);
const RANK_ANALYSIS_FIELDS: &[Field] = &[
    field(
        "modelVersion",
        &Schema::StringEnum(&[crate::outcome_model::MODEL_VERSION]),
    ),
    field("status", &QUALITY),
    field("reasonCodes", &REASON_CODES),
    field("heldEventCount", &COUNT),
    field("matchCount", &COUNT),
    field("improvedFoldCount", &COUNT),
    field("requiredImprovedFoldCount", &COUNT),
    field("foldScores", &FOLD_SCORES),
    field("crownCertainty", &CROWN),
];
const RANK_ANALYSIS: Schema = Schema::Object(RANK_ANALYSIS_FIELDS);

const HIGHLIGHT_FIELDS: &[Field] = &[
    field("highlightId", &ID),
    field("metricId", &ID),
    field("leaderMemberIds", &IDS),
    field("value", &NUMBER),
    field("targetCount", &COUNT),
    field("qualityStatus", &QUALITY),
];
const HIGHLIGHT: Schema = Schema::Object(HIGHLIGHT_FIELDS);
const HIGHLIGHTS: Schema = Schema::Array {
    item: &HIGHLIGHT,
    maximum: 4,
};
const SOURCE_FIELDS: &[Field] = &[field("gameTitleId", &ID)];
const SOURCE: Schema = Schema::Object(SOURCE_FIELDS);

const AGGREGATE_BODY_FIELDS: &[Field] = &[
    field("players", &MEMBER_REFS),
    field("summary", &AGGREGATE_SUMMARY),
    field("metricsByPlayer", &PLAYER_METRICS_ARRAY),
    field("rankDistribution", &RANK_DISTRIBUTIONS),
    field("recentRanks", &RECENT_RANKS),
    field("strategyScatter", &STRATEGY_SCATTER),
    field("playOrderComparison", &PLAY_ORDER_COMPARISONS),
    field("revenueRankConversion", &REVENUE_CONVERSIONS),
    field("trends", &TRENDS),
    field("histograms", &HISTOGRAMS),
    field("headToHead", &HEAD_TO_HEAD),
    field("momentumSwitch", &MOMENTUM_ARRAY),
    field("performanceProfiles", &PERFORMANCE),
    field("assetStyleProfiles", &ASSET_STYLE),
    field("cardShopDestination", &CARD_SHOPS),
    field("matchDigest", &MATCH_DIGEST),
    field("matchNoInEvent", &MATCH_NO),
    field("rankAnalysis", &RANK_ANALYSIS),
    field("expectedRankGap", &EXPECTED_RANK_GAP),
    field("highlights", &HIGHLIGHTS),
    field("dataQuality", &DATA_QUALITY),
    field("source", &SOURCE),
];
const OWNER_COUNT: Schema = Schema::Integer {
    minimum: 0,
    maximum: 9_007_199_254_740_991,
};
const OWNER_AVERAGE: Schema = Schema::Object(&[field("average", &NULLABLE_NUMBER)]);
const OWNER_TOTAL: Schema = Schema::Object(&[
    field("count", &OWNER_COUNT),
    field("average", &NULLABLE_NUMBER),
]);
const OWNER_RANK_ENTRY: Schema = Schema::Object(&[
    field("rank", &RANK),
    field("count", &COUNT),
    field("rate", &NULLABLE_RATE),
]);
const OWNER_RANK: Schema = Schema::Object(&[
    field(
        "average",
        &Schema::Nullable(&Schema::NumberRange {
            minimum: 1.0,
            maximum: 4.0,
        }),
    ),
    field(
        "distribution",
        &Schema::Array {
            item: &OWNER_RANK_ENTRY,
            maximum: 4,
        },
    ),
]);
const OWNER_GINJI: Schema = Schema::Object(&[
    field("count", &OWNER_COUNT),
    field("average", &NULLABLE_NUMBER),
    field("encounterMatches", &COUNT),
    field("encounterRate", &NULLABLE_RATE),
]);
const OWNER_CELL: Schema = Schema::Object(&[
    field("ownerMemberId", &ID),
    field("rank", &OWNER_RANK),
    field("assets", &OWNER_AVERAGE),
    field("revenue", &OWNER_AVERAGE),
    field("destination", &OWNER_TOTAL),
    field("ginji", &OWNER_GINJI),
]);
const OWNER_HEADER: Schema = Schema::Object(&[
    field("memberId", &ID),
    field("targetCount", &COUNT),
    field("qualityStatus", &QUALITY),
]);
const OWNER_ROW: Schema = Schema::Object(&[
    field("memberId", &ID),
    field(
        "cells",
        &Schema::Array {
            item: &OWNER_CELL,
            maximum: 4,
        },
    ),
]);
const OWNER_COMPARISON: Schema = Schema::Object(&[
    field(
        "owners",
        &Schema::Array {
            item: &OWNER_HEADER,
            maximum: 4,
        },
    ),
    field(
        "rows",
        &Schema::Array {
            item: &OWNER_ROW,
            maximum: 4,
        },
    ),
    field(
        "recordedOwnerCount",
        &Schema::Count {
            minimum: 0,
            maximum: 4,
        },
    ),
]);
const OWNER_FIELDS: &[Field] = &[field("ownerComparison", &OWNER_COMPARISON)];
const fn resource_header(version: &'static Schema) -> [Field; 2] {
    [field("schemaVersion", version), field("scope", &SCOPE)]
}
const DRILLDOWN_HEADER: &[Field] = &resource_header(&Schema::Version(DRILLDOWN_SCHEMA_VERSION));
const AGGREGATE: Schema = Schema::MergedObject(&[
    &resource_header(&Schema::Version(AGGREGATE_SCHEMA_VERSION)),
    AGGREGATE_BODY_FIELDS,
    OWNER_FIELDS,
    &[radar::RESOURCE_FIELD],
]);
const REVIEW: Schema = Schema::MergedObject(&[
    &resource_header(&Schema::Version(REVIEW_SCHEMA_VERSION)),
    REVIEW_BODY_FIELDS,
]);
const DRILLDOWN_IDENTITY_FIELDS: &[Field] = &[field("player", &MEMBER_REF)];
const RANK_HISTORY_PAYLOAD_FIELDS: &[Field] = &[field("payload", &RANK_HISTORY)];
const PLAY_ORDER_HISTORY_PAYLOAD_FIELDS: &[Field] = &[field("payload", &PLAY_ORDER_HISTORY)];
const GAP_EVIDENCE_PAYLOAD_FIELDS: &[Field] = &[field("payload", &GAP_EVIDENCE_DRILLDOWN)];
const RANK_HISTORY_RESOURCE: Schema = Schema::MergedObject(&[
    DRILLDOWN_HEADER,
    DRILLDOWN_IDENTITY_FIELDS,
    RANK_HISTORY_PAYLOAD_FIELDS,
]);
const PLAY_ORDER_HISTORY_RESOURCE: Schema = Schema::MergedObject(&[
    DRILLDOWN_HEADER,
    DRILLDOWN_IDENTITY_FIELDS,
    PLAY_ORDER_HISTORY_PAYLOAD_FIELDS,
]);
const GAP_EVIDENCE_RESOURCE: Schema = Schema::MergedObject(&[
    DRILLDOWN_HEADER,
    DRILLDOWN_IDENTITY_FIELDS,
    GAP_EVIDENCE_PAYLOAD_FIELDS,
]);
const fn drilldown_schema(metric: DrilldownMetric) -> &'static Schema {
    match metric {
        DrilldownMetric::RankAverageHistory => &RANK_HISTORY_RESOURCE,
        DrilldownMetric::PlayOrderRankHistory => &PLAY_ORDER_HISTORY_RESOURCE,
        DrilldownMetric::ExpectedRankGapEvidence => &GAP_EVIDENCE_RESOURCE,
    }
}
const CONTEXT_RESOURCE_FIELDS: &[Field] = &[
    field("matchId", &ID),
    field("sourceMatchRevision", &ID),
    field("match", &CONTEXT_MATCH),
];
const CONTEXT_RESOURCE: Schema = Schema::MergedObject(&[
    &resource_header(&Schema::Version(MATCH_CONTEXT_SCHEMA_VERSION)),
    CONTEXT_RESOURCE_FIELDS,
]);

pub(super) fn validate_aggregate(value: &Value) -> Result<(), PayloadError> {
    validate(value, &AGGREGATE)
}

pub(super) fn validate_outlook_summary(value: &Value) -> Result<(), PayloadError> {
    validate(value, &outlook::SUMMARY)
}
pub(super) fn validate_outlook_reference(value: &Value) -> Result<(), PayloadError> {
    validate(value, &outlook::REFERENCE)
}

pub(super) fn validate_review(value: &Value) -> Result<(), PayloadError> {
    validate(value, &REVIEW)
}

pub(super) fn validate_drilldown(
    value: &Value,
    metric_id: &str,
) -> Result<DrilldownMetric, PayloadError> {
    let metric = DrilldownMetric::from_wire(metric_id).ok_or(PayloadError::IdentityMismatch)?;
    validate(value, drilldown_schema(metric))?;
    Ok(metric)
}

pub(super) fn validate_match_context(value: &Value) -> Result<(), PayloadError> {
    validate(value, &CONTEXT_RESOURCE)
}

pub(super) fn validate_radar_basis(value: &Value) -> Result<(), PayloadError> {
    validate(value, &radar::BASIS)
}

pub(super) fn validate_radar_evaluation(value: &Value) -> Result<(), PayloadError> {
    validate(value, &radar::EVALUATION)
}

pub(super) fn validate_radar_candidate(value: &Value) -> Result<(), PayloadError> {
    validate(value, &radar::CANDIDATE)
}

pub(super) fn validate_radar_monitoring(value: &Value) -> Result<(), PayloadError> {
    validate(value, &radar::MONITORING)
}

fn validate(value: &Value, schema: &Schema) -> Result<(), PayloadError> {
    match schema {
        Schema::Bool => value
            .as_bool()
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::Version(expected) => (value.as_u64() == Some(u64::from(*expected)))
            .then_some(())
            .ok_or(PayloadError::InvalidSchema),
        Schema::ExactCount(expected) => (value.as_u64() == Some(u64::try_from(*expected)?))
            .then_some(())
            .ok_or(PayloadError::InvalidSchema),
        Schema::Integer { minimum, maximum } => value
            .as_i64()
            .filter(|number| number >= minimum && number <= maximum)
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::Count { minimum, maximum } => value
            .as_u64()
            .and_then(|number| usize::try_from(number).ok())
            .filter(|number| number >= minimum && number <= maximum)
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::Number => value
            .as_f64()
            .filter(|number| number.is_finite())
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::NumberRange { minimum, maximum } => value
            .as_f64()
            .filter(|number| number.is_finite() && number >= minimum && number <= maximum)
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::String { non_empty } => value
            .as_str()
            .filter(|text| text.len() <= MAX_TEXT_BYTES && (!non_empty || !text.is_empty()))
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::StringEnum(allowed) => value
            .as_str()
            .filter(|text| allowed.contains(text))
            .map(|_| ())
            .ok_or(PayloadError::InvalidSchema),
        Schema::Nullable(inner) => {
            if value.is_null() {
                Ok(())
            } else {
                validate(value, inner)
            }
        }
        Schema::Array { item, maximum } => {
            let values = value.as_array().ok_or(PayloadError::InvalidSchema)?;
            if values.len() > *maximum {
                return Err(PayloadError::InvalidSchema);
            }
            values.iter().try_for_each(|entry| validate(entry, item))
        }
        Schema::Tuple(items) => {
            let values = value.as_array().ok_or(PayloadError::InvalidSchema)?;
            if values.len() != items.len() {
                return Err(PayloadError::InvalidSchema);
            }
            values
                .iter()
                .zip(*items)
                .try_for_each(|(entry, item)| validate(entry, item))
        }
        Schema::Object(fields) => validate_object(value, fields),
        Schema::MergedObject(field_sets) => validate_merged_object(value, field_sets),
        Schema::StringMap(item) => validate_string_map(value, item),
        Schema::OneOf(options) => validate_one_of(value, options),
    }
}

fn validate_object(value: &Value, fields: &[Field]) -> Result<(), PayloadError> {
    validate_merged_object(value, &[fields])
}

fn validate_merged_object(value: &Value, field_sets: &[&[Field]]) -> Result<(), PayloadError> {
    let object = value.as_object().ok_or(PayloadError::InvalidSchema)?;
    let mut present = 0;
    for field in field_sets.iter().flat_map(|fields| fields.iter()) {
        match object.get(field.name) {
            Some(field_value) => {
                validate(field_value, field.schema)?;
                present += 1;
            }
            None if field.required => return Err(PayloadError::InvalidSchema),
            None => {}
        }
    }
    (present == object.len())
        .then_some(())
        .ok_or(PayloadError::InvalidSchema)
}

fn validate_string_map(value: &Value, item: &Schema) -> Result<(), PayloadError> {
    let object = value.as_object().ok_or(PayloadError::InvalidSchema)?;
    if object.len() > MAX_ITEMS
        || object
            .keys()
            .any(|key| key.is_empty() || key.len() > MAX_TEXT_BYTES)
    {
        return Err(PayloadError::InvalidSchema);
    }
    object.values().try_for_each(|entry| validate(entry, item))
}

fn validate_one_of(value: &Value, options: &[&Schema]) -> Result<(), PayloadError> {
    let matches = options
        .iter()
        .filter(|candidate| validate(value, candidate).is_ok())
        .count();
    (matches == 1)
        .then_some(())
        .ok_or(PayloadError::InvalidSchema)
}

#[cfg(test)]
#[expect(
    clippy::panic,
    reason = "the checked-in contract exporter reports exact schema and filesystem failures"
)]
mod json_schema_export_tests {
    use std::path::{Path, PathBuf};

    use serde_json::{Map, Number, Value, json};

    use crate::{
        achievements::AchievementPayload,
        contract::{
            AGGREGATE_SCHEMA_VERSION, ARTIFACT_SCHEMA_VERSION, ARTIFACT_VALIDATION_CONTRACT_ID,
            DRILLDOWN_SCHEMA_VERSION, MATCH_CONTEXT_SCHEMA_VERSION, REVIEW_SCHEMA_VERSION,
        },
        outlook::{Reference, Summary},
    };

    use super::{
        AGGREGATE, CONTEXT_RESOURCE, DrilldownMetric, Field, MAX_ITEMS, MAX_TEXT_BYTES, REVIEW,
        Schema, achievements, drilldown_schema, outlook, radar, validate_aggregate,
        validate_drilldown, validate_match_context, validate_review,
    };

    const DRAFT_2020_12: &str = "https://json-schema.org/draft/2020-12/schema";
    const UPDATE_ENV: &str = "UPDATE_SERIES_ANALYSIS_RESOURCE_SCHEMAS";
    const OWNER_NOTE: &str = concat!(
        "Generated from apps/processing-worker/crates/analysis-core/src/payload/schema.rs; ",
        "do not edit by hand. Draft 2020-12 keywords describe the portable shape, type, ",
        "and bounds subset. x-momo-maxUtf8Bytes, x-momo-finiteF64, and ",
        "x-momo-integerToken record constraints additionally enforced by the Rust owner ",
        "validator; generic JSON Schema validation that ignores these annotations is not ",
        "fully equivalent."
    );

    struct GeneratedSchema {
        file_name: String,
        contents: String,
    }

    fn finite_number(value: f64) -> Value {
        Number::from_f64(value).map_or_else(
            || panic!("schema descriptor contains a non-finite bound: {value}"),
            Value::Number,
        )
    }

    fn usize_value(value: usize) -> Value {
        Value::from(
            u64::try_from(value)
                .unwrap_or_else(|error| panic!("schema bound does not fit u64: {error}")),
        )
    }

    fn strict_object(fields: impl IntoIterator<Item = Field>) -> Value {
        let mut properties = Map::new();
        let mut required = Vec::new();
        for field in fields {
            assert!(
                properties
                    .insert(String::from(field.name), draft_schema(field.schema))
                    .is_none(),
                "duplicate object field in schema descriptor: {}",
                field.name
            );
            if field.required {
                required.push(field.name);
            }
        }
        required.sort_unstable();
        json!({
            "additionalProperties": false,
            "properties": properties,
            "required": required,
            "type": "object"
        })
    }

    fn string_schema(non_empty: bool) -> Value {
        let mut schema = Map::from_iter([
            (String::from("maxLength"), usize_value(MAX_TEXT_BYTES)),
            (String::from("type"), Value::from("string")),
            (
                String::from("x-momo-maxUtf8Bytes"),
                usize_value(MAX_TEXT_BYTES),
            ),
        ]);
        if non_empty {
            schema.insert(String::from("minLength"), Value::from(1));
        }
        Value::Object(schema)
    }

    fn numeric_schema(minimum: f64, maximum: f64) -> Value {
        json!({
            "maximum": finite_number(maximum),
            "minimum": finite_number(minimum),
            "type": "number",
            "x-momo-finiteF64": true
        })
    }

    fn exact_number(value: &Value) -> Value {
        json!({
            "const": value,
            "minimum": 0,
            "type": "integer",
            "x-momo-integerToken": true
        })
    }

    fn draft_schema(schema: &Schema) -> Value {
        match schema {
            Schema::Bool => json!({ "type": "boolean" }),
            Schema::Version(expected) => exact_number(&Value::from(*expected)),
            Schema::ExactCount(expected) => exact_number(&usize_value(*expected)),
            Schema::Integer { minimum, maximum } => json!({
                "maximum": maximum,
                "minimum": minimum,
                "type": "integer",
                "x-momo-integerToken": true
            }),
            Schema::Count { minimum, maximum } => json!({
                "maximum": maximum,
                "minimum": minimum,
                "type": "integer",
                "x-momo-integerToken": true
            }),
            Schema::Number => numeric_schema(-f64::MAX, f64::MAX),
            Schema::NumberRange { minimum, maximum } => numeric_schema(*minimum, *maximum),
            Schema::String { non_empty } => string_schema(*non_empty),
            Schema::StringEnum(allowed) => match allowed.first().copied() {
                Some(only) if allowed.len() == 1 => json!({
                    "const": only,
                    "type": "string"
                }),
                _ => json!({
                    "enum": allowed,
                    "type": "string"
                }),
            },
            Schema::Nullable(inner) => json!({
                "anyOf": [
                    { "type": "null" },
                    draft_schema(inner)
                ]
            }),
            Schema::Array { item, maximum } => json!({
                "items": draft_schema(item),
                "maxItems": usize_value(*maximum),
                "type": "array"
            }),
            Schema::Tuple(items) => json!({
                "items": false,
                "maxItems": usize_value(items.len()),
                "minItems": usize_value(items.len()),
                "prefixItems": items.iter().map(|item| draft_schema(item)).collect::<Vec<_>>(),
                "type": "array"
            }),
            Schema::Object(fields) => strict_object(fields.iter().copied()),
            Schema::MergedObject(field_sets) => {
                strict_object(field_sets.iter().flat_map(|fields| fields.iter()).copied())
            }
            Schema::StringMap(item) => json!({
                "additionalProperties": draft_schema(item),
                "maxProperties": MAX_ITEMS,
                "propertyNames": {
                    "maxLength": MAX_TEXT_BYTES,
                    "minLength": 1,
                    "type": "string",
                    "x-momo-maxUtf8Bytes": MAX_TEXT_BYTES
                },
                "type": "object"
            }),
            Schema::OneOf(options) => json!({
                "oneOf": options
                    .iter()
                    .map(|option| draft_schema(option))
                    .collect::<Vec<_>>()
            }),
        }
    }

    fn analysis_resource(slug: &str, title: &str, version: u32, schema: Value) -> GeneratedSchema {
        document_from_value(
            format!("series-analysis-{slug}-v{version}.schema.json"),
            &format!("Series Analysis {title} Resource v{version}"),
            schema,
        )
    }

    fn document(file_name: &str, title: &str, schema: &Schema) -> GeneratedSchema {
        document_from_value(file_name.to_owned(), title, draft_schema(schema))
    }

    fn document_from_value(file_name: String, title: &str, mut schema: Value) -> GeneratedSchema {
        let object = schema
            .as_object_mut()
            .unwrap_or_else(|| panic!("resource schema root is not an object: {file_name}"));
        object.insert(String::from("$comment"), Value::from(OWNER_NOTE));
        object.insert(
            String::from("$id"),
            Value::from(format!("https://momo-result.local/schemas/{file_name}")),
        );
        object.insert(String::from("$schema"), Value::from(DRAFT_2020_12));
        object.insert(String::from("title"), Value::from(title));
        let mut contents = serde_json::to_string_pretty(&schema)
            .unwrap_or_else(|error| panic!("resource schema serialization failed: {error}"));
        contents.push('\n');
        GeneratedSchema {
            file_name,
            contents,
        }
    }

    fn annotated_drilldown(metric: DrilldownMetric) -> Value {
        let mut branch = draft_schema(drilldown_schema(metric));
        branch
            .as_object_mut()
            .unwrap_or_else(|| {
                panic!(
                    "drilldown schema branch is not an object: {}",
                    metric.wire()
                )
            })
            .insert(String::from("x-momo-metricId"), Value::from(metric.wire()));
        branch
    }

    fn drilldown_document() -> GeneratedSchema {
        let mut mapping = Map::new();
        let branches = DrilldownMetric::ALL
            .into_iter()
            .map(|metric| {
                let branch = annotated_drilldown(metric);
                let payload_kind = branch
                    .pointer("/properties/payload/properties/kind/const")
                    .and_then(Value::as_str)
                    .unwrap_or_else(|| {
                        panic!(
                            "drilldown descriptor has no payload.kind const: {}",
                            metric.wire()
                        )
                    });
                assert!(
                    mapping
                        .insert(String::from(payload_kind), Value::from(metric.wire()))
                        .is_none(),
                    "duplicate drilldown payload.kind: {payload_kind}"
                );
                branch
            })
            .collect::<Vec<_>>();
        analysis_resource(
            "drilldown",
            "Drilldown",
            DRILLDOWN_SCHEMA_VERSION,
            json!({
                "oneOf": branches,
                "x-momo-discriminator": {
                    "mapping": mapping,
                    "propertyPath": "/payload/kind"
                }
            }),
        )
    }

    fn publication_contract_document() -> GeneratedSchema {
        let mut contents = serde_json::to_string_pretty(&json!({
            "$comment": "Generated by the Rust publication owner; do not edit by hand.",
            "artifactSchemaVersion": ARTIFACT_SCHEMA_VERSION,
            "contractVersion": 2,
            "validationContractId": ARTIFACT_VALIDATION_CONTRACT_ID
        }))
        .unwrap_or_else(|error| panic!("publication contract serialization failed: {error}"));
        contents.push('\n');
        GeneratedSchema {
            file_name: "series-analysis-publication-contract-v2.json".to_owned(),
            contents,
        }
    }

    fn generated_schemas() -> [GeneratedSchema; 13] {
        [
            analysis_resource(
                "achievements",
                "Achievements",
                AchievementPayload::SCHEMA_VERSION,
                draft_schema(&achievements::ACHIEVEMENTS),
            ),
            document(
                "series-player-radar-achievements-v1.schema.json",
                "Series Player Radar Achievement Comparison v1",
                &achievements::PREVIEW,
            ),
            analysis_resource(
                "aggregate",
                "Aggregate",
                AGGREGATE_SCHEMA_VERSION,
                draft_schema(&AGGREGATE),
            ),
            analysis_resource(
                "review",
                "Review",
                REVIEW_SCHEMA_VERSION,
                draft_schema(&REVIEW),
            ),
            drilldown_document(),
            analysis_resource(
                "match-context",
                "Match Context",
                MATCH_CONTEXT_SCHEMA_VERSION,
                draft_schema(&CONTEXT_RESOURCE),
            ),
            publication_contract_document(),
            analysis_resource(
                "outlook-summary",
                "Outlook Summary",
                Summary::SCHEMA_VERSION,
                draft_schema(&outlook::SUMMARY),
            ),
            analysis_resource(
                "outlook-reference",
                "Outlook Reference",
                Reference::SCHEMA_VERSION,
                draft_schema(&outlook::REFERENCE),
            ),
            document(
                "series-player-radar-basis-v1.schema.json",
                "Series Player Radar Basis v1",
                &radar::BASIS,
            ),
            document(
                "series-player-radar-evaluation-v1.schema.json",
                "Series Player Radar Evaluation v1",
                &radar::EVALUATION,
            ),
            document(
                "series-player-radar-candidate-v1.schema.json",
                "Series Player Radar Candidate Summary v1",
                &radar::CANDIDATE,
            ),
            document(
                "series-player-radar-monitoring-v1.schema.json",
                "Series Player Radar Monitoring v1",
                &radar::MONITORING,
            ),
        ]
    }

    fn schemas_directory() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../docs/schemas")
    }

    #[test]
    fn checked_in_resource_schemas_match_descriptor() {
        let schemas = generated_schemas();
        let directory = schemas_directory();
        if std::env::var_os(UPDATE_ENV).is_some() {
            for schema in schemas {
                let path = directory.join(schema.file_name);
                std::fs::write(&path, schema.contents)
                    .unwrap_or_else(|error| panic!("failed to export {}: {error}", path.display()));
            }
            return;
        }

        for schema in schemas {
            let path = directory.join(schema.file_name);
            let checked_in = std::fs::read_to_string(&path).unwrap_or_else(|error| {
                panic!(
                    "failed to read checked-in schema {}: {error}",
                    path.display()
                )
            });
            assert_eq!(
                checked_in,
                schema.contents,
                "checked-in schema is stale: {}; regenerate with {UPDATE_ENV}=1 cargo test -p momo-analysis-core checked_in_resource_schemas_match_descriptor",
                path.display()
            );
        }
    }

    #[test]
    fn shared_normal_fixtures_and_invalid_mutations_follow_owner_descriptor() {
        let aggregate: Value = serde_json::from_str(include_str!(concat!(
            "../../../../../../docs/schemas/fixtures/series-analysis/",
            "aggregate-payload-v8.json"
        )))
        .unwrap_or_else(|error| panic!("aggregate fixture is not JSON: {error}"));
        let review: Value = serde_json::from_str(include_str!(concat!(
            "../../../../../../docs/schemas/fixtures/series-analysis/",
            "review-payload-v8.json"
        )))
        .unwrap_or_else(|error| panic!("review fixture is not JSON: {error}"));
        let drilldown: Value = serde_json::from_str(include_str!(concat!(
            "../../../../../../docs/schemas/fixtures/series-analysis/",
            "drilldown-payload-v4.json"
        )))
        .unwrap_or_else(|error| panic!("drilldown fixture is not JSON: {error}"));
        let match_context: Value = serde_json::from_str(include_str!(concat!(
            "../../../../../../docs/schemas/fixtures/series-analysis/",
            "match-context-payload-v2.json"
        )))
        .unwrap_or_else(|error| panic!("match-context fixture is not JSON: {error}"));

        assert!(validate_aggregate(&aggregate).is_ok());
        assert!(validate_review(&review).is_ok());
        for version in [1, 2, 3, 4, 5, 6] {
            let mut obsolete = aggregate.clone();
            *obsolete
                .get_mut("schemaVersion")
                .unwrap_or_else(|| panic!("fixture version is required")) = json!(version);
            assert!(validate_aggregate(&obsolete).is_err());
        }
        for version in 1..REVIEW_SCHEMA_VERSION {
            let mut obsolete = review.clone();
            *obsolete
                .get_mut("schemaVersion")
                .unwrap_or_else(|| panic!("fixture version is required")) = json!(version);
            assert!(validate_review(&obsolete).is_err());
        }
        assert!(validate_drilldown(&drilldown, "rank.averageHistory").is_ok());
        assert!(validate_match_context(&match_context).is_ok());

        let mut invalid_aggregate = aggregate;
        invalid_aggregate
            .as_object_mut()
            .unwrap_or_else(|| panic!("aggregate fixture root"))
            .insert(String::from("unexpected"), Value::Bool(true));
        assert!(validate_aggregate(&invalid_aggregate).is_err());

        let mut invalid_review = review;
        invalid_review
            .as_object_mut()
            .unwrap_or_else(|| panic!("review fixture root"))
            .remove("baseline");
        assert!(validate_review(&invalid_review).is_err());

        let mut invalid_drilldown = drilldown;
        *invalid_drilldown
            .pointer_mut("/payload/kind")
            .unwrap_or_else(|| panic!("drilldown fixture kind")) = Value::from("unknown");
        assert!(
            validate_drilldown(&invalid_drilldown, "rank.averageHistory").is_err(),
            "drilldown kind must close the metric branch"
        );

        let mut invalid_match_context = match_context;
        *invalid_match_context
            .pointer_mut("/matchId")
            .unwrap_or_else(|| panic!("match-context fixture matchId")) =
            Value::from("あ".repeat(MAX_TEXT_BYTES / 3 + 1));
        assert!(
            validate_match_context(&invalid_match_context).is_err(),
            "Rust owner must enforce the UTF-8 byte bound beyond portable maxLength"
        );
    }

    #[test]
    fn draft_projection_preserves_closed_objects_tuples_and_metric_discriminator() {
        let tuple = draft_schema(&Schema::Tuple(&[
            &Schema::Bool,
            &Schema::String { non_empty: true },
        ]));
        assert_eq!(tuple.pointer("/items"), Some(&Value::Bool(false)));
        assert_eq!(tuple.pointer("/minItems"), Some(&Value::from(2)));
        assert_eq!(tuple.pointer("/maxItems"), Some(&Value::from(2)));
        assert_eq!(
            tuple.pointer("/prefixItems/1/x-momo-maxUtf8Bytes"),
            Some(&Value::from(MAX_TEXT_BYTES))
        );

        let drilldown = drilldown_document();
        let document: Value = serde_json::from_str(&drilldown.contents)
            .unwrap_or_else(|error| panic!("generated drilldown schema is not JSON: {error}"));
        let branches = document
            .pointer("/oneOf")
            .and_then(Value::as_array)
            .unwrap_or_else(|| panic!("drilldown oneOf"));
        assert_eq!(branches.len(), 3);
        for branch in branches {
            assert_eq!(
                branch.pointer("/additionalProperties"),
                Some(&Value::Bool(false))
            );
            assert!(branch.get("x-momo-metricId").is_some());
            assert!(
                branch
                    .pointer("/properties/payload/properties/kind/const")
                    .and_then(Value::as_str)
                    .is_some(),
                "each drilldown branch must be closed by payload.kind"
            );
        }
    }
}
