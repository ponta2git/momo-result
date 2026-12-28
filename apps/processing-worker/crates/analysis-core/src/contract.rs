use std::{cmp::Ordering, collections::HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use thiserror::Error;

use crate::canonical::{CanonicalError, FramedSha256};

pub const ARTIFACT_SCHEMA_VERSION: u32 = 16;
/// Exact identifier for the complete Rust-owned validation contract applied before publication.
///
/// This is deliberately independent from [`ARTIFACT_SCHEMA_VERSION`]: the latter identifies the
/// persisted payload shape, while this value proves which semantic, cross-resource, canonical,
/// and bounded-file checks accepted a concrete artifact. Existing rows without this exact value
/// must not be treated as having passed the current validator.
pub const ARTIFACT_VALIDATION_CONTRACT_ID: &str = "series-analysis-artifact-v16-full-validation-v1";
pub const MANIFEST_VERSION: u32 = 1;
pub const MAXIMUM_IDENTIFIER_BYTES: usize = 128;

pub(crate) const AGGREGATE_SCHEMA_VERSION: u32 = 8;
pub(crate) const REVIEW_SCHEMA_VERSION: u32 = 8;
pub(crate) const DRILLDOWN_SCHEMA_VERSION: u32 = 4;
pub(crate) const MATCH_CONTEXT_SCHEMA_VERSION: u32 = 2;

pub const MAXIMUM_SCHEMA_CHUNK_BYTES: u64 = 16 * 1024 * 1024;
const MAXIMUM_SCHEMA_CHUNK_COUNT: u64 = 1_000_000;
const MAXIMUM_SCHEMA_ITEM_COUNT: u64 = 1_000_000;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ArtifactManifest {
    pub manifest_version: u32,
    pub artifact_id: String,
    pub game_title_id: String,
    pub input_revision: String,
    pub algorithm_version: String,
    pub artifact_schema_version: u32,
    pub source_input_checksum: String,
    pub root_checksum: String,
    pub resources: Vec<ResourceManifest>,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScopeRef {
    Overall,
    Season {
        #[serde(rename = "seasonMasterId")]
        season_master_id: String,
    },
    Map {
        #[serde(rename = "mapMasterId")]
        map_master_id: String,
    },
    SeasonMap {
        #[serde(rename = "seasonMasterId")]
        season_master_id: String,
        #[serde(rename = "mapMasterId")]
        map_master_id: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
enum ScopeRefWire {
    Overall {},
    Season {
        #[serde(rename = "seasonMasterId")]
        season_master_id: String,
    },
    Map {
        #[serde(rename = "mapMasterId")]
        map_master_id: String,
    },
    SeasonMap {
        #[serde(rename = "seasonMasterId")]
        season_master_id: String,
        #[serde(rename = "mapMasterId")]
        map_master_id: String,
    },
}

impl<'de> Deserialize<'de> for ScopeRef {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        Ok(match ScopeRefWire::deserialize(deserializer)? {
            ScopeRefWire::Overall {} => Self::Overall,
            ScopeRefWire::Season { season_master_id } => Self::Season { season_master_id },
            ScopeRefWire::Map { map_master_id } => Self::Map { map_master_id },
            ScopeRefWire::SeasonMap {
                season_master_id,
                map_master_id,
            } => Self::SeasonMap {
                season_master_id,
                map_master_id,
            },
        })
    }
}

/// The finite set of drilldown identities emitted by the analysis contract.
///
/// Keeping this vocabulary typed prevents a new resource from silently becoming a generic
/// string that is accepted by one layer and rejected by another.  `wire` remains the sole
/// boundary conversion for the persisted/API metric id.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DrilldownMetric {
    RankAverageHistory,
    PlayOrderRankHistory,
    ExpectedRankGapEvidence,
}

impl DrilldownMetric {
    pub(crate) const ALL: [Self; 3] = [
        Self::RankAverageHistory,
        Self::PlayOrderRankHistory,
        Self::ExpectedRankGapEvidence,
    ];

    pub(crate) fn from_wire(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|metric| metric.wire() == id)
    }

    #[must_use]
    pub const fn wire(self) -> &'static str {
        match self {
            Self::RankAverageHistory => "rank.averageHistory",
            Self::PlayOrderRankHistory => "playOrder.rankHistory",
            Self::ExpectedRankGapEvidence => "expectedRankGap.evidence",
        }
    }
    pub(crate) const fn payload_kind(self) -> &'static str {
        match self {
            Self::RankAverageHistory => "rank_average_history",
            Self::PlayOrderRankHistory => "play_order_rank_history",
            Self::ExpectedRankGapEvidence => "expected_rank_gap_evidence",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
pub enum ResourceManifest {
    Achievements {
        #[serde(flatten)]
        common: CommonResource,
    },
    Aggregate {
        #[serde(flatten)]
        common: CommonResource,
    },
    Review {
        #[serde(flatten)]
        common: CommonResource,
    },
    OutlookSummary {
        #[serde(flatten)]
        common: CommonResource,
    },
    OutlookReference {
        #[serde(flatten)]
        common: CommonResource,
        #[serde(rename = "memberId")]
        member_id: String,
    },
    Drilldown {
        #[serde(flatten)]
        common: CommonResource,
        #[serde(rename = "memberId")]
        member_id: String,
        #[serde(rename = "metricId")]
        metric_id: String,
    },
    MatchContext {
        #[serde(flatten)]
        common: CommonResource,
        #[serde(rename = "matchId")]
        match_id: String,
        #[serde(rename = "sourceMatchRevision")]
        source_match_revision: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CommonResource {
    pub scope: ScopeRef,
    pub item_key: String,
    pub path: String,
    pub encoded_bytes: u64,
    pub decoded_bytes: u64,
    pub item_count: u64,
    pub nesting_depth: u32,
    pub checksum: String,
}

#[derive(Debug, Error)]
pub enum ContractError {
    #[error("unsupported artifact or manifest schema version")]
    UnsupportedArtifactSchema,
    #[error("invalid opaque identifier: {0}")]
    InvalidIdentifier(String),
    #[error("invalid non-negative decimal: {0}")]
    InvalidDecimal(String),
    #[error("invalid checksum: {0}")]
    InvalidChecksum(String),
    #[error("artifact has no overall aggregate resource")]
    MissingOverallAggregate,
    #[error("artifact resources are not in canonical order")]
    ResourceOrder,
    #[error("duplicate resource identity or path")]
    DuplicateResource,
    #[error("unsafe resource path: {0}")]
    UnsafePath(String),
    #[error("artifact exceeds the configured chunk count")]
    ChunkCountExceeded,
    #[error("artifact chunk metadata is inconsistent")]
    InvalidChunkMetadata,
    #[error("artifact root checksum does not match its resources")]
    RootChecksumMismatch,
    #[error("canonicalization failed: {0}")]
    Canonical(#[from] CanonicalError),
}

impl ArtifactManifest {
    /// Validates manifest identity, ordering, configured bounds, and its semantic root checksum.
    ///
    /// # Errors
    ///
    /// Returns [`ContractError`] when the manifest is unsupported, unsafe, or inconsistent.
    pub fn validate(
        &self,
        maximum_chunk_count: u64,
        maximum_chunk_bytes: u64,
    ) -> Result<(), ContractError> {
        if self.manifest_version != MANIFEST_VERSION
            || self.artifact_schema_version != ARTIFACT_SCHEMA_VERSION
        {
            return Err(ContractError::UnsupportedArtifactSchema);
        }
        validate_id(&self.artifact_id)?;
        validate_id(&self.game_title_id)?;
        validate_decimal(&self.input_revision)?;
        validate_version(&self.algorithm_version)?;
        validate_checksum(&self.source_input_checksum)?;
        validate_checksum(&self.root_checksum)?;
        let maximum_chunk_count = maximum_chunk_count.min(MAXIMUM_SCHEMA_CHUNK_COUNT);
        if u64::try_from(self.resources.len()).map_or(true, |count| count > maximum_chunk_count) {
            return Err(ContractError::ChunkCountExceeded);
        }

        let maximum_chunk_bytes = maximum_chunk_bytes.min(MAXIMUM_SCHEMA_CHUNK_BYTES);
        let mut paths = HashSet::<&str>::new();
        let mut previous: Option<&ResourceManifest> = None;
        let mut has_overall_aggregate = false;
        let mut has_achievements = false;
        for resource in &self.resources {
            resource.validate(maximum_chunk_bytes)?;
            if matches!(resource, ResourceManifest::Achievements { .. }) {
                has_achievements = true;
            }
            if !paths.insert(resource.common().path.as_str()) {
                return Err(ContractError::DuplicateResource);
            }
            if let Some(previous_resource) = previous {
                match previous_resource.canonical_cmp(resource) {
                    Ordering::Less => {}
                    Ordering::Equal => return Err(ContractError::DuplicateResource),
                    Ordering::Greater => return Err(ContractError::ResourceOrder),
                }
            }
            if matches!(resource, ResourceManifest::Aggregate { common } if common.scope == ScopeRef::Overall)
            {
                has_overall_aggregate = true;
            }
            previous = Some(resource);
        }
        if !has_overall_aggregate || !has_achievements {
            return Err(ContractError::MissingOverallAggregate);
        }
        if self.computed_root_checksum()? != self.root_checksum {
            return Err(ContractError::RootChecksumMismatch);
        }
        Ok(())
    }

    /// Computes the semantic checksum over ordered resource metadata.
    ///
    /// # Errors
    ///
    /// Returns [`ContractError`] when canonical root-entry serialization fails.
    pub fn computed_root_checksum(&self) -> Result<String, ContractError> {
        let mut digest = FramedSha256::new();
        let mut buffer = Vec::with_capacity(256);
        for resource in &self.resources {
            digest.update_serialized(&resource.root_entry(), &mut buffer)?;
        }
        Ok(digest.finalize())
    }
}

impl ResourceManifest {
    fn validate(&self, maximum_chunk_bytes: u64) -> Result<(), ContractError> {
        let common = self.common();
        common.scope.validate()?;
        if common.item_key.is_empty() || common.item_key.len() > 512 {
            return Err(ContractError::InvalidIdentifier(common.item_key.clone()));
        }
        if common.encoded_bytes < 2
            || common.encoded_bytes > maximum_chunk_bytes
            || common.decoded_bytes != common.encoded_bytes
            || common.decoded_bytes > maximum_chunk_bytes
            || common.item_count > MAXIMUM_SCHEMA_ITEM_COUNT
            || !(1..=64).contains(&common.nesting_depth)
        {
            return Err(ContractError::InvalidChunkMetadata);
        }
        validate_checksum(&common.checksum)?;
        validate_file_name(&common.path)?;
        match self {
            Self::Achievements { .. } => {
                if common.scope != ScopeRef::Overall || common.item_key != "achievements" {
                    return Err(ContractError::InvalidChunkMetadata);
                }
            }
            Self::Drilldown {
                member_id,
                metric_id,
                ..
            } => {
                validate_id(member_id)?;
                validate_id(metric_id)?;
            }
            Self::MatchContext {
                match_id,
                source_match_revision,
                ..
            } => {
                validate_id(match_id)?;
                validate_decimal(source_match_revision)?;
            }
            Self::OutlookReference { member_id, .. } => {
                validate_id(member_id)?;
                if common.scope != ScopeRef::Overall || common.item_key != *member_id {
                    return Err(ContractError::InvalidChunkMetadata);
                }
            }
            Self::OutlookSummary { .. } => {
                if !matches!(common.scope, ScopeRef::Overall | ScopeRef::Season { .. })
                    || common.item_key != common.scope.key()
                {
                    return Err(ContractError::InvalidChunkMetadata);
                }
            }
            Self::Aggregate { .. } | Self::Review { .. } => {}
        }
        Ok(())
    }

    #[must_use]
    pub const fn common(&self) -> &CommonResource {
        match self {
            Self::Achievements { common }
            | Self::Aggregate { common }
            | Self::Review { common }
            | Self::OutlookSummary { common }
            | Self::OutlookReference { common, .. }
            | Self::Drilldown { common, .. }
            | Self::MatchContext { common, .. } => common,
        }
    }

    /// Compares resource identities in the canonical manifest order without allocating keys.
    #[must_use]
    pub fn canonical_cmp(&self, other: &Self) -> Ordering {
        resource_kind_order(self)
            .cmp(&resource_kind_order(other))
            .then_with(|| self.common().scope.canonical_cmp(&other.common().scope))
            .then_with(|| self.common().item_key.cmp(&other.common().item_key))
    }

    fn root_entry(&self) -> RootEntry<'_> {
        let common = self.common();
        RootEntry {
            checksum: &common.checksum,
            decoded_bytes: common.decoded_bytes,
            encoded_bytes: common.encoded_bytes,
            item_key: &common.item_key,
            kind: match self {
                Self::Achievements { .. } => "achievements",
                Self::Aggregate { .. } => "aggregate",
                Self::Review { .. } => "review",
                Self::Drilldown { .. } => "drilldown",
                Self::MatchContext { .. } => "match_context",
                Self::OutlookSummary { .. } => "outlook_summary",
                Self::OutlookReference { .. } => "outlook_reference",
            },
            scope_key: common.scope.key(),
        }
    }
}

impl ScopeRef {
    fn validate(&self) -> Result<(), ContractError> {
        match self {
            Self::Overall => Ok(()),
            Self::Season { season_master_id } => validate_id(season_master_id),
            Self::Map { map_master_id } => validate_id(map_master_id),
            Self::SeasonMap {
                season_master_id,
                map_master_id,
            } => {
                validate_id(season_master_id)?;
                validate_id(map_master_id)
            }
        }
    }

    #[must_use]
    pub fn key(&self) -> String {
        match self {
            Self::Overall => String::from("overall"),
            Self::Season { season_master_id } => format!("season:{season_master_id}"),
            Self::Map { map_master_id } => format!("map:{map_master_id}"),
            Self::SeasonMap {
                season_master_id,
                map_master_id,
            } => format!("season_map:{season_master_id}:{map_master_id}"),
        }
    }

    fn canonical_cmp(&self, other: &Self) -> Ordering {
        scope_ordering_parts(self).cmp(&scope_ordering_parts(other))
    }

    /// Builds the infallible wire representation used inside calculated payloads.
    #[must_use]
    pub(crate) fn json_value(&self) -> Value {
        match self {
            Self::Overall => json!({ "kind": "overall" }),
            Self::Season { season_master_id } => {
                json!({ "kind": "season", "seasonMasterId": season_master_id })
            }
            Self::Map { map_master_id } => {
                json!({ "kind": "map", "mapMasterId": map_master_id })
            }
            Self::SeasonMap {
                season_master_id,
                map_master_id,
            } => json!({
                "kind": "season_map",
                "seasonMasterId": season_master_id,
                "mapMasterId": map_master_id,
            }),
        }
    }
}

const fn resource_kind_order(resource: &ResourceManifest) -> u8 {
    match resource {
        ResourceManifest::Achievements { .. } => 6,
        ResourceManifest::Aggregate { .. } => 0,
        ResourceManifest::Review { .. } => 1,
        ResourceManifest::Drilldown { .. } => 2,
        ResourceManifest::MatchContext { .. } => 3,
        ResourceManifest::OutlookSummary { .. } => 4,
        ResourceManifest::OutlookReference { .. } => 5,
    }
}

fn scope_ordering_parts(scope: &ScopeRef) -> (u8, &str, &str) {
    // This preserves lexicographic ordering of the canonical keys: map, overall, season,
    // season_map.
    match scope {
        ScopeRef::Map { map_master_id } => (0, map_master_id, ""),
        ScopeRef::Overall => (1, "", ""),
        ScopeRef::Season { season_master_id } => (2, season_master_id, ""),
        ScopeRef::SeasonMap {
            season_master_id,
            map_master_id,
        } => (3, season_master_id, map_master_id),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RootEntry<'a> {
    checksum: &'a str,
    decoded_bytes: u64,
    encoded_bytes: u64,
    item_key: &'a str,
    kind: &'a str,
    scope_key: String,
}

pub(crate) fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAXIMUM_IDENTIFIER_BYTES
        && value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_alphanumeric() || (index > 0 && b"._:-".contains(&byte))
        })
}

fn validate_id(value: &str) -> Result<(), ContractError> {
    valid_identifier(value)
        .then_some(())
        .ok_or_else(|| ContractError::InvalidIdentifier(String::from(value)))
}

fn validate_version(value: &str) -> Result<(), ContractError> {
    if value.is_empty()
        || value.len() > 64
        || !value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || (index > 0 && b"._-".contains(&byte))
        })
    {
        return Err(ContractError::InvalidIdentifier(String::from(value)));
    }
    Ok(())
}

