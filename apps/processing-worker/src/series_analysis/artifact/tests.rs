#![expect(
    clippy::panic,
    reason = "filesystem fixture construction must abort with the originating setup error"
)]

use std::{fs, io, path::Path};

use serde_json::Value;
use tempfile::TempDir;

use momo_analysis_core::{
    canonical::{canonicalize_value, sha256_prefixed},
    contract::{
        ARTIFACT_VALIDATION_CONTRACT_ID, ArtifactManifest, CommonResource, ResourceManifest,
        ScopeRef,
    },
    model::{AnalysisInput, IncidentCounts, NormalizedAnalysisInput, PlayerMatchInput},
    payload,
    radar::{RadarBasis, RadarPublishedBasis},
};

use super::{
    ArtifactBuildRequest, ArtifactError, ValidatedArtifact, build_artifact,
    shared::{MANIFEST_FILE_NAME, nesting_depth},
    validate_artifact_directory,
};

fn input() -> AnalysisInput {
    AnalysisInput {
        game_title_id: String::from("title-artifact"),
        input_revision: 2,
        player_matches: (1..=4)
            .map(|player| PlayerMatchInput {
                match_id: String::from("match-1"),
                match_revision: 1,
                played_at: String::from("2026-08-09T00:00:00.000000Z"),
                held_event_id: String::from("event-1"),
                match_no_in_event: 1,
                season_master_id: String::from("season-1"),
                map_master_id: String::from("map-1"),
                owner_member_id: String::from("member-1"),
                member_id: format!("member-{player}"),
                play_order: player,
                rank: player,
                total_assets_man_yen: player * 1_000,
                revenue_man_yen: player * 100,
                incidents: IncidentCounts::default(),
            })
            .collect(),
    }
}

fn request() -> ArtifactBuildRequest {
    ArtifactBuildRequest {
        artifact_id: String::from("artifact-test-1"),
        algorithm_version: String::from("series-analysis-v1"),
        maximum_chunk_bytes: 16 * 1024 * 1024,
        maximum_chunk_count: 1_000,
        maximum_total_bytes: 64 * 1024 * 1024,
        maximum_file_count: 1_001,
    }
}

fn validate(directory: &Path) -> Result<ValidatedArtifact, ArtifactError> {
    validate_artifact_directory(directory, 1_000, 16 * 1024 * 1024, 64 * 1024 * 1024, 1_001)
}

fn build(
    input: AnalysisInput,
    request: &ArtifactBuildRequest,
    directory: &Path,
) -> Result<ArtifactManifest, ArtifactError> {
    build_artifact(&normalized(input), request, directory).map(|artifact| artifact.manifest)
}

fn normalized(input: AnalysisInput) -> NormalizedAnalysisInput {
    input
        .try_into_normalized()
        .unwrap_or_else(|error| panic!("valid analysis input: {error}"))
}

fn built_artifact() -> (TempDir, ArtifactManifest) {
    let directory = TempDir::new().unwrap_or_else(|error| panic!("temp directory: {error}"));
    let manifest = build(input(), &request(), directory.path())
        .unwrap_or_else(|error| panic!("artifact build: {error}"));
    (directory, manifest)
}

fn first_resource_path(directory: &Path, manifest: &ArtifactManifest) -> std::path::PathBuf {
    let resource = manifest
        .resources
        .first()
        .unwrap_or_else(|| panic!("missing resource"));
    directory.join(&resource.common().path)
}

// Keep integrity metadata consistent so each test reaches the intended validation rule.
fn write_resource(directory: &Path, resource: &mut CommonResource, bytes: &[u8]) {
    fs::write(directory.join(&resource.path), bytes)
        .unwrap_or_else(|error| panic!("rewrite payload: {error}"));
    resource.encoded_bytes =
        u64::try_from(bytes.len()).unwrap_or_else(|error| panic!("payload length: {error}"));
    resource.decoded_bytes = resource.encoded_bytes;
    resource.checksum = sha256_prefixed(bytes);
}

fn edit_payload(directory: &Path, resource: &mut CommonResource, edit: impl FnOnce(&mut Value)) {
    let original = fs::read(directory.join(&resource.path))
        .unwrap_or_else(|error| panic!("read payload: {error}"));
    let mut payload: Value =
        serde_json::from_slice(&original).unwrap_or_else(|error| panic!("decode payload: {error}"));
    edit(&mut payload);
    resource.nesting_depth = nesting_depth(&payload);
    let bytes = canonicalize_value(&payload)
        .unwrap_or_else(|error| panic!("canonicalize payload: {error}"));
    write_resource(directory, resource, &bytes);
}

