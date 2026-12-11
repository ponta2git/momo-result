//! Send one part. The caller owns the durable retry decision, including ambiguous delivery.
use std::{
    str::FromStr,
    time::{Duration, SystemTime},
};

use reqwest::{StatusCode, header};
use serde::Deserialize;
use time::{OffsetDateTime, format_description::well_known::Rfc2822};

use super::{DiscordClient, config::valid_snowflake};

/// Outcome of one Discord Create Message request.
#[derive(Debug, Eq, PartialEq)]
pub enum PostOutcome {
    Delivered {
        message_id: String,
        /// The exhausted Discord bucket's reset time, measured from receipt of this response.
        retry_after: Option<Duration>,
    },
    RateLimited(Duration),
    Unavailable,
    Uncertain,
    Rejected,
    InvalidPayload,
}

#[derive(Deserialize)]
struct Message {
    id: String,
}
#[derive(Deserialize)]
struct RateLimit {
    retry_after: f64,
}

pub(super) async fn post(
    discord: &DiscordClient,
    channel: &str,
    content: &str,
    nonce: &str,
) -> PostOutcome {
    if !valid_snowflake(channel) {
        return PostOutcome::Rejected;
    }
    let mut url = discord.api.clone();
    let Ok(mut path) = url.path_segments_mut() else {
        return PostOutcome::Rejected;
    };
    path.extend(["channels", channel, "messages"]);
    drop(path);
    let body = serde_json::json!({
        "content":content, "nonce":nonce, "enforce_nonce":true, "flags":4,
        "allowed_mentions":{"parse":[],"users":[],"roles":[],"replied_user":false}
    });
    let response = discord
        .client
        .post(url)
        .header(header::AUTHORIZATION, discord.authorization.clone())
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.to_string())
        .send()
        .await;
    let mut response = match response {
        Ok(response) => response,
        Err(error) if error.is_connect() => return PostOutcome::Unavailable,
        Err(_) => return PostOutcome::Uncertain,
    };
    let status = response.status();
    if !status.is_success() && status != StatusCode::TOO_MANY_REQUESTS {
        return match status {
            StatusCode::BAD_REQUEST => PostOutcome::InvalidPayload,
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                PostOutcome::Rejected
            }
            _ => PostOutcome::Uncertain,
        };
    }
    let header_delay = parse_header(response.headers(), "retry-after").and_then(delay);
    let bucket_delay = exhausted_bucket(response.headers(), header_delay);
    // The success message echoes content and metadata. Read only a bounded response and never log it.
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if chunk.len() <= (64 * 1024_usize).saturating_sub(bytes.len()) => {
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Ok(Some(_)) | Err(_) => {
                return if status == StatusCode::TOO_MANY_REQUESTS {
                    PostOutcome::RateLimited(
                        header_delay
                            .or(bucket_delay)
                            .unwrap_or(Duration::from_secs(1)),
                    )
                } else {
                    PostOutcome::Uncertain
                };
            }
        }
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        let wait = serde_json::from_slice::<RateLimit>(&bytes)
            .ok()
            .and_then(|v| delay(v.retry_after))
            .max(header_delay)
            .or(bucket_delay)
            .unwrap_or(Duration::from_secs(1));
        return PostOutcome::RateLimited(wait);
    }
    match serde_json::from_slice::<Message>(&bytes) {
        Ok(msg) if valid_snowflake(&msg.id) => PostOutcome::Delivered {
            message_id: msg.id,
            retry_after: bucket_delay,
        },
        _ => PostOutcome::Uncertain,
    }
}

fn parse_header<T: FromStr>(headers: &header::HeaderMap, name: &str) -> Option<T> {
    headers.get(name)?.to_str().ok()?.trim().parse().ok()
}

fn exhausted_bucket(
    headers: &header::HeaderMap,
    retry_after: Option<Duration>,
) -> Option<Duration> {
    if parse_header::<u64>(headers, "x-ratelimit-remaining") != Some(0) {
        return None;
    }
    parse_header(headers, "x-ratelimit-reset-after")
        .and_then(delay)
        .or_else(|| {
            let epoch =
                Duration::try_from_secs_f64(parse_header(headers, "x-ratelimit-reset")?).ok()?;
            // A server Date avoids client clock skew when only the absolute reset was supplied.
            let now = headers
                .get(header::DATE)
                .and_then(|h| h.to_str().ok())
                .and_then(|s| OffsetDateTime::parse(s, &Rfc2822).ok())
                .and_then(|t| u64::try_from(t.unix_timestamp()).ok())
                .map(Duration::from_secs)
                .or_else(|| {
                    SystemTime::now()
                        .duration_since(SystemTime::UNIX_EPOCH)
                        .ok()
                })?;
            bounded_wait(epoch.checked_sub(now)?)
        })
        .max(retry_after)
}

fn delay(seconds: f64) -> Option<Duration> {
    bounded_wait(Duration::try_from_secs_f64(seconds).ok()?)
}

fn bounded_wait(wait: Duration) -> Option<Duration> {
    // The former delivery scheduler could arm one timer for at most i32::MAX milliseconds.
    // Treat larger external hints as unusable, so a malformed response cannot disable delivery.
    const MAX_WAIT: Duration = Duration::from_millis(2_147_483_647);
    if wait.is_zero() || wait > MAX_WAIT {
        return None;
    }
    // The durable next-at time has millisecond precision. Never round a genuine wait down.
    let millis = u64::try_from(wait.as_nanos().div_ceil(1_000_000)).ok()?;
    Some(Duration::from_millis(millis))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_exhausted_bucket_advertises_a_wait() {
        let mut headers = header::HeaderMap::new();
        headers.insert(
            "x-ratelimit-reset",
            header::HeaderValue::from_static("15.55"),
        );
        headers.insert(
            header::DATE,
            header::HeaderValue::from_static("Thu, 01 Jan 1970 00:00:10 GMT"),
        );
        assert_eq!(exhausted_bucket(&headers, None), None);
        headers.insert(
            "x-ratelimit-remaining",
            header::HeaderValue::from_static("1"),
        );
        assert_eq!(exhausted_bucket(&headers, None), None);
        headers.insert(
            "x-ratelimit-remaining",
            header::HeaderValue::from_static("0"),
        );
        assert_eq!(
            exhausted_bucket(&headers, None),
            Some(Duration::from_millis(5550))
        );
        headers.insert(
            "x-ratelimit-reset-after",
            header::HeaderValue::from_static("0.125"),
        );
        assert_eq!(
            exhausted_bucket(&headers, None),
            Some(Duration::from_millis(125))
        );
        assert_eq!(
            exhausted_bucket(&headers, Some(Duration::from_secs(2))),
            Some(Duration::from_secs(2))
        );
    }

    #[test]
    fn malformed_waits_cannot_disable_delivery_and_valid_long_waits_are_preserved() {
        for seconds in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::MAX, 1.0e12] {
            assert_eq!(delay(seconds), None);
        }
        assert_eq!(delay(86_400.25), Some(Duration::from_millis(86_400_250)));
        assert_eq!(delay(0.0001), Some(Duration::from_millis(1)));
    }
}