fn validate_decimal(value: &str) -> Result<(), ContractError> {
    if value.is_empty()
        || value.len() > 19
        || !value.bytes().all(|byte| byte.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return Err(ContractError::InvalidDecimal(String::from(value)));
    }
    Ok(())
}

fn validate_checksum(value: &str) -> Result<(), ContractError> {
    let valid = value.strip_prefix("sha256:").is_some_and(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    });
    if !valid {
        return Err(ContractError::InvalidChecksum(String::from(value)));
    }
    Ok(())
}

fn validate_file_name(value: &str) -> Result<(), ContractError> {
    let valid_suffix = [
        "achievements-",
        "aggregate-",
        "review-",
        "drilldown-",
        "match-context-",
        "outlook-summary-",
        "outlook-reference-",
    ]
    .into_iter()
    .find_map(|prefix| value.strip_prefix(prefix))
    .and_then(|remaining| remaining.strip_suffix(".json"))
    .is_some_and(|remaining| {
        !remaining.is_empty()
            && remaining
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    });
    if value.len() > 255 || !valid_suffix {
        return Err(ContractError::UnsafePath(String::from(value)));
    }
    Ok(())
}

#[cfg(test)]
#[expect(
    clippy::panic,
    reason = "contract fixtures abort with the decoder or validator error that invalidates them"
)]
mod tests {
    use super::*;

