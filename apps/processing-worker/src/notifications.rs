//! Business notification content and recoverable preparation inside the worker transaction.

pub(crate) mod analysis;
mod delivery;
pub(crate) mod ocr;
mod preparation;
mod runtime;
pub(crate) mod store;

pub(crate) use runtime::{NotificationDriver, NotificationHandle};

pub(crate) use momo_notifications::{
    NotificationConfigError, NotificationEnvelope, NotificationKind, NotificationRejection,
    NotificationReservation, NotificationSink, PreparedNotification,
};

pub(crate) type NotificationConfig = Option<momo_notifications::DiscordClient>;

pub(crate) fn config_from_environment() -> Result<NotificationConfig, NotificationConfigError> {
    use std::env;
    match env::var("RESULT_NOTIFICATIONS_MODE").as_deref() {
        Ok("disabled") | Err(env::VarError::NotPresent) => Ok(None),
        Ok("discord") => {
            let required = |key| env::var(key).map_err(|_error| NotificationConfigError);
            let recorder = env::var("RESULT_NOTIFICATIONS_DISCORD_API_BASE");
            let recorder = match &recorder {
                Ok(base)
                    if env::var("ANALYSIS_SMOKE_SERVICES_ARE_ISOLATED").as_deref()
                        == Ok("true") =>
                {
                    Some(base.as_str())
                }
                Err(env::VarError::NotPresent) => None,
                _ => return Err(NotificationConfigError),
            };
            momo_notifications::DiscordClient::new(
                &required("DISCORD_BOT_TOKEN")?,
                &required("DISCORD_CHANNEL_ID")?,
                &required("RESULT_NOTIFICATIONS_WEB_ORIGIN")?,
                recorder,
            )
            .map(Some)
        }
        Ok(_) | Err(env::VarError::NotUnicode(_)) => Err(NotificationConfigError),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SkipReason {
    TransportDisabled,
    SenderClosed,
    Capacity,
    PayloadBound,
    InvalidSnapshot,
    MissingBaseline,
    NoMatchMutation,
    NoInputChanges,
    SettingOff,
    ComparisonTimeout,
    FinalizationBudget,
    PreparationTimeout,
    PreparationFailed,
}

impl From<NotificationRejection> for SkipReason {
    fn from(reason: NotificationRejection) -> Self {
        match reason {
            NotificationRejection::TransportDisabled => Self::TransportDisabled,
            NotificationRejection::SenderClosed => Self::SenderClosed,
            NotificationRejection::Capacity => Self::Capacity,
            NotificationRejection::PayloadBound => Self::PayloadBound,
            NotificationRejection::InvalidEnvelope => Self::InvalidSnapshot,
        }
    }
}

pub(crate) fn log_skip(kind: &'static str, job_id: &str, reason: SkipReason) {
    tracing::info!(event = "result_notification_skipped", kind, source_job_id = job_id, reason = ?reason);
}

#[cfg(test)]
mod bounds_tests;
