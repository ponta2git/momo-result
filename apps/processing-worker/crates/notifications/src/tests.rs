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
    assert!(
        sink.reserve(MAXIMUM_WIRE_BYTES).is_ok(),
        "failed preparation must release its bytes"
    );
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
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let base = format!("http://{}/api/v10", listener.local_addr()?);
    let client = DiscordClient::new("fixture", "111", "https://example.test", Some(&base))?;
    let server = async {
        for (status, response_headers, body) in [
            ("200 OK", "", r#"{"id":"34567"}"#),
            (
                "200 OK",
                "X-RateLimit-Remaining: 0\r\nX-RateLimit-Reset-After: 1.2501\r\n",
                r#"{"id":"34568"}"#,
            ),
            ("429 Too Many Requests", "", r#"{"retry_after":1.5}"#),
            (
                "429 Too Many Requests",
                "Retry-After: 3\r\n",
                r#"{"retry_after":0.75}"#,
            ),
            (
                "429 Too Many Requests",
                "Retry-After: 99999999999\r\n",
                r#"{"retry_after":0}"#,
            ),
            ("200 OK", "", "{}"),
            ("502 Bad Gateway", "", ""),
            ("403 Forbidden", "", ""),
        ] {
            let (mut socket, _) = listener.accept().await?;
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                headers.push(socket.read_u8().await?);
            }
            let request = std::str::from_utf8(&headers)?;
            assert!(request.starts_with("POST /api/v10/channels/222/messages HTTP/1.1"));
            let length = request
                .lines()
                .find_map(|l| {
                    l.split_once(':')
                        .filter(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                })
                .ok_or("content-length")?
                .1
                .trim()
                .parse()?;
            let mut bytes = vec![0; length];
            socket.read_exact(&mut bytes).await?;
            let value: serde_json::Value = serde_json::from_slice(&bytes)?;
            assert_eq!(
                value,
                serde_json::json!({"content":"hello","nonce":"same","enforce_nonce":true,"flags":4,"allowed_mentions":{"parse":[],"roles":[],"users":[],"replied_user":false}})
            );
            socket.write_all(format!("HTTP/1.1 {status}\r\n{response_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await?;
        }
        Ok::<(), Box<dyn std::error::Error>>(())
    };
    let posts = async {
        for expected in [
            PostOutcome::Delivered {
                message_id: "34567".into(),
                retry_after: None,
            },
            PostOutcome::Delivered {
                message_id: "34568".into(),
                retry_after: Some(Duration::from_millis(1251)),
            },
            PostOutcome::RateLimited(Duration::from_millis(1500)),
            PostOutcome::RateLimited(Duration::from_secs(3)),
            PostOutcome::RateLimited(Duration::from_secs(1)),
            PostOutcome::Uncertain,
            PostOutcome::Uncertain,
            PostOutcome::Rejected,
        ] {
            assert_eq!(client.post("222", "hello", "same").await, expected);
        }
    };
    let (requests, ()) = tokio::join!(server, posts);
    requests
}