    const VALID_ARTIFACT: &str = include_str!(
        "../../../../../docs/schemas/fixtures/series-analysis/valid-artifact-v16.json"
    );
    const INVALID_ARTIFACT: &str = include_str!(
        "../../../../../docs/schemas/fixtures/series-analysis/invalid-artifact-v16.json"
    );
    #[test]
    fn accepts_the_shared_artifact_fixture() {
        let manifest: ArtifactManifest = serde_json::from_str(VALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("valid artifact did not decode: {error}"));
        manifest
            .validate(16, 16 * 1024 * 1024)
            .unwrap_or_else(|error| panic!("valid artifact was rejected: {error}"));
    }

    #[test]
    fn rejects_every_noncurrent_artifact_version() {
        let mut manifest: ArtifactManifest = serde_json::from_str(VALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("valid artifact did not decode: {error}"));
        for version in [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17] {
            manifest.artifact_schema_version = version;
            assert!(matches!(
                manifest.validate(16, 16 * 1024 * 1024),
                Err(ContractError::UnsupportedArtifactSchema)
            ));
        }
    }

    #[test]
    fn rejects_the_shared_invalid_artifact_fixture() {
        let value: Value = serde_json::from_str(INVALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("invalid-artifact fixture is malformed JSON: {error}"));
        assert!(
            serde_json::from_value::<ArtifactManifest>(value).is_err(),
            "invalid-artifact fixture unexpectedly satisfied the typed manifest contract"
        );
    }

