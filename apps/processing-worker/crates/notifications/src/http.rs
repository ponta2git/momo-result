//! Send one part. The caller owns the durable retry decision, including ambiguous delivery.
use std::time::Duration;

use reqwest::{StatusCode, header};
use serde::Deserialize;

use super::{DiscordClient, config::valid_snowflake};

/// Outcome of one Discord Create Message request.
#[derive(Debug, Eq, PartialEq)]
pub enum PostOutcome {
    Delivered(String),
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
    let header_delay = response
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|h| h.to_str().ok())
        .and_then(|v| v.parse::<f64>().ok())
        .and_then(delay);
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
                    PostOutcome::RateLimited(header_delay.unwrap_or(Duration::from_secs(1)))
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
            .unwrap_or(Duration::from_secs(1));
        return PostOutcome::RateLimited(wait);
    }
    match serde_json::from_slice::<Message>(&bytes) {
        Ok(msg) if valid_snowflake(&msg.id) => PostOutcome::Delivered(msg.id),
        _ => PostOutcome::Uncertain,
    }
}

fn delay(seconds: f64) -> Option<Duration> {
    Duration::try_from_secs_f64(seconds).ok()
}
