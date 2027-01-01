//! Sol Standard, short text context only. All rates are tenths of a microdollar per token.
//! <https://developers.openai.com/api/docs/models/gpt-6.2-sol>
//! <https://developers.openai.com/api/docs/guides/prompt-caching>

use serde::Deserialize;
use serde_json::Value;

pub(super) const MODEL: &str = "gpt-6.2-sol";
pub(super) const MAX_INPUT: u64 = 12_000;
pub(super) const MAX_OUTPUT: u64 = 8_000;
const INPUT: u64 = 20;
const CACHE_READ: u64 = 1;
const WRITE_30M: u64 = 25;
const WRITE_12H: u64 = 50;
const OUTPUT: u64 = 100;

pub(super) fn ceiling(tariff: &str) -> Option<i64> {
    if tariff != super::TARIFF {
        return None;
    }
    // Reserve every input at the most expensive write rate, rounding once per request.
    i64::try_from((MAX_INPUT * WRITE_12H + MAX_OUTPUT * OUTPUT).div_ceil(10)).ok()
}

#[derive(Deserialize)]
struct Usage {
    input_tokens: u64,
    output_tokens: u64,
    total_tokens: u64,
    input_tokens_details: Inputs,
    output_tokens_details: Option<Outputs>,
}

// Older replies may omit the breakdown. Reasoning is part of the output total.
#[derive(Deserialize)]
struct Outputs {
    reasoning_tokens: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inputs {
    cached_tokens: u64,
    cache_write_tokens: u64,
    cache_write_tokens_details: Option<Writes>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Writes {
    ttl_30m_tokens: u64,
    ttl_12h_tokens: u64,
}

pub(super) fn charge(response: &Value, counted: u64) -> Option<i64> {
    if response.get("model")? != MODEL
        || !matches!(
            response.get("service_tier")?.as_str(),
            Some("default" | "standard")
        )
        || response
            .get("tool_usage")
            .is_some_and(|tools| !no_tools(tools))
    {
        return None;
    }
    let usage = Usage::deserialize(response.get("usage")?).ok()?;
    if usage.input_tokens != counted
        || !(1..=MAX_INPUT).contains(&usage.input_tokens)
        || usage.output_tokens > MAX_OUTPUT
        || usage
            .output_tokens_details
            .and_then(|details| details.reasoning_tokens)
            .is_some_and(|count| count > usage.output_tokens)
        || usage.total_tokens != usage.input_tokens + usage.output_tokens
    {
        return None;
    }
    let details = usage.input_tokens_details;
    let uncached = usage
        .input_tokens
        .checked_sub(details.cached_tokens)?
        .checked_sub(details.cache_write_tokens)?;
    let writes = details.cache_write_tokens_details.unwrap_or_default();
    if writes.ttl_30m_tokens.checked_add(writes.ttl_12h_tokens)? != details.cache_write_tokens {
        return None;
    }
    // Cache reads and writes are disjoint, and reasoning is included in output_tokens.
    // The validated totals above bound every product.
    let tenths = uncached * INPUT
        + details.cached_tokens * CACHE_READ
        + writes.ttl_30m_tokens * WRITE_30M
        + writes.ttl_12h_tokens * WRITE_12H
        + usage.output_tokens * OUTPUT;
    i64::try_from(tenths.div_ceil(10)).ok()
}

fn no_tools(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Number(number) => number.as_u64() == Some(0),
        Value::Object(fields) => fields.values().all(no_tools),
        Value::Array(_) | Value::Bool(_) | Value::String(_) => false,
    }
}
