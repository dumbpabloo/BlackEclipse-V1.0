//! SSRF-hardened outbound HTTP shared by provider/calendar/series fetches.
//!
//! Mirrors the relevant `safeGet` behavior from `src/lib/connectors/security.ts`:
//! HTTPS only, no embedded credentials, literal/DNS-blocked private addresses
//! rejected before connecting, redirects never followed, streamed response-size
//! cap and a strict timeout.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;

pub(crate) struct SafeResponse {
    pub(crate) status: u16,
    pub(crate) headers: HashMap<String, String>,
    pub(crate) text: String,
}

fn is_blocked_v4(v: Ipv4Addr) -> bool {
    let o = v.octets();
    v.is_loopback()
        || v.is_private()
        || v.is_link_local()
        || v.is_broadcast()
        || v.is_documentation()
        || v.is_multicast()
        || v.is_unspecified()
        || o[0] == 0
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        || o[0] >= 224
}

pub(crate) fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => is_blocked_v4(v),
        IpAddr::V6(v) => {
            let segs = v.segments();
            v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || (segs[0] & 0xfe00) == 0xfc00
                || (segs[0] & 0xffc0) == 0xfe80
                || v.to_ipv4_mapped().map(is_blocked_v4).unwrap_or(false)
        }
    }
}

async fn checked_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "Invalid URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err(format!("Blocked protocol: {}", parsed.scheme()));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials are not allowed".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Blocked URL".to_string())?
        .to_string();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = bare.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(format!("Blocked address: {bare}"));
        }
    } else {
        let lower = bare.to_lowercase();
        if lower == "localhost" || lower.ends_with(".local") || lower.ends_with(".internal") {
            return Err(format!("Blocked host: {bare}"));
        }
        let port = parsed.port_or_known_default().unwrap_or(443);
        let resolved: Vec<_> = tokio::net::lookup_host((bare, port))
            .await
            .map_err(|_| format!("DNS lookup failed for {bare}"))?
            .collect();
        if resolved.is_empty() {
            return Err(format!("DNS lookup failed for {bare}"));
        }
        if resolved.iter().any(|addr| is_blocked_ip(addr.ip())) {
            return Err(format!("Blocked address: {bare}"));
        }
    }
    Ok(parsed)
}

fn build_request(
    client: &reqwest::Client,
    parsed: reqwest::Url,
    headers: &[(&str, &str)],
) -> reqwest::RequestBuilder {
    let mut has_accept = false;
    let mut request = client.get(parsed);
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("accept") {
            has_accept = true;
        }
        request = request.header(*name, *value);
    }
    if !has_accept {
        request = request.header("accept", "application/json, text/plain;q=0.9, */*;q=0.5");
    }
    request
}

async fn finish_response(
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<SafeResponse, String> {
    let status = response.status().as_u16();
    if (300..400).contains(&status) {
        return Err(format!("Redirect not followed (HTTP {status})"));
    }
    let mut lowered = HashMap::new();
    for (name, value) in response.headers() {
        if let Ok(text) = value.to_str() {
            lowered.insert(name.as_str().to_lowercase(), text.to_string());
        }
    }
    let mut response = response;
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Request failed: {e}"))?
    {
        if buf.len() + chunk.len() > max_bytes {
            return Err("Response too large".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(SafeResponse {
        status,
        headers: lowered,
        text: String::from_utf8_lossy(&buf).into_owned(),
    })
}

fn client_with_timeout(timeout_ms: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "HTTP client unavailable".to_string())
}

pub(crate) async fn safe_get(
    url: &str,
    timeout_ms: u64,
    max_bytes: usize,
    headers: &[(&str, &str)],
) -> Result<SafeResponse, String> {
    let parsed = checked_url(url).await?;
    let client = client_with_timeout(timeout_ms)?;
    let request = build_request(&client, parsed, headers);
    let response = request
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    finish_response(response, max_bytes).await
}

pub(crate) async fn safe_post(
    url: &str,
    timeout_ms: u64,
    max_bytes: usize,
    headers: &[(&str, &str)],
    body: &str,
) -> Result<SafeResponse, String> {
    let parsed = checked_url(url).await?;
    let client = client_with_timeout(timeout_ms)?;
    let mut has_accept = false;
    let mut request = client.post(parsed);
    for (name, value) in headers {
        if name.eq_ignore_ascii_case("accept") {
            has_accept = true;
        }
        request = request.header(*name, *value);
    }
    if !has_accept {
        request = request.header("accept", "application/json, text/plain;q=0.9, */*;q=0.5");
    }
    let response = request
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    finish_response(response, max_bytes).await
}