fn rewrite_manifest(directory: &Path, manifest: &mut ArtifactManifest) {
    manifest.root_checksum = manifest
        .computed_root_checksum()
        .unwrap_or_else(|error| panic!("root checksum: {error}"));
    let manifest_value =
        serde_json::to_value(&*manifest).unwrap_or_else(|error| panic!("manifest value: {error}"));
    let manifest_bytes = canonicalize_value(&manifest_value)
        .unwrap_or_else(|error| panic!("canonical manifest: {error}"));
    fs::write(directory.join(MANIFEST_FILE_NAME), manifest_bytes)
        .unwrap_or_else(|error| panic!("rewrite manifest: {error}"));
}

#[test]
fn builds_and_stream_validates_a_complete_artifact() {
    let (directory, manifest) = built_artifact();
    let validated =
        validate(directory.path()).unwrap_or_else(|error| panic!("artifact validation: {error}"));
    assert_eq!(validated.manifest(), &manifest);
    assert_eq!(validated.radar_monitoring(), Some(&Value::Null));
    assert_eq!(
        validated.validation_contract_id(),
        ARTIFACT_VALIDATION_CONTRACT_ID
    );
    assert_eq!(manifest.artifact_id, "artifact-test-1");
    assert_eq!(manifest.game_title_id, "title-artifact");
    assert_eq!(manifest.input_revision, "2");
    assert_eq!(manifest.algorithm_version, "series-analysis-v1");
    assert_eq!(
        manifest.root_checksum,
        "sha256:3610eb35af8566bfe73656af2a10924cf102ea0c27bbae8000e4adeaaffd5d20"
    );
    let resource_counts = manifest.resources.iter().fold(
        (0_usize, 0_usize, 0_usize, 0_usize),
        |(aggregates, reviews, drilldowns, contexts), resource| match resource {
            ResourceManifest::Aggregate { .. } => (aggregates + 1, reviews, drilldowns, contexts),
            ResourceManifest::Review { .. } => (aggregates, reviews + 1, drilldowns, contexts),
            ResourceManifest::Achievements { .. }
            | ResourceManifest::OutlookSummary { .. }
            | ResourceManifest::OutlookReference { .. } => {
                (aggregates, reviews, drilldowns, contexts)
            }
            ResourceManifest::Drilldown { .. } => (aggregates, reviews, drilldowns + 1, contexts),
            ResourceManifest::MatchContext { .. } => {
                (aggregates, reviews, drilldowns, contexts + 1)
            }
        },
    );
    // Four scopes × four players × three drilldown metrics.
    assert_eq!(resource_counts, (4, 4, 48, 4));
    assert_eq!(
        manifest
            .resources
            .iter()
            .filter(|resource| matches!(resource, ResourceManifest::Achievements { .. }))
            .count(),
        1
    );
    assert_eq!(
        manifest
            .resources
            .iter()
            .filter(|r| matches!(r, ResourceManifest::OutlookSummary { .. }))
            .count(),
        2
    );
    assert_eq!(
        manifest
            .resources
            .iter()
            .filter(|r| matches!(r, ResourceManifest::OutlookReference { .. }))
            .count(),
        4
    );
    assert_eq!(
        fs::read_dir(directory.path())
            .unwrap_or_else(|error| panic!("read artifact directory: {error}"))
            .count(),
        manifest.resources.len() + 1
    );
}

#[test]
fn missing_monitoring_is_rejected_even_with_a_matching_checksum() {
    let (directory, mut manifest) = built_artifact();
    let overall = manifest
        .resources
        .iter_mut()
        .find_map(|resource| {
            if let ResourceManifest::Aggregate { common } = resource
                && common.scope == ScopeRef::Overall
            {
                Some(common)
            } else {
                None
            }
        })
        .unwrap_or_else(|| panic!("missing overall aggregate"));
    edit_payload(directory.path(), overall, |payload| {
        payload
            .get_mut("playerRadar")
            .and_then(Value::as_object_mut)
            .and_then(|radar| radar.remove("monitoring"))
            .unwrap_or_else(|| panic!("missing monitoring in fixture"));
    });
    rewrite_manifest(directory.path(), &mut manifest);
    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Payload(payload::PayloadError::InvalidSchema))
    ));
}

