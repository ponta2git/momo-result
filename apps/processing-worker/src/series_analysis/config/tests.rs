use std::collections::BTreeMap;

use rstest::rstest;

use super::*;
use crate::cgroup::{CGROUP_DIRECTORY_NAME, CgroupHierarchy};

type Environment = BTreeMap<&'static str, String>;

const RECOVERY_INTERVAL: &str = "MOMO_PROCESSING_RECOVERY_INTERVAL_MS";
const OCR_STALE_AFTER: &str = "MOMO_OCR_STALE_JOB_AFTER_MS";

fn enabled_environment() -> Environment {
    [
        (PUBLICATION_MODE_ENV, "enabled"),
        ("MOMO_ANALYSIS_RUNTIME_MEMORY_LIMIT_BYTES", "268435456"),
        (CHILD_MEMORY_LIMIT_ENV, "134217728"),
        ("MOMO_ANALYSIS_PARENT_HEADROOM_BYTES", "134217728"),
        ("MOMO_ANALYSIS_CALCULATION_TIMEOUT_MS", "60000"),
        ("MOMO_ANALYSIS_FINALIZATION_TIMEOUT_MS", "10000"),
        ("MOMO_ANALYSIS_TEMPORARY_MAX_BYTES", "67108864"),
        ("MOMO_ANALYSIS_CHUNK_MAX_BYTES", "8388608"),
        ("MOMO_ANALYSIS_CHUNK_COUNT_MAX", "10000"),
        ("MOMO_ANALYSIS_TEMPORARY_FILE_COUNT_MAX", "10001"),
    ]
    .into_iter()
    .map(|(name, value)| (name, String::from(value)))
    .collect()
}

fn activation(environment: &Environment) -> Result<AnalysisActivationConfig, AnalysisConfigError> {
    AnalysisActivationConfig::from_lookup(&|name| environment.get(name).cloned())
}

fn runtime_environment() -> Environment {
    let mut environment = enabled_environment();
    environment.extend(
        [
            ("DATABASE_URL", "postgresql://control.invalid/momo"),
            (
                "MOMO_ANALYSIS_READ_DATABASE_URL",
                "postgresql://reader.invalid/momo",
            ),
            ("MOMO_ANALYSIS_WORKER_ID", "worker-1"),
            ("MOMO_ANALYSIS_TEMPORARY_ROOT", "/var/lib/momo-analysis"),
            ("MOMO_ANALYSIS_CONFIG_VERSION", "config-v1"),
            ("MOMO_ANALYSIS_LEASE_DURATION_MS", "60000"),
            ("MOMO_ANALYSIS_HEARTBEAT_INTERVAL_MS", "5000"),
            ("MOMO_ANALYSIS_HEARTBEAT_TIMEOUT_MS", "5000"),
            ("MOMO_ANALYSIS_CHILD_STOP_GRACE_MS", "5000"),
        ]
        .into_iter()
        .map(|(name, value)| (name, String::from(value))),
    );
    environment
}

fn cgroup_fixture() -> tempfile::TempDir {
    let temporary = tempfile::tempdir().expect("temporary cgroup root");
    let directory = temporary.path().join(CGROUP_DIRECTORY_NAME);
    std::fs::create_dir(&directory).expect("fixture cgroup directory");
    for (name, value) in [
        ("cgroup.procs", ""),
        ("cpu.cfs_quota_us", "100000"),
        ("cpu.cfs_period_us", "100000"),
        ("memory.limit_in_bytes", "134217728\n"),
        ("memory.usage_in_bytes", "0\n"),
        ("memory.max_usage_in_bytes", "0\n"),
        ("memory.failcnt", "0\n"),
        ("memory.oom_control", "oom_kill 0\n"),
    ] {
        std::fs::write(directory.join(name), value).expect("fixture cgroup controller");
    }
    temporary
}

fn runtime(
    environment: &Environment,
    cgroup_root: &Path,
) -> Result<AnalysisConsumerConfig, AnalysisConfigError> {
    AnalysisConsumerConfig::from_lookup(
        &activation(environment)?,
        &|name| environment.get(name).cloned(),
        |expected_limit| {
            ChildCgroup::open_fixture(
                CgroupHierarchy::V1,
                cgroup_root.join(CGROUP_DIRECTORY_NAME),
                expected_limit,
            )
        },
    )
}

