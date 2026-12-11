use serde::Deserialize;
use serde_json::Value;

use super::{
    Links, RenderError,
    chunks::escapes,
    valid_date,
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

impl Screen {
    const fn label(self) -> &'static str {
        match self {
            Self::TotalAssets => "総資産",
            Self::Revenue => "物件収益",
            Self::IncidentLog => "事件簿",
        }
    }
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

impl Reason {
    const fn label(self) -> &'static str {
        match self {
            Self::AdmissionFailed => "画像を受け付けられませんでした。",
            Self::AdmissionTimeout => "画像の受付期限を過ぎました。",
            Self::OcrFailed => "画像を読み取れませんでした。",
            Self::OcrTimeout => "読み取りの制限時間を超えました。",
            Self::Cancelled => "読み取りが中止されました。",
        }
    }
}

pub(super) fn render(
    data: &Value,
    source: &str,
    occurred: &str,
    urls: &Links,
) -> Result<String, RenderError> {
    let mut ocr = Ocr::deserialize(data).map_err(|_error| RenderError::InvalidPayload)?;
    if source.strip_prefix("submission:") != Some(ocr.submission_id)
        || uuid::Uuid::parse_str(ocr.submission_id).is_err()
        || ocr.submission_id.len() != 36
        || !crate::valid_source_id(ocr.match_draft_id)
        || ocr.context.held_date_iso.is_some_and(|s| !valid_date(s))
        || ocr
            .context
            .match_no_in_event
            .is_some_and(|n| !(1..=2_147_483_647).contains(&n.0))
        || ocr
            .context
            .game_title_name
            .is_some_and(|s| s.chars().nth(201).is_some())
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
    let mut lines = vec!["OCRの処理が終了しました。".to_owned()];
    if let Some(day) = ocr.context.held_date_iso {
        lines.push(format!("開催日: {day}"));
    }
    if let Some(n) = ocr.context.match_no_in_event {
        lines.push(format!("試合番号: 第{}試合", n.0));
    }
    lines.push(format!("完了日時: {occurred}"));
    if !ocr.failures.is_empty() {
        lines.push(String::new());
        lines.push("読み取れなかった画像:".into());
        for failure in ocr.failures {
            lines.push(format!(
                "{}: {}",
                failure.screen_type.label(),
                failure.reason.label()
            ));
        }
    }
    lines.push(String::new());
    lines.push(format!(
        "下書きを確認: {}",
        urls.path("review", ocr.match_draft_id)?
    ));
    if let Some(title) = ocr.context.game_title_name {
        let available = 2_000_usize.saturating_sub(
            lines.join("\n").encode_utf16().count() + "作品: \n".encode_utf16().count(),
        );
        lines.insert(1, format!("作品: {}", fit_title(title, available)));
    }
    let content = lines.join("\n");
    if content.encode_utf16().count() > 2_000 {
        return Err(RenderError::TooLarge);
    }
    Ok(content)
}

fn fit_title(title: &str, available: usize) -> String {
    const SUFFIX: &str = "…（省略）";
    let escaped_len = title
        .chars()
        .map(|c| c.len_utf16() + usize::from(escapes(c)))
        .sum::<usize>();
    let truncate = escaped_len > available;
    let limit = if truncate {
        available.saturating_sub(SUFFIX.encode_utf16().count())
    } else {
        available
    };
    let mut out = String::new();
    let mut units = 0;
    for c in title.chars() {
        units += c.len_utf16() + usize::from(escapes(c));
        if units > limit {
            break;
        }
        if escapes(c) {
            out.push('\\');
        }
        out.push(c);
    }
    if truncate {
        out.push_str(SUFFIX);
    }
    out
}