#[test]
fn rejects_a_missing_outlook_reference_even_with_a_matching_checksum() {
    let (directory, mut manifest) = built_artifact();
    let position = manifest
        .resources
        .iter()
        .position(|resource| matches!(resource, ResourceManifest::OutlookReference { .. }))
        .unwrap_or_else(|| panic!("outlook reference missing"));
    let removed = manifest.resources.remove(position);
    fs::remove_file(directory.path().join(&removed.common().path))
        .unwrap_or_else(|error| panic!("remove reference: {error}"));
    rewrite_manifest(directory.path(), &mut manifest);
    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Payload(
            payload::PayloadError::ReferenceMismatch
        ))
    ));
}

#[test]
fn rejects_false_period_metadata_even_with_a_matching_checksum() {
    let (directory, mut manifest) = built_artifact();
    let reference = manifest
        .resources
        .iter_mut()
        .find_map(|resource| {
            if let ResourceManifest::OutlookReference { common, .. } = resource {
                Some(common)
            } else {
                None
            }
        })
        .unwrap_or_else(|| panic!("outlook reference missing"));
    edit_payload(directory.path(), reference, |payload| {
        *payload
            .pointer_mut("/bestWindows/0/period/startedAt")
            .unwrap_or_else(|| panic!("period missing")) =
            Value::String("2026-08-08T00:00:00.000000Z".into());
    });
    rewrite_manifest(directory.path(), &mut manifest);
    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Payload(
            payload::PayloadError::ReferenceMismatch
        ))
    ));
}

#[test]
#[ignore = "explicit full-batch resource evidence on synthetic input"]
fn measures_full_batch_with_outlook() {
    let count = std::env::var("MOMO_OUTLOOK_MEASURE_MATCHES")
        .ok()
        .and_then(|value| value.parse::<i32>().ok())
        .unwrap_or(128);
    assert!(
        (1..=25_000).contains(&count),
        "measurement stays within the normalized input bound"
    );
    let mut synthetic = input();
    let base = synthetic.player_matches.clone();
    synthetic.player_matches = (0..count)
        .flat_map(|index| {
            base.iter().cloned().map(move |mut row| {
                row.match_id = format!("match-{index:05}");
                row.held_event_id = format!("event-{index:05}");
                row.played_at = format!("2026-01-01T00:00:00.{index:06}Z");
                row.rank = 1 + (index + row.play_order - 1) % 4;
                row
            })
        })
        .collect();
    let normalized = normalized(synthetic);
    let mut limits = request();
    limits.maximum_chunk_count = std::env::var("MOMO_OUTLOOK_MEASURE_CHUNK_LIMIT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or_else(|| normalized.resource_count().unwrap_or(0));
    limits.maximum_file_count = limits.maximum_chunk_count + 1;
    let directory = TempDir::new().unwrap_or_else(|e| panic!("temp directory: {e}"));
    let started = std::time::Instant::now();
    let result = build_artifact(&normalized, &limits, directory.path());
    let report = match result {
        Ok(artifact) => {
            let validated = validate_artifact_directory(
                directory.path(),
                limits.maximum_chunk_count,
                limits.maximum_chunk_bytes,
                limits.maximum_total_bytes,
                limits.maximum_file_count,
            )
            .unwrap_or_else(|e| panic!("full artifact invalid: {e}"));
            assert_eq!(validated.manifest(), &artifact.manifest);
            let outlook = artifact
                .manifest
                .resources
                .iter()
                .filter(|r| {
                    matches!(
                        r,
                        ResourceManifest::OutlookSummary { .. }
                            | ResourceManifest::OutlookReference { .. }
                    )
                })
                .collect::<Vec<_>>();
            serde_json::json!({"status":"complete","matchCount":count,"elapsedMilliseconds":started.elapsed().as_millis(),"chunkCount":artifact.manifest.resources.len(),"totalBytes":artifact.manifest.resources.iter().map(|r| r.common().encoded_bytes).sum::<u64>(),"outlookChunkCount":outlook.len(),"outlookBytes":outlook.iter().map(|r| r.common().encoded_bytes).sum::<u64>()})
        }
        Err(ArtifactError::ResourceBound) => {
            serde_json::json!({"status":"bounded_rejection","matchCount":count,"elapsedMilliseconds":started.elapsed().as_millis(),"partialFileCount":fs::read_dir(directory.path()).unwrap_or_else(|e| panic!("inspect files: {e}")).count()})
        }
        Err(error) => panic!("full batch failed: {error}"),
    };
    let path = std::env::var_os("MOMO_OUTLOOK_BOUND_REPORT")
        .unwrap_or_else(|| panic!("measurement report path required"));
    fs::write(path, report.to_string()).unwrap_or_else(|e| panic!("report: {e}"));
}

#[rstest::rstest]
#[case::too_few_chunks(|limits: &mut ArtifactBuildRequest, count| limits.maximum_chunk_count = count - 1)]
#[case::no_manifest_slot(|limits: &mut ArtifactBuildRequest, count| limits.maximum_file_count = count)]
#[case::partial_chunk(|limits: &mut ArtifactBuildRequest, _| limits.maximum_chunk_bytes = 32)]
fn rejected_builds_leave_no_partial_files(#[case] constrain: fn(&mut ArtifactBuildRequest, u64)) {
    let directory = TempDir::new().unwrap_or_else(|error| panic!("temp directory: {error}"));
    let input = normalized(input());
    let mut limits = request();
    constrain(
        &mut limits,
        input
            .resource_count()
            .unwrap_or_else(|| panic!("bounded resource count")),
    );
    let result = build_artifact(&input, &limits, directory.path());

    assert!(matches!(result, Err(ArtifactError::ResourceBound)));
    assert_eq!(
        fs::read_dir(directory.path())
            .unwrap_or_else(|error| panic!("read attempt directory: {error}"))
            .count(),
        0
    );
}

#[test]
fn rejects_an_undeclared_file() {
    let (directory, _) = built_artifact();
    fs::write(directory.path().join("undeclared.json"), b"{}")
        .unwrap_or_else(|error| panic!("test file: {error}"));
    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::UnsafeDirectory)
    ));
}

