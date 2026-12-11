//! The retained OCR Discord message. Its text and the title allowance are planned together.

use super::{Ocr, Reason, Screen};
use crate::render::{Links, RenderError, chunks::escapes};

pub(in crate::render) const RENDERER_VERSION: i32 = 2;

const MESSAGE_UNITS: usize = 2_000;
const TITLE_PREFIX: &str = "作品: ";
/// Mark a game title shortened when the OCR snapshot is frozen.
pub const OCR_TITLE_ELLIPSIS: &str = "…";

pub(super) fn render(ocr: Ocr<'_>, occurred: &str, urls: &Links) -> Result<String, RenderError> {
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
        let available = MESSAGE_UNITS.saturating_sub(
            lines.join("\n").encode_utf16().count() + TITLE_PREFIX.encode_utf16().count() + 1,
        );
        lines.insert(1, format!("{TITLE_PREFIX}{}", fit_title(title, available)));
    }
    let content = lines.join("\n");
    if content.encode_utf16().count() > MESSAGE_UNITS {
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

impl Screen {
    const fn label(self) -> &'static str {
        match self {
            Self::TotalAssets => "総資産",
            Self::Revenue => "物件収益",
            Self::IncidentLog => "事件簿",
        }
    }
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