#[test]
fn runtime_requires_only_query_and_read_database_credentials() {
    let environment = runtime_environment();
    let cgroup = cgroup_fixture();
    let config = runtime(&environment, cgroup.path()).expect("complete runtime configuration");
    assert_eq!(config.database_url, "postgresql://control.invalid/momo");
    assert_eq!(config.read_database_url, "postgresql://reader.invalid/momo");
}

#[test]
fn publication_is_disabled_without_limit_configuration_and_rejects_unknown_modes() {
    assert_eq!(
        activation(&Environment::new()),
        Ok(AnalysisActivationConfig {
            publication_mode: AnalysisPublicationMode::Disabled,
            execution_limits: None,
        })
    );
    let mut environment = enabled_environment();
    environment.insert(PUBLICATION_MODE_ENV, String::from("unknown"));
    assert_eq!(
        activation(&environment),
        Err(AnalysisConfigError::InvalidPublicationMode)
    );
}

#[test]
fn publication_requires_a_memory_limit() {
    let mut environment = enabled_environment();
    let name = "MOMO_ANALYSIS_RUNTIME_MEMORY_LIMIT_BYTES";
    environment.remove(name);
    assert_eq!(
        activation(&environment),
        Err(AnalysisConfigError::Missing { name })
    );
}

#[rstest]
#[case::zero("0")]
#[case::overflow("18446744073709551616")]
#[case::negative("-1")]
fn publication_requires_a_positive_memory_limit(#[case] value: &str) {
    let mut environment = enabled_environment();
    let name = "MOMO_ANALYSIS_RUNTIME_MEMORY_LIMIT_BYTES";
    environment.insert(name, value.into());
    assert_eq!(
        activation(&environment),
        Err(AnalysisConfigError::InvalidPositiveInteger { name })
    );
}

#[test]
fn publication_reserves_memory_and_manifest_space() {
    let environment = enabled_environment();
    let config = activation(&environment).expect("complete bounded configuration");
    let limits = config.execution_limits.expect("enabled execution limits");
    assert_eq!(config.publication_mode, AnalysisPublicationMode::Enabled);
    assert_eq!(limits.memory.runtime_bytes(), 268_435_456);
    assert_eq!(limits.memory.child_bytes(), 134_217_728);
    assert_eq!(limits.calculation_timeout, Duration::from_secs(60));
    assert_eq!(limits.finalization_timeout, Duration::from_secs(10));
    assert_eq!(
        limits.temporary_file_count_limit.get(),
        limits.chunk_count_limit.get() + 1
    );
}

#[rstest]
#[case::headroom_exceeds_budget(
    "MOMO_ANALYSIS_PARENT_HEADROOM_BYTES",
    "134217729",
    AnalysisConfigError::UnsafeMemoryRelationship
)]
#[case::memory_overflow(
    "MOMO_ANALYSIS_PARENT_HEADROOM_BYTES",
    "18446744073709551615",
    AnalysisConfigError::UnsafeMemoryRelationship
)]
#[case::missing_manifest_slot(
    "MOMO_ANALYSIS_TEMPORARY_FILE_COUNT_MAX",
    "10000",
    AnalysisConfigError::UnsafeFileRelationship
)]
#[case::chunk_count_overflow(
    "MOMO_ANALYSIS_CHUNK_COUNT_MAX",
    "18446744073709551615",
    AnalysisConfigError::UnsafeFileRelationship
)]
fn publication_rejects_unsafe_limits(
    #[case] name: &'static str,
    #[case] value: &str,
    #[case] expected: AnalysisConfigError,
) {
    let mut environment = enabled_environment();
    environment.insert(name, value.into());
    assert_eq!(activation(&environment), Err(expected));
}

#[test]
fn temporary_root_must_be_a_dedicated_absolute_path() {
    assert!(dedicated_absolute_path(Path::new("/var/lib/momo-analysis")));
    assert!(!dedicated_absolute_path(Path::new("/")));
    assert!(!dedicated_absolute_path(Path::new(
        "/var/lib/../momo-analysis"
    )));
    assert!(!dedicated_absolute_path(Path::new(
        "relative/momo-analysis"
    )));
}

