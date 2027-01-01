#![expect(
    clippy::panic_in_result_fn,
    reason = "fixture setup errors propagate separately from assertions on transport outcomes"
)]

use std::{net::Ipv4Addr, time::Duration};

use momo_analysis_core::insight::Request;
use rstest::rstest;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

use super::{Outcome, Provider, RESPONSE_BYTES, TARIFF, billing};

type Result<T = ()> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

fn material() -> Request {
    Request {
        version: momo_analysis_core::insight::VERSION,
        instructions: "次戦に向けて提案してください。",
        input: json!({"opponents":["アオイ","ハル","ソラ"]}),
        schema: json!({"type":"object","properties":{},"required":[],"additionalProperties":false}),
    }
}

fn completed() -> Value {
    json!({
        "model":"gpt-6.2-sol","status":"completed","service_tier":"default",
        "output":[{"type":"reasoning"},{"type":"message","role":"assistant","status":"completed",
            "content":[{"type":"output_text","text":"{}"}]}],
        "usage":{
            "input_tokens":12000,"output_tokens":8000,"total_tokens":20000,
            "input_tokens_details":{"cached_tokens":3999,"cache_write_tokens":7000,
                "cache_write_tokens_details":{"ttl_30m_tokens":3000,"ttl_12h_tokens":4000}},
            "output_tokens_details":{"reasoning_tokens":5000}
        }
    })
}

pub(in crate::insights) fn http(body: &str) -> String {
    format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{body}")
}

pub(in crate::insights) async fn exchange(
    listener: &TcpListener,
    path: &str,
    reply: &str,
) -> Result<Value> {
    let (socket, _peer) = listener.accept().await?;
    let mut reader = BufReader::new(socket);
    let mut line = String::new();
    reader.read_line(&mut line).await?;
    if line != format!("POST /v1/responses{path} HTTP/1.1\r\n") {
        return Err("unexpected endpoint".into());
    }
    let mut authorization = false;
    let mut length = None;
    loop {
        line.clear();
        if reader.read_line(&mut line).await? == 0 || line == "\r\n" {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("content-length") {
                length = Some(value.trim().parse::<usize>()?);
            }
            if key.eq_ignore_ascii_case("authorization") {
                authorization = value.trim() == "Bearer fixture";
            }
        }
    }
    if !authorization {
        return Err("missing fixture authorization".into());
    }
    let mut body = vec![0; length.ok_or("missing length")?];
    reader.read_exact(&mut body).await?;
    reader.get_mut().write_all(reply.as_bytes()).await?;
    Ok(serde_json::from_slice(&body)?)
}

async fn round_trip(reply: String) -> Result<Outcome> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let provider = Provider::for_test(listener.local_addr()?).ok_or("fixture client")?;
    let server = async {
        let counted = exchange(
            &listener,
            "/input_tokens",
            &http(r#"{"input_tokens":12000}"#),
        )
        .await?;
        let generated = exchange(&listener, "", &reply).await?;
        let request = material();
        assert_eq!(
            counted,
            json!({
                "model": "gpt-6.2-sol",
                "instructions": request.instructions,
                "input": format!("今回の資料\n{}", request.input),
                "text": {"format": {"type": "json_schema", "name": "series_review",
                    "strict": true, "schema": request.schema}},
                "reasoning": {"effort": "medium"},
                "tools": [],
                "tool_choice": "none",
                "truncation": "disabled"
            })
        );
        let mut expected = counted;
        expected
            .as_object_mut()
            .ok_or("missing count body")?
            .extend([
                ("service_tier".into(), json!("default")),
                ("max_output_tokens".into(), json!(8000)),
                ("store".into(), json!(false)),
            ]);
        assert_eq!(generated, expected);
        Result::Ok(())
    };
    let client = async {
        let counted = provider.count_request(&material()).await?;
        Result::Ok(provider.send(counted).await)
    };
    let (outcome, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::try_join!(client, server)
    })
    .await??;
    Ok(outcome)
}

