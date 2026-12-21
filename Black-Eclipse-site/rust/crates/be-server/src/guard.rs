//! Mutation / operator guards matching `src/lib/api-guard.ts`.
//!
//! Layered local-app protection:
//! 1. `CRON_SECRET` bearer / `x-api-key` wins for programmatic callers.
//! 2. Same-origin browser requests (normalized loopback aliases) are trusted.
//! 3. No Origin header is allowed only for local/loopback hosts.

use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde_json::{json, Value};

pub fn operator_token() -> Option<String> {
    for key in [
        "HARNESS_RUNTIME_OPERATOR_TOKEN",
        "CRON_SECRET",
        "HARNESS_AUTH_SECRET",
    ] {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() && trimmed != "change-me-to-a-random-secret" {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

fn hostname_of(host: &str) -> String {
    let raw = host.trim().to_lowercase();
    if raw.is_empty() {
        return String::new();
    }
    if let Some(rest) = raw.strip_prefix('[') {
        if let Some((name, _)) = rest.split_once(']') {
            return name.to_string();
        }
        return raw.replace(['[', ']'], "");
    }
    raw.split(':').next().unwrap_or("").to_string()
}

fn is_local_host(host: &str) -> bool {
    matches!(
        hostname_of(host).as_str(),
        "localhost" | "127.0.0.1" | "::1" | "blackeclipse"
    )
}

fn normalize_host(host: &str) -> String {
    if is_local_host(host) {
        let port = host
            .rsplit_once(':')
            .map(|(_, p)| p)
            .filter(|p| p.chars().all(|c| c.is_ascii_digit()))
            .unwrap_or("");
        return format!("loopback:{port}");
    }
    host.to_lowercase()
}

fn request_host(headers: &HeaderMap) -> String {
    let trust_proxy = matches!(
        std::env::var("BE_TRUST_PROXY")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "yes" | "on")
    );
    if trust_proxy {
        if let Some(forwarded) = header(headers, "x-forwarded-host") {
            if let Some(first) = forwarded.split(',').next() {
                let trimmed = first.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
        }
    }
    header(headers, "host").unwrap_or("").to_string()
}

fn origin_host(headers: &HeaderMap) -> Option<String> {
    let origin = header(headers, "origin")?;
    let origin = origin.trim();
    if origin.is_empty() || origin == "null" {
        return None;
    }
    let after_scheme = origin.split_once("://").map(|(_, rest)| rest).unwrap_or(origin);
    let host = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .to_string();
    if host.is_empty() {
        return None;
    }
    Some(host)
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let a = a.as_bytes();
    let b = b.as_bytes();
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// `Err` carries `(status, body)` matching `guardMutation` / `isOperatorRequest`.
pub fn mutation_allowed(headers: &HeaderMap) -> Result<(), (StatusCode, Json<Value>)> {
    let host = request_host(headers);
    let origin = origin_host(headers);

    if let Ok(secret) = std::env::var("CRON_SECRET") {
        let secret = secret.trim().to_string();
        if !secret.is_empty() && secret != "change-me-to-a-random-secret" {
            let auth = header(headers, "authorization").unwrap_or("");
            let bearer = auth.strip_prefix("Bearer ").unwrap_or("");
            let api_key = header(headers, "x-api-key").unwrap_or("");
            if constant_time_eq(bearer, &secret) || constant_time_eq(api_key, &secret) {
                return Ok(());
            }
        }
    }

    if let Some(origin) = origin {
        if normalize_host(&origin) == normalize_host(&host) {
            return Ok(());
        }
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Cross-origin requests are not allowed" })),
        ));
    }

    if is_local_host(&host) {
        return Ok(());
    }

    Err((
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": "Set CRON_SECRET and send it as 'Authorization: Bearer <secret>' for programmatic access"
        })),
    ))
}

/// Route-level operator check (`isOperatorRequest`) for sensitive routes.
pub fn require_operator(headers: &HeaderMap) -> Result<(), (StatusCode, Json<Value>)> {
    mutation_allowed(headers).map_err(|(status, _)| {
        (
            status,
            Json(json!({ "error": "operator authorization required" })),
        )
    })
}
