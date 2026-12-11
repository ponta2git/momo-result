pub(super) mod message;

use crate::payload_limits::OCR_TITLE_PREFIX_CODE_POINTS;
pub(super) use message::RENDERER_VERSION;
use serde::Deserialize;
use serde_json::Value;

use super::{
    Links, RenderError, valid_date,
    wire::{Uint, nullable},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ocr<'a> {
    submission_id: &'a str,
    match_draft_id: &'a str,
    #[serde(borrow)]
    context: Context<'a>,
    failures: Vec<Failure>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Context<'a> {
    #[serde(borrow, deserialize_with = "nullable")]
    game_title_name: Option<&'a str>,
    #[serde(borrow, deserialize_with = "nullable")]
    held_date_iso: Option<&'a str>,
    #[serde(deserialize_with = "nullable")]
    match_no_in_event: Option<Uint>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Failure {
    screen_type: Screen,
    reason: Reason,
}

#[derive(Clone, Copy, Deserialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "snake_case")]
enum Screen {
    TotalAssets,
    Revenue,
    IncidentLog,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Reason {
    AdmissionFailed,
    AdmissionTimeout,
    OcrFailed,
    OcrTimeout,
    Cancelled,
}

pub(super) fn render(
    data: &Value,
    source: &str,
    occurred: &str,
    urls: &Links,
) -> Result<String, RenderError> {
    let mut ocr = Ocr::deserialize(data).map_err(|_error| RenderError::InvalidPayload)?;
    if source.strip_prefix(crate::OCR_SUBMISSION_PREFIX) != Some(ocr.submission_id)
        || uuid::Uuid::parse_str(ocr.submission_id).is_err()
        || ocr.submission_id.len() != 36
        || !crate::valid_source_id(ocr.match_draft_id)
        || ocr.context.held_date_iso.is_some_and(|s| !valid_date(s))
        || ocr
            .context
            .match_no_in_event
            .is_some_and(|n| !(1..=2_147_483_647).contains(&n.0))
        || ocr.context.game_title_name.is_some_and(|s| {
            s.chars()
                .nth(
                    usize::from(OCR_TITLE_PREFIX_CODE_POINTS)
                        + message::OCR_TITLE_ELLIPSIS.chars().count(),
                )
                .is_some()
        })
        || ocr.failures.len() > 3
    {
        return Err(RenderError::InvalidPayload);
    }
    ocr.failures.sort_unstable_by_key(|f| f.screen_type);
    if ocr
        .failures
        .windows(2)
        .any(|pair| matches!(pair, [a,b] if a.screen_type == b.screen_type))
    {
        return Err(RenderError::InvalidPayload);
    }
    message::render(ocr, occurred, urls)
}
