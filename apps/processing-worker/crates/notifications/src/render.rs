//! The retained Discord renderers. Their exact text and part boundaries are persistent data.
//! The OCR and analysis message templates live in `ocr/message.rs` and `analysis/message.rs`.

mod analysis;
mod chunks;
mod ocr;
mod wire;

pub use analysis::message::DELETED_SEASON_NAME;
pub use ocr::message::OCR_TITLE_ELLIPSIS;

use crate::NotificationKind;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;
use time::{Date, OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};
use url::Url;

/// Admission and replay share the renderer; stored snapshots have a larger historical budget.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RenderMode {
    /// Validate current producer field limits and the new notification part budget.
    New,
    /// Replay the complete frozen snapshot up to its original rendering limit.
    Stored,
}

/// Maximum parts for a new analysis notification.
pub const NEW_PART_LIMIT: usize = 128;
/// Maximum parts for an already accepted analysis notification.
pub const STORED_PART_LIMIT: usize = 10_000;

/// Safe, bounded diagnostic for notification preparation.
#[derive(Clone, Copy, Debug, Eq, Error, PartialEq)]
pub enum RenderError {
    /// The saved data does not match its payload contract.
    #[error("invalid_payload")]
    InvalidPayload,
    /// This wire version has no active renderer.
    #[error("unsupported_version")]
    UnsupportedVersion,
    /// The notification cannot fit its applicable field, link or part limits.
    #[error("payload_too_large")]
    TooLarge,
    /// A public application origin is required to build confirmation links.
    #[error("invalid_origin")]
    InvalidOrigin,
}

/// An immutable rendering plan. Large user text can stay borrowed until the plan leaves validation.
pub struct RenderPlan<'a>(Body<'a>);

enum Body<'a> {
    Ocr(String),
    Analysis(chunks::Chunks<'a>),
}

impl RenderPlan<'_> {
    /// Retain only the input spans used by the renderer after releasing the deserialized payload.
    /// Part boundaries and lazy Markdown escaping are preserved for random-access delivery.
    #[must_use]
    pub fn into_owned(self) -> RenderPlan<'static> {
        RenderPlan(match self.0 {
            Body::Ocr(content) => Body::Ocr(content),
            Body::Analysis(parts) => Body::Analysis(parts.into_owned()),
        })
    }

    /// The version persisted with the first delivery context.
    #[must_use]
    pub const fn renderer_version(&self) -> i32 {
        match self.0 {
            Body::Ocr(_) => ocr::RENDERER_VERSION,
            Body::Analysis(_) => analysis::RENDERER_VERSION,
        }
    }

    /// Number of consecutive, zero-based parts in the plan.
    #[must_use]
    pub const fn part_count(&self) -> usize {
        match &self.0 {
            Body::Ocr(_) => 1,
            Body::Analysis(parts) => parts.len(),
        }
    }

    /// Allocate just the requested message, including the historical analysis part header.
    #[must_use]
    pub fn content(&self, part_no: usize) -> Option<String> {
        match &self.0 {
            Body::Ocr(content) => (part_no == 0).then(|| content.clone()),
            Body::Analysis(parts) => parts.content(part_no),
        }
    }
}

/// Prepare the supported version of an already frozen wire envelope.
///
/// # Errors
/// Rejects unsupported versions, invalid data or origins, and exceeded bounds.
pub fn plan<'a>(
    payload: &'a Value,
    web_origin: &str,
    mode: RenderMode,
) -> Result<RenderPlan<'a>, RenderError> {
    use RenderError::{InvalidPayload, UnsupportedVersion};
    let kind = NotificationKind::from_wire(
        payload
            .get("kind")
            .and_then(Value::as_str)
            .ok_or(UnsupportedVersion)?,
        payload.get("schemaVersion").and_then(Value::as_f64),
    )
    .ok_or(UnsupportedVersion)?;
    let source = payload
        .get("sourceJobId")
        .and_then(Value::as_str)
        .ok_or(InvalidPayload)?;
    if payload.as_object().is_none_or(|object| object.len() != 7)
        || !crate::valid_source_id(source)
        || payload.get("notificationId").and_then(Value::as_str)
            != Some(kind.notification_id(source).as_str())
        || !payload
            .get("settingsGeneration")
            .and_then(Value::as_str)
            .is_some_and(wire::decimal)
    {
        return Err(InvalidPayload);
    }
    let occurred = timestamp(
        payload
            .get("occurredAt")
            .and_then(Value::as_str)
            .ok_or(InvalidPayload)?,
    )?;
    let data = payload.get("data").ok_or(InvalidPayload)?;
    let links = Links(application_origin(web_origin)?);
    Ok(RenderPlan(match kind {
        NotificationKind::OcrCompleted => Body::Ocr(ocr::render(data, source, &occurred, &links)?),
        NotificationKind::AnalysisCompleted => {
            Body::Analysis(analysis::render(data, &occurred, &links, mode)?)
        }
    }))
}

