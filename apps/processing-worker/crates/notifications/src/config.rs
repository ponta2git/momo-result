use std::{fmt, time::Duration};

use reqwest::{Client, header::HeaderValue};
use thiserror::Error;
use url::{Host, Url};

pub(super) const MAXIMUM_PENDING: usize = 16;
pub(super) const MAXIMUM_ANALYSIS_JSONB_BYTES: usize = 256 * 1024;
pub(super) const MAXIMUM_OCR_JSONB_BYTES: usize = 16 * 1024;
pub(super) const MAXIMUM_BYTES: usize = MAXIMUM_PENDING * MAXIMUM_ANALYSIS_JSONB_BYTES;
pub(super) const MAXIMUM_WIRE_BYTES: usize = 512 * 1024;
/// Maximum HTTP duration of a single Discord post, excluding its database acknowledgement.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// The Discord client and the defaults used when a notification is planned for the first time.
pub struct DiscordClient {
    pub(super) client: Client,
    pub(super) api: Url,
    pub(super) authorization: HeaderValue,
    channel_id: String,
    web_origin: String,
}

impl fmt::Debug for DiscordClient {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("DiscordClient([REDACTED])")
    }
}

impl DiscordClient {
    /// Build the bot transport. An isolated test may supply a local recorder in place of Discord.
    ///
    /// # Errors
    /// Rejects invalid origins, channel ids and credentials without including their values.
    pub fn new(
        token: &str,
        channel_id: &str,
        web_origin: &str,
        local_recorder: Option<&str>,
    ) -> Result<Self, NotificationConfigError> {
        if !valid_snowflake(channel_id)
            || !(1..=4096).contains(&token.len())
            || !token.bytes().all(|b| b.is_ascii_graphic())
        {
            return Err(NotificationConfigError);
        }
        let web = crate::render::application_origin(web_origin)
            .map_err(|_error| NotificationConfigError)?;
        let api = Url::parse(local_recorder.unwrap_or("https://discord.com/api/v10"))
            .map_err(|_error| NotificationConfigError)?;
        if local_recorder.is_some()
            && !(api.scheme() == "http"
                && plain_origin(&api)
                && (loopback(&api) || api.host_str() == Some("host.docker.internal"))
                && api.path() == "/api/v10"
                && api.port().is_some())
        {
            return Err(NotificationConfigError);
        }
        let mut authorization = HeaderValue::from_str(&format!("Bot {token}"))
            .map_err(|_error| NotificationConfigError)?;
        authorization.set_sensitive(true);
        Ok(Self {
            client: client()?,
            api,
            authorization,
            channel_id: channel_id.to_owned(),
            web_origin: web.origin().ascii_serialization(),
        })
    }

    /// Post one planned part to its frozen channel using the same nonce on a retry.
    pub async fn post(&self, channel: &str, content: &str, nonce: &str) -> crate::PostOutcome {
        super::http::post(self, channel, content, nonce).await
    }

    /// Default target for a new delivery plan.
    #[must_use]
    pub fn channel_id(&self) -> &str {
        &self.channel_id
    }

    /// Origin for links in a new delivery plan.
    #[must_use]
    pub fn web_origin(&self) -> &str {
        &self.web_origin
    }
}

fn plain_origin(url: &Url) -> bool {
    url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// Whether a stored channel or message ID is a canonical Discord snowflake.
#[must_use]
pub fn valid_snowflake(s: &str) -> bool {
    !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit()) && s.parse::<u64>().is_ok()
}

pub(super) fn client() -> Result<Client, NotificationConfigError> {
    Client::builder()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .http1_only()
        .user_agent(concat!(
            "DiscordBot (https://github.com/ponta2git/momo-result, ",
            env!("CARGO_PKG_VERSION"),
            ")"
        ))
        .pool_max_idle_per_host(2)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_error| NotificationConfigError)
}

/// Invalid transport configuration with a safe diagnostic.
#[derive(Debug, Error)]
#[error("result notification transport configuration is invalid")]
pub struct NotificationConfigError;

#[cfg(test)]
#[cfg(target_os = "linux")]
mod tests;
