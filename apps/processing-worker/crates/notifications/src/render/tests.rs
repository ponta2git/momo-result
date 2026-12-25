#![expect(
    clippy::panic_in_result_fn,
    reason = "fixture parsing errors propagate; assertions report renderer drift"
)]

use serde::Deserialize;
use serde_json::{Value, json};

use super::*;

type TestResult = Result<(), Box<dyn std::error::Error>>;
// Stored deliveries must reproduce the original part boundaries and nonces on retry.
// Captured from the previous renderer in summit at 3936302f.
const OCR: &str = include_str!("fixtures/ocr.json");
const ANALYSIS: &str = include_str!("fixtures/analysis.json");
const LEGACY: &str = include_str!("fixtures/legacy-analysis.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Golden {
    payload: Value,
    context: Context,
    renderer_version: i32,
    parts: Vec<Part>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    web_origin: String,
}

#[derive(Deserialize)]
struct Part {
    content: String,
    nonce: String,
}

fn change(payload: &mut Value, path: &str, value: Value) -> TestResult {
    *payload
        .pointer_mut(path)
        .ok_or("missing test fixture field")? = value;
    Ok(())
}

#[test]
fn pinned_content_boundaries_and_nonces_match_including_late_part_lookup() -> TestResult {
    for (fixture, mode) in [
        (OCR, RenderMode::New),
        (ANALYSIS, RenderMode::New),
        (LEGACY, RenderMode::Stored),
    ] {
        let golden: Golden = serde_json::from_str(fixture)?;
        let plan = plan(&golden.payload, &golden.context.web_origin, mode)?.into_owned();
        assert_eq!(plan.renderer_version(), golden.renderer_version);
        assert_eq!(plan.part_count(), golden.parts.len());
        assert_eq!(plan.content(usize::MAX), None);
        assert_eq!(plan.content(golden.parts.len()), None);
        let id = golden
            .payload
            .get("notificationId")
            .and_then(Value::as_str)
            .ok_or("missing ID")?
            .to_owned();
        drop(golden.payload);
        for (index, expected) in golden.parts.iter().enumerate().rev() {
            assert_eq!(
                plan.content(index).as_deref(),
                Some(expected.content.as_str())
            );
            assert_eq!(nonce(&id, index), expected.nonce);
        }
    }
    Ok(())
}

#[test]
fn old_limits_apply_to_saved_rows_and_invalid_data_isolated() -> TestResult {
    let mut golden: Golden = serde_json::from_str(LEGACY)?;
    assert_eq!(
        plan(&golden.payload, &golden.context.web_origin, RenderMode::New).err(),
        Some(RenderError::TooLarge)
    );
    change(
        &mut golden.payload,
        "/occurredAt",
        json!("2025-02-29T09:59:59.000Z"),
    )?;
    assert_eq!(
        plan(
            &golden.payload,
            &golden.context.web_origin,
            RenderMode::Stored
        )
        .err(),
        Some(RenderError::InvalidPayload)
    );
    change(&mut golden.payload, "/schemaVersion", json!(2))?;
    assert_eq!(
        plan(
            &golden.payload,
            &golden.context.web_origin,
            RenderMode::Stored
        )
        .err(),
        Some(RenderError::UnsupportedVersion)
    );
    let mut ocr: Golden = serde_json::from_str(OCR)?;
    change(&mut ocr.payload, "/schemaVersion", json!(1))?;
    assert_eq!(
        plan(&ocr.payload, &ocr.context.web_origin, RenderMode::Stored).err(),
        Some(RenderError::UnsupportedVersion)
    );
    Ok(())
}

#[test]
fn split_prefers_newlines_and_preserves_astral_characters_and_escape_pairs() -> TestResult {
    for (prefix, suffix, expected) in [
        ("a".repeat(1899), "😀end", 1899),
        ("a".repeat(1899), "\\*end", 1899),
        ("a".repeat(1898), "\\\\end", 1900),
        (format!("head\n{}", "a".repeat(1895)), "next", 5),
        ("a".repeat(1899), "\nend", 1900),
        ("a".repeat(1900), "\nend", 1900),
    ] {
        let mut text = chunks::Text::default();
        text.plain(prefix.as_str());
        text.plain(suffix);
        let parts = text.finish(2)?;
        assert_eq!(parts.len(), 2);
        let body = parts.content(0).ok_or("part 0 missing")?;
        assert_eq!(
            body.split_once('\n')
                .ok_or("header missing")?
                .1
                .encode_utf16()
                .count(),
            expected
        );
    }
    Ok(())
}

#[test]
fn retains_large_escaped_text_with_bounded_random_access() -> TestResult {
    let mut golden: Golden = serde_json::from_str(ANALYSIS)?;
    let repetitions = 8 * 1024 * 1024 - 8192;
    change(
        &mut golden.payload,
        "/data/gameTitleName",
        json!(format!("界{}", "*".repeat(repetitions))),
    )?;
    let rendered = plan(
        &golden.payload,
        &golden.context.web_origin,
        RenderMode::Stored,
    )?;
    assert!(
        rendered.part_count() > 8_000,
        "exercise the historical part range"
    );
    let mut escaped = 0;
    for index in 0..rendered.part_count() {
        let content = rendered.content(index).ok_or("part missing")?;
        assert!(
            content.encode_utf16().count() <= 2_000,
            "Discord message length"
        );
        escaped += content.matches("\\*").count();
    }
    assert_eq!(escaped, repetitions);
    Ok(())
}