#[test]
fn renewal_deadline_is_required_and_independent_of_cadence() {
    let mut environment = runtime_environment();
    let cgroup = cgroup_fixture();
    environment.insert("MOMO_ANALYSIS_HEARTBEAT_INTERVAL_MS", String::from("1000"));
    environment.insert("MOMO_ANALYSIS_CHILD_STOP_GRACE_MS", String::from("1000"));
    environment.insert(
        "MOMO_ANALYSIS_FINALIZATION_TIMEOUT_MS",
        String::from("45000"),
    );
    for lease in ["60000", "61000"] {
        environment.insert("MOMO_ANALYSIS_LEASE_DURATION_MS", String::from(lease));
        assert_eq!(
            runtime(&environment, cgroup.path()).err(),
            Some(AnalysisConfigError::UnsafeLeaseRelationship),
            "lease must exceed the full renewal/liveness/finalization budget",
        );
    }
    environment.insert("MOMO_ANALYSIS_LEASE_DURATION_MS", String::from("70000"));
    for cadence in ["1000", "5000"] {
        environment.insert("MOMO_ANALYSIS_HEARTBEAT_INTERVAL_MS", String::from(cadence));
        let config = runtime(&environment, cgroup.path()).expect("safe lease");
        assert_eq!(config.heartbeat_timeout, Duration::from_secs(5));
        assert_eq!(config.renewal_window(), Duration::from_secs(5));
    }
    let name = "MOMO_ANALYSIS_HEARTBEAT_TIMEOUT_MS";
    environment.insert(name, String::from("18446744073709551615"));
    assert_eq!(
        runtime(&environment, cgroup.path()).err(),
        Some(AnalysisConfigError::UnsafeLeaseRelationship)
    );
    environment.remove(name);
    assert_eq!(
        runtime(&environment, cgroup.path()).err(),
        Some(AnalysisConfigError::Missing { name })
    );
}

#[rstest]
#[case::sufficient_margin("MOMO_ANALYSIS_LEASE_DURATION_MS", "31000", None)]
#[case::no_margin(
    "MOMO_ANALYSIS_LEASE_DURATION_MS",
    "30000",
    Some(AnalysisConfigError::UnsafeLeaseRelationship)
)]
#[case::long_finalization(
    "MOMO_ANALYSIS_FINALIZATION_TIMEOUT_MS",
    "56000",
    Some(AnalysisConfigError::UnsafeLeaseRelationship)
)]
fn runtime_accepts_only_timing_that_preserves_lease_recovery_margin(
    #[case] name: &'static str,
    #[case] value: &str,
    #[case] expected: Option<AnalysisConfigError>,
) {
    let mut environment = runtime_environment();
    environment.insert(name, value.into());
    let cgroup = cgroup_fixture();
    assert_eq!(runtime(&environment, cgroup.path()).err(), expected);
}

#[test]
fn runtime_preserves_the_cgroup_safety_gate() {
    let environment = runtime_environment();
    let activation = activation(&environment).expect("valid activation");
    let result = AnalysisConsumerConfig::from_lookup(
        &activation,
        &|name| environment.get(name).cloned(),
        |expected_limit| {
            assert_eq!(expected_limit, 134_217_728);
            Err(CgroupError::LimitMismatch)
        },
    );
    assert_eq!(
        result.err(),
        Some(AnalysisConfigError::ChildCgroup {
            kind: "cgroup_limit_mismatch"
        })
    );
}

#[test]
fn scheduler_deadlines_accept_defaults_and_explicit_overrides() {
    let environment = runtime_environment();
    let cgroup = cgroup_fixture();
    let config = runtime(&environment, cgroup.path()).expect("default scheduler deadlines");
    assert_eq!(config.recovery_interval, Duration::from_secs(30));
    assert_eq!(config.ocr_stale_after, Duration::from_secs(300));

    let mut overridden = environment;
    overridden.insert(RECOVERY_INTERVAL, String::from("15000"));
    overridden.insert(OCR_STALE_AFTER, String::from("600000"));
    let overridden_config =
        runtime(&overridden, cgroup.path()).expect("explicit scheduler deadlines");
    assert_eq!(overridden_config.recovery_interval, Duration::from_secs(15));
    assert_eq!(overridden_config.ocr_stale_after, Duration::from_secs(600));
}

#[rstest]
#[case::zero("0")]
#[case::negative("-1")]
#[case::overflow("18446744073709551616")]
#[case::empty("")]
fn scheduler_rejects_invalid_deadlines(
    #[values(RECOVERY_INTERVAL, OCR_STALE_AFTER)] name: &'static str,
    #[case] value: &str,
) {
    let mut environment = runtime_environment();
    environment.insert(name, value.into());
    let cgroup = cgroup_fixture();
    assert_eq!(
        runtime(&environment, cgroup.path()).err(),
        Some(AnalysisConfigError::InvalidPositiveInteger { name })
    );
}