#[test]
fn artifact_identity_is_independent_of_database_row_order() {
    let first_directory =
        TempDir::new().unwrap_or_else(|error| panic!("first temp directory: {error}"));
    let second_directory =
        TempDir::new().unwrap_or_else(|error| panic!("second temp directory: {error}"));
    let original = input();
    let mut reversed = original.clone();
    reversed.player_matches.reverse();

    let first = build(original, &request(), first_directory.path())
        .unwrap_or_else(|error| panic!("first artifact: {error}"));
    let second = build(reversed, &request(), second_directory.path())
        .unwrap_or_else(|error| panic!("second artifact: {error}"));

    assert_eq!(first.source_input_checksum, second.source_input_checksum);
    assert_eq!(first.root_checksum, second.root_checksum);
    assert_eq!(first.resources, second.resources);
}

#[test]
fn rejects_a_missing_declared_file() {
    let (directory, manifest) = built_artifact();
    let path = first_resource_path(directory.path(), &manifest);
    fs::remove_file(path).unwrap_or_else(|error| panic!("remove declared file: {error}"));

    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Io(error)) if error.kind() == io::ErrorKind::NotFound
    ));
}

#[test]
fn rejects_the_total_bound_before_reading_a_resource_that_cannot_fit() {
    let (directory, manifest) = built_artifact();
    fs::remove_file(first_resource_path(directory.path(), &manifest))
        .unwrap_or_else(|error| panic!("remove resource: {error}"));
    let manifest_bytes = fs::metadata(directory.path().join(MANIFEST_FILE_NAME))
        .unwrap_or_else(|error| panic!("manifest metadata: {error}"))
        .len();

    let result = validate_artifact_directory(
        directory.path(),
        1_000,
        16 * 1024 * 1024,
        manifest_bytes,
        1_001,
    );

    assert!(matches!(result, Err(ArtifactError::ResourceBound)));
}

#[cfg(unix)]
#[test]
fn rejects_a_declared_symlink() {
    use std::os::unix::fs::symlink;

    let (directory, manifest) = built_artifact();
    let path = first_resource_path(directory.path(), &manifest);
    fs::remove_file(&path).unwrap_or_else(|error| panic!("remove declared file: {error}"));
    symlink(directory.path().join(MANIFEST_FILE_NAME), &path)
        .unwrap_or_else(|error| panic!("create test symlink: {error}"));

    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::UnsafeDirectory)
    ));
}

#[test]
fn rejects_schema_drift_even_when_checksums_are_recomputed() {
    let (directory, mut manifest) = built_artifact();
    let review = manifest
        .resources
        .iter_mut()
        .find_map(|resource| {
            if let ResourceManifest::Review { common } = resource {
                Some(common)
            } else {
                None
            }
        })
        .unwrap_or_else(|| panic!("missing review resource"));
    edit_payload(directory.path(), review, |payload| {
        payload
            .as_object_mut()
            .unwrap_or_else(|| panic!("payload object"))
            .insert(String::from("unexpectedField"), Value::Bool(true));
    });
    rewrite_manifest(directory.path(), &mut manifest);

    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Payload(payload::PayloadError::InvalidSchema))
    ));
}