#[test]
fn only_explicit_known_rates_and_isolated_test_endpoints_are_accepted() -> Result {
    assert_eq!(billing::ceiling(TARIFF), Some(140_000));
    assert!(Provider::new("fixture", "").is_none(), "missing prices");
    assert!(
        Provider::new("fixture", "another-rate").is_none(),
        "unrecognized prices"
    );
    assert!(Provider::new("", TARIFF).is_none(), "empty credential");
    assert!(
        Provider::for_test("192.0.2.9:1".parse()?).is_none(),
        "non-loopback address"
    );
    Ok(())
}

#[test]
fn does_not_count_or_price_old_or_unknown_versions() {
    let mut request = material();
    for version in [
        "review-insight-v4",
        "review-insight-v5",
        "review-insight-v6",
        "review-insight-v7",
        "review-insight-v8",
        "review-insight-v9",
        "review-insight-v10",
        "review-insight-v11",
        "unrecognized",
    ] {
        request.version = version;
        assert!(
            super::bodies(&request).is_none(),
            "{version} must not be sent"
        );
    }
}

#[test]
fn generation_wire_size_includes_the_fields_added_after_counting() -> Result {
    let mut request = material();
    request.input = json!({"data": ""});
    let (_, empty) = super::bodies(&request).ok_or("missing fixture body")?;
    let capacity = super::REQUEST_BYTES - empty.len();
    for size in [capacity - 1, capacity] {
        request.input = json!({"data": "x".repeat(size)});
        let (count, generation) = super::bodies(&request).ok_or("valid body rejected")?;
        assert_eq!(generation.len(), empty.len() + size);
        assert!(count.len() < generation.len(), "count omits send settings");
    }
    request.input = json!({"data": "x".repeat(capacity + 1)});
    assert!(super::bodies(&request).is_none(), "one byte over the limit");
    Ok(())
}

#[rstest]
#[case::over(json!(12001), "input_limit")]
#[case::zero(json!(0), "count_failed")]
#[case::invalid(json!("12000"), "count_failed")]
#[tokio::test]
async fn failed_counts_cannot_authorize_generation(
    #[case] tokens: Value,
    #[case] code: &str,
) -> Result {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let provider = Provider::for_test(listener.local_addr()?).ok_or("fixture client")?;
    let reply = http(&json!({"input_tokens": tokens}).to_string());
    let request = material();
    let (count, served) = tokio::join!(
        provider.count_request(&request),
        exchange(&listener, "/input_tokens", &reply)
    );
    served?;
    assert_eq!(count.err(), Some(code));
    Ok(())
}

#[tokio::test]
async fn reconciles_disjoint_cache_rates_and_charges_reasoning_once() -> Result {
    let outcome = round_trip(http(&completed().to_string())).await?;
    assert_eq!(outcome.code, "completed");
    assert_eq!(outcome.charge, Some(109_902));
    assert_eq!(outcome.answer, Some(json!({})));
    Ok(())
}

#[test]
fn reasoning_breakdown_never_adds_a_second_charge() -> Result {
    let mut response = completed();
    response
        .get_mut("usage")
        .and_then(Value::as_object_mut)
        .ok_or("usage")?
        .remove("output_tokens_details");
    assert_eq!(billing::charge(&response, 12_000), Some(109_902));
    for count in [None, Some(0), Some(8_000)] {
        let usage = response
            .get_mut("usage")
            .and_then(Value::as_object_mut)
            .ok_or("usage")?;
        usage.insert(
            "output_tokens_details".to_owned(),
            json!({"reasoning_tokens": count}),
        );
        assert_eq!(billing::charge(&response, 12_000), Some(109_902));
    }
    Ok(())
}