    #[test]
    fn artifact_decoder_matches_the_schema_closed_field_sets() {
        let mut unknown_resource: Value = serde_json::from_str(VALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("valid artifact fixture is malformed: {error}"));
        unknown_resource
            .pointer_mut("/resources/0")
            .and_then(Value::as_object_mut)
            .unwrap_or_else(|| panic!("valid artifact fixture has no first resource"))
            .insert(String::from("unexpected"), Value::Bool(true));
        assert!(
            serde_json::from_value::<ArtifactManifest>(unknown_resource).is_err(),
            "resource additionalProperties=false must be enforced by the Rust decoder"
        );

        let mut unknown_scope: Value = serde_json::from_str(VALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("valid artifact fixture is malformed: {error}"));
        unknown_scope
            .pointer_mut("/resources/0/scope")
            .and_then(Value::as_object_mut)
            .unwrap_or_else(|| panic!("valid artifact fixture has no first scope"))
            .insert(String::from("unexpected"), Value::Bool(true));
        assert!(
            serde_json::from_value::<ArtifactManifest>(unknown_scope).is_err(),
            "scope additionalProperties=false must be enforced by the Rust decoder"
        );
    }

    #[test]
    fn artifact_validator_enforces_schema_limits_even_with_looser_runtime_limits() {
        let mut path_manifest: ArtifactManifest = serde_json::from_str(VALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("valid artifact did not decode: {error}"));
        let Some(ResourceManifest::Aggregate {
            common: path_common,
        }) = path_manifest.resources.first_mut()
        else {
            panic!("valid artifact fixture must begin with its aggregate");
        };
        path_common.path = String::from("unknown-prefix.json");
        assert!(matches!(
            path_manifest.validate(u64::MAX, u64::MAX),
            Err(ContractError::UnsafePath(_))
        ));

        let mut count_manifest: ArtifactManifest = serde_json::from_str(VALID_ARTIFACT)
            .unwrap_or_else(|error| panic!("valid artifact did not decode: {error}"));
        let Some(ResourceManifest::Aggregate {
            common: count_common,
        }) = count_manifest.resources.first_mut()
        else {
            panic!("valid artifact fixture must begin with its aggregate");
        };
        count_common.item_count = MAXIMUM_SCHEMA_ITEM_COUNT + 1;
        assert!(matches!(
            count_manifest.validate(u64::MAX, u64::MAX),
            Err(ContractError::InvalidChunkMetadata)
        ));
    }
}