/// The legacy nonce is the first 25 base64url characters of SHA-256(JSON([id, partNo])).
/// Stable identities contain only wire-safe ASCII. Serialize the ID to retain JSON escaping.
#[must_use]
pub fn nonce(id: &str, part_no: usize) -> String {
    let mut hash = Sha256::new();
    hash.update(b"[");
    // Serializing a string into a String has no fallible data or I/O.
    hash.update(Value::String(id.to_owned()).to_string());
    hash.update(format!(",{part_no}]"));
    let mut encoded = URL_SAFE_NO_PAD.encode(hash.finalize());
    encoded.truncate(25);
    encoded
}

const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

struct Links(Url);

/// The same web-origin contract applies to new configuration and to a frozen delivery context.
pub(crate) fn application_origin(value: &str) -> Result<Url, RenderError> {
    let mut url = Url::parse(value).map_err(|_error| RenderError::InvalidOrigin)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || (url.scheme() == "http" && local))
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some_and(|query| !query.is_empty())
        || url.fragment().is_some_and(|fragment| !fragment.is_empty())
    {
        return Err(RenderError::InvalidOrigin);
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

impl Links {
    fn path(&self, prefix: &str, id: &str) -> Result<String, RenderError> {
        let path = format!("/{prefix}/{}", utf8_percent_encode(id, COMPONENT));
        let url = self
            .0
            .join(&path)
            .map_err(|_error| RenderError::InvalidPayload)?;
        Self::link(&url)
    }

    fn series(&self, title: &str) -> Result<String, RenderError> {
        let mut url = self.0.clone();
        url.set_path("/analytics/series");
        url.query_pairs_mut().append_pair("gameTitleId", title);
        Self::link(&url)
    }

    fn link(url: &Url) -> Result<String, RenderError> {
        if url.as_str().len() > 1_800 {
            return Err(RenderError::TooLarge);
        }
        Ok(format!("<{url}>"))
    }
}

fn timestamp(value: &str) -> Result<String, RenderError> {
    // The wire timestamps are canonical UTC with milliseconds. RFC3339 alone accepts offsets,
    // variable precision and leap seconds which the original Date.toISOString() rejected.
    if value.len() != 24
        || !value.ends_with('Z')
        || value.as_bytes().get(19) != Some(&b'.')
        || value.as_bytes().get(10) != Some(&b'T')
        || value.get(17..19) == Some("60")
    {
        return Err(RenderError::InvalidPayload);
    }
    let date =
        OffsetDateTime::parse(value, &Rfc3339).map_err(|_error| RenderError::InvalidPayload)?;
    let offset = UtcOffset::from_hms(9, 0, 0).map_err(|_error| RenderError::InvalidPayload)?;
    let jst = date
        .checked_to_offset(offset)
        .ok_or(RenderError::InvalidPayload)?;
    Ok(format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02} JST",
        jst.year(),
        u8::from(jst.month()),
        jst.day(),
        jst.hour(),
        jst.minute(),
        jst.second()
    ))
}

fn valid_date(value: &str) -> bool {
    // Date::from_calendar_date checks month lengths and leap years.
    let mut fields = value.split('-');
    let parsed = (|| {
        let year = fields.next()?.parse::<i32>().ok()?;
        let month = fields.next()?.parse::<u8>().ok()?.try_into().ok()?;
        let day = fields.next()?.parse::<u8>().ok()?;
        Date::from_calendar_date(year, month, day).ok()
    })();
    parsed.is_some_and(|date| date.to_string() == value)
}

#[cfg(test)]
mod tests;