#[tokio::test]
async fn a_stalled_generation_expires_without_releasing_its_reservation() -> Result {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let provider = Provider::for_test(listener.local_addr()?).ok_or("fixture client")?;
    let reply = http(r#"{"input_tokens":11999}"#);
    let request = material();
    let (count, served) = tokio::join!(
        provider.count_request(&request),
        exchange(&listener, "/input_tokens", &reply)
    );
    served?;
    let counted = count?;
    let stall = async {
        let (socket, _peer) = listener.accept().await?;
        // The TCP handshake must happen before switching to simulated time.
        tokio::time::pause();
        tokio::time::advance(super::SEND_TIMEOUT + Duration::from_secs(1)).await;
        Result::Ok(socket)
    };
    let (result, accepted) = tokio::join!(
        tokio::time::timeout(
            super::SEND_TIMEOUT + Duration::from_secs(5),
            provider.send(counted)
        ),
        stall
    );
    drop(accepted?);
    let outcome = result?;
    assert_eq!(outcome.code, "delivery_unknown");
    assert_eq!(outcome.charge, None);
    Ok(())
}

#[rstest]
#[case::incomplete("/status", json!("incomplete"), "incomplete")]
#[case::failure("/status", json!("failed"), "provider_failed")]
#[case::refusal("/output/1/content/0", json!({"type":"refusal","refusal":"omitted"}), "refusal")]
#[case::malformed("/output/1/content/0/text", json!("not JSON"), "invalid_answer")]
#[case::ambiguous("/output/1/content", json!([]), "invalid_output")]
#[case::different_tariff("/service_tier", json!("fast"), "usage_unknown")]
#[case::different_model("/model", json!("replacement"), "usage_unknown")]
#[case::inconsistent_count("/usage/input_tokens", json!(11_999), "usage_unknown")]
#[case::over_output("/usage/output_tokens", json!(8_001), "usage_unknown")]
#[case::reasoning_over_output("/usage/output_tokens_details/reasoning_tokens", json!(8_001), "usage_unknown")]
#[case::invalid_reasoning("/usage/output_tokens_details/reasoning_tokens", json!(-1), "usage_unknown")]
#[case::fractional_reasoning("/usage/output_tokens_details/reasoning_tokens", json!(9.5), "usage_unknown")]
#[case::no_usage("/usage", Value::Null, "usage_unknown")]
#[case::unpriced_write(
    "/usage/input_tokens_details/cache_write_tokens_details",
    Value::Null,
    "usage_unknown"
)]
#[case::bad_total("/usage/total_tokens", json!(20_001), "usage_unknown")]
#[case::bad_read("/usage/input_tokens_details/cached_tokens", json!(u64::MAX), "usage_unknown")]
#[case::bad_write("/usage/input_tokens_details/cache_write_tokens_details/ttl_30m_tokens", json!(u64::MAX), "usage_unknown")]
#[tokio::test]
async fn failed_answers_keep_valid_charges_but_ambiguous_costs_stay_reserved(
    #[case] pointer: &str,
    #[case] replacement: Value,
    #[case] code: &str,
) -> Result {
    let mut response = completed();
    *response
        .pointer_mut(pointer)
        .ok_or("missing fixture field")? = replacement;
    let outcome = round_trip(http(&response.to_string())).await?;
    assert_eq!(outcome.code, code);
    assert_eq!(outcome.charge, (code != "usage_unknown").then_some(109_902));
    assert_eq!(outcome.answer, None);
    Ok(())
}

#[rstest]
#[case::redirect("HTTP/1.1 307 Temporary Redirect\r\nLocation: /v1/responses/other\r\nContent-Length: 0\r\n\r\n".to_owned())]
#[case::busy("HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\n\r\n".to_owned())]
#[case::dropped(String::new())]
#[case::unparseable(http("incomplete"))]
#[case::oversize(http(&format!("{}{}", completed(), " ".repeat(RESPONSE_BYTES))))]
#[tokio::test]
async fn never_retries_or_redirects_uncertain_delivery(#[case] reply: String) -> Result {
    let outcome = round_trip(reply).await?;
    assert_eq!(outcome.code, "delivery_unknown");
    assert_eq!(outcome.charge, None);
    assert_eq!(outcome.answer, None);
    Ok(())
}
