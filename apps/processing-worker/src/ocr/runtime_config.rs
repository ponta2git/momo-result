use std::{env, time::Duration};

use thiserror::Error;

use super::{
    consumer::{OcrConsumerConfig, OcrConsumerError, OcrConsumerTiming},
    control::OcrControlConfig,
    object_store::{R2ObjectStoreConfig, R2ObjectStoreConfigError},
};

const CONSUMER_MODE_ENV: &str = "MOMO_OCR_V2_CONSUMER_MODE";
const MAXIMUM_CONFIGURED_RETRIES: i32 = 10;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum OcrConsumerMode {
    Disabled,
    Enabled,
}

pub(crate) enum OcrConsumerRuntimeConfig {
    Disabled,
    Enabled(Box<OcrConsumerConfig>),
}

impl OcrConsumerRuntimeConfig {
    pub(crate) fn from_environment(
        mode: OcrConsumerMode,
        database_url: String,
        child_stop_grace: Duration,
    ) -> Result<Self, OcrRuntimeConfigError> {
        Self::from_lookup(mode, database_url, child_stop_grace, |name| {
            env::var(name).ok()
        })
    }

    fn from_lookup<F>(
        mode: OcrConsumerMode,
        database_url: String,
        child_stop_grace: Duration,
        mut lookup: F,
    ) -> Result<Self, OcrRuntimeConfigError>
    where
        F: FnMut(&'static str) -> Option<String>,
    {
        match mode {
            OcrConsumerMode::Disabled => Ok(Self::Disabled),
            OcrConsumerMode::Enabled => {
                let endpoint = required(&mut lookup, R2ObjectStoreConfig::ENDPOINT_ENV)?;
                let bucket = required(&mut lookup, R2ObjectStoreConfig::BUCKET_ENV)?;
                let object_store = R2ObjectStoreConfig::new(
                    &endpoint,
                    &bucket,
                    required(&mut lookup, R2ObjectStoreConfig::ACCESS_KEY_ID_ENV)?,
                    required(&mut lookup, R2ObjectStoreConfig::SECRET_ACCESS_KEY_ENV)?,
                    duration(&mut lookup, "MOMO_OCR_V2_R2_OPERATION_TIMEOUT_MS")?,
                    duration(&mut lookup, "MOMO_OCR_V2_R2_ATTEMPT_TIMEOUT_MS")?,
                    positive(&mut lookup, "MOMO_OCR_V2_R2_MAXIMUM_ATTEMPTS")?,
                )?;
                let worker_id = required(&mut lookup, "MOMO_OCR_V2_WORKER_ID")?;
                let lease_duration = duration(&mut lookup, "MOMO_OCR_V2_LEASE_DURATION_MS")?;
                let heartbeat_interval =
                    duration(&mut lookup, "MOMO_OCR_V2_HEARTBEAT_INTERVAL_MS")?;
                let finalization_timeout =
                    duration(&mut lookup, "MOMO_OCR_V2_FINALIZATION_TIMEOUT_MS")?;
                let retry_delay = duration(&mut lookup, "MOMO_OCR_V2_RETRY_DELAY_MS")?;
                let ocr_timeout = duration(&mut lookup, "MOMO_OCR_V2_TIMEOUT_MS")?;
                let mut control = OcrControlConfig::new(
                    worker_id,
                    lease_duration,
                    finalization_timeout,
                    retry_delay,
                )
                .map_err(OcrConsumerError::from)?;
                if let Some(limit) = retry_limit(&mut lookup, "MOMO_OCR_MAXIMUM_FAILURE_RETRIES")? {
                    control.maximum_failure_retries = limit;
                }
                if let Some(limit) = retry_limit(&mut lookup, "MOMO_OCR_MAXIMUM_LEASE_RECOVERIES")?
                {
                    control.maximum_lease_recoveries = limit;
                }
                let timing =
                    OcrConsumerTiming::new(heartbeat_interval, ocr_timeout, child_stop_grace)?;
                let config = OcrConsumerConfig::new(database_url, control, object_store, timing)?;
                Ok(Self::Enabled(Box::new(config)))
            }
        }
    }
}

pub(crate) fn consumer_mode_from_environment() -> Result<OcrConsumerMode, OcrRuntimeConfigError> {
    mode_from_lookup(&mut |name| env::var(name).ok())
}

fn mode_from_lookup<F>(lookup: &mut F) -> Result<OcrConsumerMode, OcrRuntimeConfigError>
where
    F: FnMut(&'static str) -> Option<String>,
{
    match lookup(CONSUMER_MODE_ENV).as_deref() {
        None | Some("disabled") => Ok(OcrConsumerMode::Disabled),
        Some("enabled") => Ok(OcrConsumerMode::Enabled),
        Some(_) => Err(OcrRuntimeConfigError::InvalidMode),
    }
}

fn required<F>(lookup: &mut F, name: &'static str) -> Result<String, OcrRuntimeConfigError>
where
    F: FnMut(&'static str) -> Option<String>,
{
    lookup(name)
        .filter(|value| !value.trim().is_empty())
        .ok_or(OcrRuntimeConfigError::Missing { name })
}

fn positive<F>(lookup: &mut F, name: &'static str) -> Result<u32, OcrRuntimeConfigError>
where
    F: FnMut(&'static str) -> Option<String>,
{
    required(lookup, name)?
        .parse::<u32>()
        .ok()
        .filter(|value| *value > 0)
        .ok_or(OcrRuntimeConfigError::InvalidPositiveInteger { name })
}

fn positive_u64<F>(lookup: &mut F, name: &'static str) -> Result<u64, OcrRuntimeConfigError>
where
    F: FnMut(&'static str) -> Option<String>,
{
    required(lookup, name)?
        .parse::<u64>()
        .ok()
        .filter(|value| *value > 0)
        .ok_or(OcrRuntimeConfigError::InvalidPositiveInteger { name })
}

fn retry_limit<F>(lookup: &mut F, name: &'static str) -> Result<Option<i32>, OcrRuntimeConfigError>
where
    F: FnMut(&'static str) -> Option<String>,
{
    lookup(name).map_or(Ok(None), |raw| {
        raw.parse::<i32>()
            .ok()
            .filter(|value| (0..=MAXIMUM_CONFIGURED_RETRIES).contains(value))
            .map(Some)
            .ok_or(OcrRuntimeConfigError::InvalidRetryLimit { name })
    })
}

fn duration<F>(lookup: &mut F, name: &'static str) -> Result<Duration, OcrRuntimeConfigError>
where
    F: FnMut(&'static str) -> Option<String>,
{
    positive_u64(lookup, name).map(Duration::from_millis)
}

#[derive(Debug, Error)]
pub(crate) enum OcrRuntimeConfigError {
    #[error("{CONSUMER_MODE_ENV} must be disabled or enabled")]
    InvalidMode,
    #[error("{name} must be set when the Rust OCR v2 consumer is enabled")]
    Missing { name: &'static str },
    #[error("{name} must be a positive integer")]
    InvalidPositiveInteger { name: &'static str },
    #[error("{name} must be an integer between 0 and {MAXIMUM_CONFIGURED_RETRIES}")]
    InvalidRetryLimit { name: &'static str },
    #[error("Rust OCR v2 object-store configuration is unsafe")]
    ObjectStore(#[from] R2ObjectStoreConfigError),
    #[error("Rust OCR v2 worker configuration is unsafe")]
    Consumer(#[from] OcrConsumerError),
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, collections::BTreeMap};

    use rstest::rstest;

    use super::*;

    #[test]
    fn ocr_consumer_defaults_to_disabled_when_mode_is_absent() {
        assert!(matches!(
            mode_from_lookup(&mut |_name| None),
            Ok(OcrConsumerMode::Disabled)
        ));
        let reads = Cell::new(0_u32);
        let result = OcrConsumerRuntimeConfig::from_lookup(
            OcrConsumerMode::Disabled,
            String::from("postgresql://localhost/test"),
            Duration::from_secs(5),
            |_name| {
                reads.set(reads.get().saturating_add(1));
                None
            },
        );
        assert!(matches!(result, Ok(OcrConsumerRuntimeConfig::Disabled)));
        drop(result);
        assert_eq!(
            reads.get(),
            0,
            "a preinterpreted disabled mode must not read OCR settings"
        );
    }

    #[test]
    fn enabled_consumer_requires_secret_access_key_and_accepts_complete_settings() {
        let mut values = complete_values();
        values.remove("SOURCE_IMAGE_R2_SECRET_ACCESS_KEY");
        let result = build(&values);
        assert!(matches!(
            result,
            Err(OcrRuntimeConfigError::Missing {
                name: "SOURCE_IMAGE_R2_SECRET_ACCESS_KEY"
            })
        ));

        drop(result);
        let complete = build(&complete_values());
        assert!(matches!(complete, Ok(OcrConsumerRuntimeConfig::Enabled(_))));
        drop(complete);
    }

    #[test]
    fn enabled_consumer_rejects_implicit_or_unsafe_modes_and_timing() {
        let mut invalid_mode = |_name| Some(String::from("auto"));
        assert!(matches!(
            mode_from_lookup(&mut invalid_mode),
            Err(OcrRuntimeConfigError::InvalidMode)
        ));

        let mut values = complete_values();
        values.insert("MOMO_OCR_V2_LEASE_DURATION_MS", "25000");
        assert!(matches!(
            build(&values),
            Err(OcrRuntimeConfigError::Consumer(
                OcrConsumerError::InvalidConfiguration
            ))
        ));
    }

    const FAILURE_RETRIES: &str = "MOMO_OCR_MAXIMUM_FAILURE_RETRIES";
    const LEASE_RECOVERIES: &str = "MOMO_OCR_MAXIMUM_LEASE_RECOVERIES";

    #[rstest]
    fn absent_retry_limit_returns_no_override(
        #[values(FAILURE_RETRIES, LEASE_RECOVERIES)] name: &'static str,
    ) {
        assert!(matches!(retry_limit(&mut |_| None, name), Ok(None)));
    }

    #[rstest]
    #[case::disable_retries(FAILURE_RETRIES, "0", (0, 1))]
    #[case::one_failure(FAILURE_RETRIES, "1", (1, 1))]
    #[case::max_failures(FAILURE_RETRIES, "10", (10, 1))]
    #[case::disable_recoveries(LEASE_RECOVERIES, "0", (1, 0))]
    #[case::one_recovery(LEASE_RECOVERIES, "1", (1, 1))]
    #[case::max_recoveries(LEASE_RECOVERIES, "10", (1, 10))]
    fn retry_limit_only_changes_the_selected_budget(
        #[case] name: &'static str,
        #[case] value: &'static str,
        #[case] expected: (i32, i32),
    ) {
        let mut values = complete_values();
        values.insert(name, value);
        let budgets = match build(&values) {
            Ok(OcrConsumerRuntimeConfig::Enabled(config)) => Some((
                config.control.maximum_failure_retries,
                config.control.maximum_lease_recoveries,
            )),
            _ => None,
        };
        assert_eq!(budgets, Some(expected));
    }

    #[rstest]
    #[case::negative("-1")]
    #[case::above_maximum("11")]
    #[case::overflow("2147483648")]
    #[case::empty("")]
    #[case::malformed("retry")]
    fn invalid_retry_limit_identifies_the_setting(
        #[values(FAILURE_RETRIES, LEASE_RECOVERIES)] name: &'static str,
        #[case] value: &'static str,
    ) {
        let mut values = complete_values();
        values.insert(name, value);
        assert!(matches!(
            build(&values),
            Err(OcrRuntimeConfigError::InvalidRetryLimit { name: invalid }) if invalid == name
        ));
    }

    fn build(
        values: &BTreeMap<&'static str, &'static str>,
    ) -> Result<OcrConsumerRuntimeConfig, OcrRuntimeConfigError> {
        OcrConsumerRuntimeConfig::from_lookup(
            OcrConsumerMode::Enabled,
            String::from("postgresql://localhost/test"),
            Duration::from_secs(5),
            |name| values.get(name).map(|value| String::from(*value)),
        )
    }

    fn complete_values() -> BTreeMap<&'static str, &'static str> {
        BTreeMap::from([
            (CONSUMER_MODE_ENV, "enabled"),
            ("SOURCE_IMAGE_R2_ENDPOINT", "http://127.0.0.1:9000"),
            ("SOURCE_IMAGE_R2_BUCKET", "ocr-test"),
            ("SOURCE_IMAGE_R2_ACCESS_KEY_ID", "access-key"),
            ("SOURCE_IMAGE_R2_SECRET_ACCESS_KEY", "secret-key"),
            ("MOMO_OCR_V2_R2_OPERATION_TIMEOUT_MS", "10000"),
            ("MOMO_OCR_V2_R2_ATTEMPT_TIMEOUT_MS", "5000"),
            ("MOMO_OCR_V2_R2_MAXIMUM_ATTEMPTS", "1"),
            ("MOMO_OCR_V2_WORKER_ID", "ocr-worker-1"),
            ("MOMO_OCR_V2_LEASE_DURATION_MS", "60000"),
            ("MOMO_OCR_V2_HEARTBEAT_INTERVAL_MS", "5000"),
            ("MOMO_OCR_V2_FINALIZATION_TIMEOUT_MS", "5000"),
            ("MOMO_OCR_V2_RETRY_DELAY_MS", "1000"),
            ("MOMO_OCR_V2_TIMEOUT_MS", "30000"),
        ])
    }
}
