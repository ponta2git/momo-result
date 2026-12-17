#![expect(
    clippy::panic_in_result_fn,
    reason = "test assertions report the violated admission contract while setup errors propagate"
)]

use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};

fn envelope() -> NotificationEnvelope<'static, serde_json::Value> {
    NotificationEnvelope::new(
        NotificationKind::OcrCompleted,
        "example-ocr-1",
        "2026-01-01T12:00:00.000Z".to_owned(),
        "0".to_owned(),
        serde_json::json!({"context": {"gameTitleName": null, "heldDateIso": null, "matchNoInEvent": null}}),
    )
}

#[test]
fn admission_bounds_cover_preparation_and_pending_requests()
-> Result<(), Box<dyn std::error::Error>> {
    let (sink, driver) = NotificationSink::channel();
    let reservations = (0..MAXIMUM_BYTES / MAXIMUM_WIRE_BYTES)
        .map(|_| sink.reserve(MAXIMUM_WIRE_BYTES))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_error| "byte reservations")?;
    assert!(
        matches!(sink.reserve(1), Err(NotificationRejection::Capacity)),
        "reserved bytes must include preparing payloads"
    );
    drop(reservations);
    for _ in 0..MAXIMUM_PENDING {
        sink.reserve(1024)
            .map_err(|_error| "count reservation")?
            .prepare_for_test(&envelope())
            .map_err(|_error| "prepare fixture")?
            .dispatch();
    }
    assert!(
        matches!(sink.reserve(1), Err(NotificationRejection::Capacity)),
        "pending sends must retain count permits"
    );
    drop(driver);
    assert!(
        matches!(sink.reserve(1), Err(NotificationRejection::SenderClosed)),
        "closed sender is not available"
    );
    Ok(())
}

#[test]
fn oversized_snapshot_is_discarded_and_releases_admission() -> Result<(), Box<dyn std::error::Error>>
{
    let (sink, _driver) = NotificationSink::channel();
    let reservation = sink.reserve(16).map_err(|_error| "fixture reservation")?;
    assert!(
        matches!(
            reservation.prepare_for_test(&envelope()),
            Err(NotificationRejection::PayloadBound)
        ),
        "bounded serialization cannot grow past its reservation"
    );
    // A single new reservation can fit even if the failed one leaked its permits.
    let _full_capacity = (0..MAXIMUM_PENDING)
        .map(|_| sink.reserve(MAXIMUM_BYTES / MAXIMUM_PENDING))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_error| "failed preparation must release both byte and count permits")?;
    Ok(())
}

#[test]
fn configuration_accepts_recorders_only_on_the_isolated_local_route() {
    for target in [
        "https://example.test/api/v10",
        "http://example.test:1234/api/v10",
        "http://localhost:1234/api/v10?query",
        "http://me@localhost:1234/api/v10",
        "http://localhost:1234/api/v9",
    ] {
        assert!(DiscordClient::new("test", "123", "https://example.test", Some(target)).is_err());
    }
    assert!(DiscordClient::new("test", "not-a-channel", "https://example.test", None).is_err());
}

#[tokio::test]
async fn post_uses_frozen_channel_and_nonce_and_distinguishes_ambiguous_receipts()
-> Result<(), Box<dyn std::error::Error>> {
    use std::time::Duration;
    const CONFLICTING_RESET: &str =
        "Retry-After: 2\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset-After: 10.25\r\n";
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}/api/v10", listener.local_addr()?);
    let client = DiscordClient::new("fixture", "111", "https://example.test", Some(&base))?;
    for (status, headers, body, expected) in [
        (
            "200 OK",
            "",
            Some(r#"{"id":"34567"}"#),
            PostOutcome::Delivered {
                message_id: "34567".into(),
                retry_after: None,
            },
        ),
        (
            "200 OK",
            "X-RateLimit-Remaining: 0\r\nX-RateLimit-Reset-After: 1.2501\r\n",
            Some(r#"{"id":"34568"}"#),
            PostOutcome::Delivered {
                message_id: "34568".into(),
                retry_after: Some(Duration::from_millis(1251)),
            },
        ),
        (
            "429 Too Many Requests",
            "",
            Some(r#"{"retry_after":1.5}"#),
            PostOutcome::RateLimited(Duration::from_millis(1500)),
        ),
        (
            "429 Too Many Requests",
            "Retry-After: 3\r\n",
            Some(r#"{"retry_after":0.75}"#),
            PostOutcome::RateLimited(Duration::from_secs(3)),
        ),
        (
            "429 Too Many Requests",
            "Retry-After: 99999999999\r\n",
            Some(r#"{"retry_after":0}"#),
            PostOutcome::RateLimited(Duration::from_secs(1)),
        ),
        (
            "429 Too Many Requests",
            CONFLICTING_RESET,
            Some(r#"{"retry_after":3.5}"#),
            PostOutcome::RateLimited(Duration::from_millis(10_250)),
        ),
        (
            "429 Too Many Requests",
            CONFLICTING_RESET,
            None,
            PostOutcome::RateLimited(Duration::from_millis(10_250)),
        ),
        (
            "429 Too Many Requests",
            CONFLICTING_RESET,
            Some(r#"{"retry_after":12}"#),
            PostOutcome::RateLimited(Duration::from_secs(12)),
        ),
        ("200 OK", "", Some("{}"), PostOutcome::Uncertain),
        ("200 OK", "", None, PostOutcome::Uncertain),
        ("400 Bad Request", "", Some(""), PostOutcome::InvalidPayload),
        ("502 Bad Gateway", "", Some(""), PostOutcome::Uncertain),
        ("403 Forbidden", "", Some(""), PostOutcome::Rejected),
    ] {
        // Bound accept() as well as the client if a regression prevents sending.
        let (served, outcome) = tokio::time::timeout(REQUEST_TIMEOUT, async {
            tokio::join!(
                serve_post(&listener, status, headers, body),
                client.post("222", "hello", "same")
            )
        })
        .await?;
        served?;
        assert_eq!(outcome, expected, "{status}, body: {body:?}");
    }
    Ok(())
}

async fn serve_post(
    listener: &TcpListener,
    status: &str,
    response_headers: &str,
    body: Option<&str>,
) -> Result<(), Box<dyn std::error::Error>> {
    let (mut socket, _) = listener.accept().await?;
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        headers.push(socket.read_u8().await?);
    }
    let mut lines = std::str::from_utf8(&headers)?.lines();
    assert_eq!(
        lines.next(),
        Some("POST /api/v10/channels/222/messages HTTP/1.1")
    );
    let request_length = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.eq_ignore_ascii_case("content-length"))
        .ok_or("missing content-length")?
        .1
        .trim()
        .parse()?;
    let mut bytes = vec![0; request_length];
    socket.read_exact(&mut bytes).await?;
    let value: serde_json::Value = serde_json::from_slice(&bytes)?;
    assert_eq!(
        value,
        serde_json::json!({
            "content": "hello",
            "nonce": "same",
            "enforce_nonce": true,
            "flags": 4,
            "allowed_mentions": {"parse": [], "roles": [], "users": [], "replied_user": false}
        })
    );
    // None advertises one byte but closes the connection immediately after the headers.
    let length = body.map_or(1, str::len);
    let body = body.unwrap_or_default();
    let response = format!(
        "HTTP/1.1 {status}\r\n{response_headers}Content-Length: {length}\r\nConnection: close\r\n\r\n{body}"
    );
    socket.write_all(response.as_bytes()).await?;
    Ok(())
}
