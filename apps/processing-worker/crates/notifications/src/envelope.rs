//! Bind wire identity and version to the notification kind.

use serde::Serialize;

/// OCR v2 uses the submission as the source of one completion event.
pub const OCR_SUBMISSION_PREFIX: &str = "submission:";

/// Supported wire kinds with fixed versions and complete JSONB limits.
#[derive(Clone, Copy, Eq, PartialEq)]
pub enum NotificationKind {
    /// A completed OCR submission.
    OcrCompleted,
    /// A completed logical analysis job.
    AnalysisCompleted,
}

impl NotificationKind {
    /// All payload kinds understood by this worker, including its database queries.
    pub const ALL: [Self; 2] = [Self::OcrCompleted, Self::AnalysisCompleted];

    /// Current wire schema for receipt and replay, independent of the renderer version.
    #[must_use]
    pub const fn schema_version(self) -> i32 {
        match self {
            Self::OcrCompleted => 2,
            Self::AnalysisCompleted => 1,
        }
    }

    /// Read a supported wire kind and numeric schema (including decimal-spelled JSONB integers).
    #[must_use]
    pub fn from_wire(kind: &str, version: Option<f64>) -> Option<Self> {
        Self::from_name(kind).filter(|item| version == Some(f64::from(item.schema_version())))
    }

    /// Read the stable name of a result kind from a stored row.
    #[must_use]
    pub fn from_name(kind: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|item| item.as_str() == kind)
    }

    /// Maximum UTF-8 bytes of the complete envelope in PostgreSQL JSONB text form.
    #[must_use]
    pub const fn maximum_jsonb_bytes(self) -> usize {
        match self {
            Self::OcrCompleted => 16 * 1024,
            Self::AnalysisCompleted => 256 * 1024,
        }
    }

    /// Stable wire kind used by producers and receipt matching.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OcrCompleted => "ocr_completed",
            Self::AnalysisCompleted => "analysis_completed",
        }
    }

    /// Deduplication and delivery identity of a stable source job.
    #[must_use]
    pub fn notification_id(self, source_job_id: &str) -> String {
        format!("result:{}:{source_job_id}", self.as_str())
    }
}

impl Serialize for NotificationKind {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

/// Whether the shared wire source ID fits its ASCII contract.
#[must_use]
pub fn valid_source_id(value: &str) -> bool {
    value.len() <= usize::from(crate::payload_limits::MAXIMUM_SOURCE_ID_BYTES)
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte))
}

/// Bind producer content to the kind's identity and schema version.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationEnvelope<'a, T> {
    notification_id: String,
    kind: NotificationKind,
    // Private so producers cannot construct an independently versioned or mismatched envelope.
    schema_version: i32,
    source_job_id: &'a str,
    occurred_at: String,
    settings_generation: String,
    data: T,
}

impl<'a, T> NotificationEnvelope<'a, T> {
    /// Stable notification identity derived from kind and source job.
    pub fn notification_id(&self) -> &str {
        &self.notification_id
    }

    pub(super) const fn maximum_jsonb_bytes(&self) -> usize {
        self.kind.maximum_jsonb_bytes()
    }

    pub(super) const fn source_job_id(&self) -> &str {
        self.source_job_id
    }

    /// Freeze producer-supplied content, time and settings generation under a wire identity.
    /// Domain payload validation remains the producer's responsibility.
    pub fn new(
        kind: NotificationKind,
        source_job_id: &'a str,
        occurred_at: String,
        settings_generation: String,
        data: T,
    ) -> Self {
        Self {
            notification_id: kind.notification_id(source_job_id),
            kind,
            schema_version: kind.schema_version(),
            source_job_id,
            occurred_at,
            settings_generation,
            data,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[expect(
        clippy::panic_in_result_fn,
        reason = "wire assertions report drift while serialization failures propagate"
    )]
    fn wire_identity_is_bound_to_kind_and_logical_job() -> serde_json::Result<()> {
        for (kind, wire) in [
            (NotificationKind::OcrCompleted, "ocr_completed"),
            (NotificationKind::AnalysisCompleted, "analysis_completed"),
        ] {
            let envelope = NotificationEnvelope::new(
                kind,
                "logical:job-1",
                "2026-01-01T00:00:00.000Z".to_owned(),
                "9007199254740993".to_owned(),
                (),
            );
            assert_eq!(
                serde_json::to_value(envelope)?,
                serde_json::json!({
                    "notificationId": format!("result:{wire}:logical:job-1"),
                    "kind": wire, "schemaVersion": if wire == "ocr_completed" { 2 } else { 1 }, "sourceJobId": "logical:job-1",
                    "occurredAt": "2026-01-01T00:00:00.000Z",
                    "settingsGeneration": "9007199254740993", "data": null
                })
            );
        }
        Ok(())
    }
}