#[test]
fn rejects_a_dangling_context_item_reference_after_parent_reread() {
    let (directory, mut manifest) = built_artifact();
    let context = manifest
        .resources
        .iter_mut()
        .find_map(|resource| {
            if let ResourceManifest::MatchContext { common, .. } = resource {
                Some(common)
            } else {
                None
            }
        })
        .unwrap_or_else(|| panic!("missing context resource"));
    edit_payload(directory.path(), context, |payload| {
        *payload
            .pointer_mut("/match/focusedItemIds/0")
            .unwrap_or_else(|| panic!("focused item")) =
            Value::String(String::from("missing:item"));
    });
    rewrite_manifest(directory.path(), &mut manifest);

    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Payload(
            payload::PayloadError::ReferenceMismatch
        ))
    ));
}

#[test]
fn rejects_noncanonical_payload_even_when_checksums_are_recomputed() {
    let (directory, mut manifest) = built_artifact();
    let aggregate = manifest
        .resources
        .iter_mut()
        .find_map(|resource| {
            if let ResourceManifest::Aggregate { common } = resource {
                Some(common)
            } else {
                None
            }
        })
        .unwrap_or_else(|| panic!("missing aggregate resource"));
    let mut bytes = fs::read(directory.path().join(&aggregate.path))
        .unwrap_or_else(|error| panic!("read aggregate payload: {error}"));
    bytes.insert(0, b' ');
    write_resource(directory.path(), aggregate, &bytes);
    rewrite_manifest(directory.path(), &mut manifest);

    assert!(matches!(
        validate(directory.path()),
        Err(ArtifactError::Canonical(
            momo_analysis_core::canonical::CanonicalError::NonCanonical
        ))
    ));
}

#[test]
fn owner_correction_changes_source_checksum_without_changing_input_revision() {
    let first_directory = TempDir::new().unwrap_or_else(|error| panic!("temp directory: {error}"));
    let second_directory = TempDir::new().unwrap_or_else(|error| panic!("temp directory: {error}"));
    let original = input();
    let mut corrected = original.clone();
    for row in &mut corrected.player_matches {
        row.owner_member_id = String::from("member-2");
    }
    let first = build(original, &request(), first_directory.path())
        .unwrap_or_else(|error| panic!("artifact build: {error}"));
    let second = build(corrected, &request(), second_directory.path())
        .unwrap_or_else(|error| panic!("artifact build: {error}"));
    assert_ne!(first.source_input_checksum, second.source_input_checksum);
    assert_ne!(first.root_checksum, second.root_checksum);
}

#[test]
fn saved_radar_identity_changes_reuse_and_returning_to_the_same_basis_reproduces_it() {
    let mut basis: RadarBasis = serde_json::from_str(include_str!(
        "../../../../../docs/schemas/fixtures/series-analysis/radar-basis-v1.json"
    ))
    .unwrap_or_else(|error| panic!("synthetic radar basis: {error}"));
    basis.source.game_title_id = "title-artifact".to_owned();
    let checksum = basis
        .checksum()
        .unwrap_or_else(|error| panic!("basis checksum: {error}"));
    let manifests = [None, Some("basis-a"), Some("basis-b"), Some("basis-a")]
        .into_iter()
        .map(|basis_id| {
            let published = basis_id.map(|basis_id| RadarPublishedBasis {
                basis_id: basis_id.to_owned(),
                checksum: checksum.clone(),
                basis: basis.clone(),
            });
            let input = normalized(input())
                .with_radar_basis(published)
                .unwrap_or_else(|error| panic!("basis input: {error}"));
            let directory =
                TempDir::new().unwrap_or_else(|error| panic!("temp directory: {error}"));
            let built = build_artifact(&input, &request(), directory.path())
                .unwrap_or_else(|error| panic!("artifact build: {error}"));
            let validated = validate(directory.path())
                .unwrap_or_else(|error| panic!("artifact validation: {error}"));
            assert_eq!(validated.manifest(), &built.manifest);
            built.manifest
        })
        .collect::<Vec<_>>();
    let [without, first, different, restored] = manifests.as_slice() else {
        panic!("four identity cases")
    };
    assert_eq!(without.input_revision, first.input_revision);
    assert_eq!(first.input_revision, different.input_revision);
    assert_ne!(without.source_input_checksum, first.source_input_checksum);
    assert_ne!(first.source_input_checksum, different.source_input_checksum);
    assert_ne!(first.root_checksum, different.root_checksum);
    assert_eq!(first.source_input_checksum, restored.source_input_checksum);
    assert_eq!(first.root_checksum, restored.root_checksum);
}