#[test]
fn ranks_round_like_javascript_and_links_apply_distinct_encodings() -> TestResult {
    let mut golden: Golden = serde_json::from_str(ANALYSIS)?;
    change(
        &mut golden.payload,
        "/data/overall/0/after/averageRank",
        json!(2.125),
    )?;
    change(
        &mut golden.payload,
        "/data/overall/1/after/averageRank",
        json!(2.675),
    )?;
    change(
        &mut golden.payload,
        "/data/gameTitleId",
        json!("title !~()/界"),
    )?;
    change(
        &mut golden.payload,
        "/data/matches/0/matchId",
        json!("a !~()/界"),
    )?;
    change(
        &mut golden.payload,
        "/data/matches/0/note",
        json!("@everyone <@123> `x` _a_"),
    )?;
    let body = plan(&golden.payload, &golden.context.web_origin, RenderMode::New)?
        .content(0)
        .ok_or("missing content")?;
    for wanted in [
        "2.13位",
        "2.67位",
        "gameTitleId=title+%21%7E%28%29%2F%E7%95%8C",
        "/matches/a%20!~()%2F%E7%95%8C",
        "@everyone \\<@123\\> \\`x\\` \\_a\\_",
    ] {
        assert!(body.contains(wanted), "missing rendered fragment {wanted}");
    }
    Ok(())
}

#[test]
fn ocr_keeps_failure_order_and_confirmation_link_when_title_is_shortened() -> TestResult {
    let mut fixture: Golden = serde_json::from_str(OCR)?;
    change(
        &mut fixture.payload,
        "/data/context/gameTitleName",
        json!("😀*".repeat(67)),
    )?;
    change(
        &mut fixture.payload,
        "/data/context/matchNoInEvent",
        json!(2_147_483_647),
    )?;
    change(
        &mut fixture.payload,
        "/data/failures",
        json!([
            {"screenType":"incident_log","reason":"cancelled"},
            {"screenType":"revenue","reason":"admission_failed"},
            {"screenType":"total_assets","reason":"ocr_timeout"}
        ]),
    )?;
    let origin = format!("https://{}.test", "a".repeat(1_770));
    let message = plan(&fixture.payload, &origin, RenderMode::Stored)?
        .content(0)
        .ok_or("missing OCR message")?;
    assert!(
        message.encode_utf16().count() <= 2_000 && message.contains("…（省略）"),
        "optional title fits remaining units"
    );
    assert!(message.contains("総資産: 読み取りの制限時間を超えました。\n物件収益: 画像を受け付けられませんでした。\n事件簿: 読み取りが中止されました。"), "failure order is contractual");
    assert!(
        message.ends_with(&format!("下書きを確認: <{origin}/review/draft-1>")),
        "link must stay intact"
    );
    Ok(())
}

#[test]
fn retained_rank_shapes_and_reused_empty_scope_remain_distinct() -> TestResult {
    let mut fixture: Golden = serde_json::from_str(ANALYSIS)?;
    let item = &mut fixture.payload;
    change(item, "/data/disposition", json!("reused"))?;
    let identity = item
        .pointer("/data/currentAnalysis")
        .ok_or("identity")?
        .clone();
    change(item, "/data/previousAnalysis", identity)?;
    change(item, "/data/matches", json!([]))?;
    for (index, mode) in ["initial", "empty", "incomparable", "reused"]
        .iter()
        .enumerate()
    {
        let rank = item
            .pointer_mut(&format!("/data/overall/{index}"))
            .ok_or("rank")?;
        change(rank, "/comparison", json!(mode))?;
        change(rank, "/delta", Value::Null)?;
        match *mode {
            "initial" => change(rank, "/before", Value::Null)?,
            "empty" => change(rank, "/after", json!({"averageRank":null, "matchCount":0}))?,
            "reused" => {
                let after = rank.get("after").ok_or("rank sample")?.clone();
                change(rank, "/before", after)?;
                change(rank, "/delta", json!(0))?;
            }
            _ => {}
        }
    }
    let body = plan(item, &fixture.context.web_origin, RenderMode::Stored)?
        .content(0)
        .ok_or("missing ranks")?;
    for required in [
        "前回なし →",
        "/ 初回",
        "対象なし（0試合） / 対象なし",
        "/ 比較不可",
        "再利用（比較の更新なし）",
        "分析完了（既存分析を再利用）",
        "追加・変更試合: なし",
    ] {
        assert!(
            body.contains(required),
            "missing retained rank rendering {required}"
        );
    }
    assert!(
        !body.contains("銀次"),
        "no changed matches has no aggregate ginji claim"
    );
    Ok(())
}
