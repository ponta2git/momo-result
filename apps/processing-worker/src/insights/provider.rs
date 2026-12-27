//! Single-use, bounded Responses calls. The caller owns admission, fencing and validation.

use std::time::Duration;

use momo_analysis_core::insight::{Prepared, Request};
use reqwest::{Client, StatusCode, header};
use serde_json::{Value, json};

mod billing;
#[cfg(test)]
pub(super) mod tests;

const COUNT_TIMEOUT: Duration = Duration::from_secs(30);
const SEND_TIMEOUT: Duration = Duration::from_secs(120);
const REQUEST_BYTES: usize = 256 * 1024;
const RESPONSE_BYTES: usize = 512 * 1024;
pub(super) const TARIFF: &str = "gpt-6.2-sol-standard-2026-12-27";

pub(super) struct Provider {
    client: Client,
    authorization: header::HeaderValue,
    endpoint: String,
    ceiling: i64,
}

/// The precise request counted by the provider. Neither cloneable nor constructible by callers.
pub(super) struct Counted<'a> {
    provider: &'a Provider,
    input_tokens: u64,
    generation: Vec<u8>,
}

pub(super) struct Outcome {
    pub(super) charge: Option<i64>,
    pub(super) answer: Option<Value>,
    pub(super) code: &'static str,
}

impl Provider {
    pub(super) fn new(key: &str, tariff: &str) -> Option<Self> {
        let ceiling = billing::ceiling(tariff)?;
        if !(1..=4096).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return None;
        }
        let mut authorization = header::HeaderValue::from_str(&format!("Bearer {key}")).ok()?;
        authorization.set_sensitive(true);
        let client = Client::builder()
            .http1_only()
            .no_proxy()
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(0)
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(SEND_TIMEOUT)
            .build()
            .ok()?;
        Some(Self {
            client,
            authorization,
            endpoint: "https://api.openai.com/v1/responses".to_owned(),
            ceiling,
        })
    }

    #[cfg(test)]
    pub(super) fn for_test(address: std::net::SocketAddr) -> Option<Self> {
        if !address.ip().is_loopback() || address.port() == 0 {
            return None;
        }
        let mut provider = Self::new("fixture", TARIFF)?;
        provider.endpoint = format!("http://{address}/v1/responses");
        Some(provider)
    }

    pub(super) const fn ceiling(&self) -> i64 {
        self.ceiling
    }

    /// Check both wire formats during pricing, on the materialization thread.
    /// Dispatch reconstructs them once, immediately before the free count.
    pub(super) fn can_price(prepared: &Prepared) -> bool {
        bodies(prepared.request()).is_some()
    }

    /// This endpoint is free. Keep the attempt unsent until a fresh fence is acquired.
    pub(super) async fn count(&self, prepared: &Prepared) -> Result<Counted<'_>, &'static str> {
        self.count_request(prepared.request()).await
    }

    async fn count_request(&self, request: &Request) -> Result<Counted<'_>, &'static str> {
        let (count, generation) = bodies(request).ok_or("invalid_input")?;
        let counted = self
            .post(
                &format!("{}/input_tokens", self.endpoint),
                count,
                COUNT_TIMEOUT,
                4096,
            )
            .await
            .ok_or("count_failed")?;
        if counted.get("error").is_some_and(|value| !value.is_null())
            || counted
                .get("object")
                .is_some_and(|kind| kind != "response.input_tokens")
        {
            return Err("count_failed");
        }
        let input_tokens = counted
            .get("input_tokens")
            .and_then(Value::as_u64)
            .filter(|&n| n > 0)
            .ok_or("count_failed")?;
        if input_tokens > billing::MAX_INPUT {
            return Err("input_limit");
        }
        Ok(Counted {
            provider: self,
            input_tokens,
            generation,
        })
    }

    pub(super) async fn send(&self, counted: Counted<'_>) -> Outcome {
        if !std::ptr::eq(self, counted.provider) {
            return Outcome {
                charge: Some(0),
                answer: None,
                code: "provider_changed",
            };
        }
        let Some(response) = self
            .post(
                &self.endpoint,
                counted.generation,
                SEND_TIMEOUT,
                RESPONSE_BYTES,
            )
            .await
        else {
            return Outcome {
                charge: None,
                answer: None,
                code: "delivery_unknown",
            };
        };
        let Some(charge) = billing::charge(&response, counted.input_tokens) else {
            return Outcome {
                charge: None,
                answer: None,
                code: "usage_unknown",
            };
        };
        let (answer, code) = match answer(&response) {
            Ok(value) => (Some(value), "completed"),
            Err(code) => (None, code),
        };
        Outcome {
            charge: Some(charge),
            answer,
            code,
        }
    }

    async fn post(
        &self,
        endpoint: &str,
        body: Vec<u8>,
        timeout: Duration,
        limit: usize,
    ) -> Option<Value> {
        let mut response = self
            .client
            .post(endpoint)
            .header(header::AUTHORIZATION, self.authorization.clone())
            .header(header::CONTENT_TYPE, "application/json")
            .timeout(timeout)
            .body(body)
            .send()
            .await
            .ok()?;
        if response.status() != StatusCode::OK {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len().checked_add(chunk.len())? > limit {
                return None;
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).ok()
    }
}

fn bodies(request: &Request) -> Option<(Vec<u8>, Vec<u8>)> {
    if request.version != momo_analysis_core::insight::VERSION {
        return None;
    }
    // Serialize only the projected inputs. Neither the local binding nor citations travel.
    let mut body = json!({
        "model": billing::MODEL,
        "instructions": request.instructions,
        "input": format!("今回の資料\n{}", request.input),
        "text": {"format":{"type":"json_schema", "name":"series_review",
            "strict":true, "schema":request.schema}},
        "reasoning": {"effort":"medium"},
        "tools": [],
        "tool_choice": "none",
        "truncation": "disabled"
    });
    let count = serde_json::to_vec(&body).ok()?;
    body.as_object_mut()?.extend([
        ("service_tier".into(), json!("default")),
        ("max_output_tokens".into(), json!(billing::MAX_OUTPUT)),
        ("store".into(), json!(false)),
    ]);
    let generation = serde_json::to_vec(&body).ok()?;
    (generation.len() <= REQUEST_BYTES).then_some((count, generation))
}

fn answer(response: &Value) -> Result<Value, &'static str> {
    match response.get("status").and_then(Value::as_str) {
        Some("incomplete") => return Err("incomplete"),
        Some("completed") if response.get("error").is_none_or(Value::is_null) => {}
        _ => return Err("provider_failed"),
    }
    let output = response
        .get("output")
        .and_then(Value::as_array)
        .ok_or("invalid_output")?;
    let mut messages = output
        .iter()
        .filter(|item| item.get("type").is_none_or(|kind| kind != "reasoning"));
    let message = messages.next().ok_or("invalid_output")?;
    if messages.next().is_some()
        || message.get("type").and_then(Value::as_str) != Some("message")
        || message.get("role").and_then(Value::as_str) != Some("assistant")
        || message.get("status").and_then(Value::as_str) != Some("completed")
    {
        return Err("invalid_output");
    }
    let Some([content]) = message
        .get("content")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
    else {
        return Err("invalid_output");
    };
    match content.get("type").and_then(Value::as_str) {
        Some("refusal") => Err("refusal"),
        Some("output_text") => content
            .get("text")
            .and_then(Value::as_str)
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .filter(Value::is_object)
            .ok_or("invalid_answer"),
        _ => Err("invalid_output"),
    }
}
