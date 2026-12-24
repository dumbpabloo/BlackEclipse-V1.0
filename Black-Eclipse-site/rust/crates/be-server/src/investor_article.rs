//! Native `GET /api/investor-eye/article` — recover a real headline/description
//! for an event from its linked source article's Open Graph/Twitter/HTML meta,
//! cached permanently per URL in bucketed `SystemConfig` JSON.
//!
//! Mirrors `src/lib/investor-eye/article-meta.ts` + `article-meta-fetch.ts` and
//! the former Next route. Honest by construction: paywalls, blocks, non-HTML
//! responses and unusable titles yield `available:false`; nothing is invented.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::guard;
use crate::investor_events::row_to_event;

const CACHE_KEY: &str = "investor-eye:article-meta";
const MAX_CACHE_ENTRIES: usize = 800;
const BUCKETS: u32 = 8;
const MAX_HTML_BYTES: usize = 512 * 1024;
const FETCH_TIMEOUT_SECS: u64 = 7;
const MAX_ATTEMPTS_PER_EVENT: usize = 3;
const RATE_LIMIT: usize = 60;
const RATE_WINDOW_MS: u128 = 60_000;

#[derive(Clone)]
struct ArticleState {
    db: JddsDb,
}

pub fn build_investor_article_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/article", get(get_article))
        .with_state(ArticleState { db })
}

fn rate_buckets() -> &'static Mutex<HashMap<String, Vec<Instant>>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, Vec<Instant>>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn client_key(headers: &HeaderMap) -> String {
    let forwarded = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(ip) = forwarded {
        return ip.to_string();
    }
    if let Some(ip) = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ip.to_string();
    }
    if let Some(tab) = headers
        .get("x-be-client")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| {
            (8..=64).contains(&s.len())
                && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
    {
        let host = headers
            .get("host")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("unknown");
        return format!("{host}:{tab}");
    }
    headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown")
        .to_string()
}

fn check_rate(key: &str) -> Result<(), u64> {
    let now = Instant::now();
    let mut map = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entries = map.entry(key.to_string()).or_default();
    entries.retain(|t| now.duration_since(*t).as_millis() < RATE_WINDOW_MS);
    if entries.len() >= RATE_LIMIT {
        let oldest = entries.first().copied().unwrap_or(now);
        let elapsed = now.duration_since(oldest).as_millis() as u64;
        let retry = ((RATE_WINDOW_MS as u64).saturating_sub(elapsed) + 999) / 1000;
        return Err(retry.max(1));
    }
    entries.push(now);
    Ok(())
}

/* ------------------------------------------------------------- HTML meta */

fn named_entity(name: &str) -> Option<&'static str> {
    Some(match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => " ",
        "mdash" => "—",
        "ndash" => "–",
        "hellip" => "…",
        "rsquo" => "’",
        "lsquo" => "‘",
        "rdquo" => "”",
        "ldquo" => "“",
        "middot" => "·",
        "bull" => "•",
        "deg" => "°",
        "eacute" => "é",
        "egrave" => "è",
        "agrave" => "à",
        "ccedil" => "ç",
        "uuml" => "ü",
        "ouml" => "ö",
        "auml" => "ä",
        "ntilde" => "ñ",
        "pound" => "£",
        "euro" => "€",
        "yen" => "¥",
        _ => return None,
    })
}

pub(crate) fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 1..];
        let Some(end) = after.find(';') else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..end];
        let decoded: Option<String> = if let Some(hex) = entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32).map(|c| c.to_string())
        } else if let Some(dec) = entity.strip_prefix('#') {
            dec.parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string())
        } else {
            named_entity(&entity.to_ascii_lowercase()).map(str::to_string)
        };
        match decoded {
            Some(text) => out.push_str(&text),
            None => {
                out.push('&');
                out.push_str(entity);
                out.push(';');
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' && in_tag {
            in_tag = false;
        } else if !in_tag {
            out.push(ch);
        }
    }
    out
}

fn clean(input: Option<&str>) -> Option<String> {
    let raw = input?;
    if raw.is_empty() {
        return None;
    }
    let decoded = decode_entities(raw);
    let stripped = strip_tags(&decoded);
    let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        None
    } else {
        Some(collapsed)
    }
}

fn find_attr(tag: &str, attr: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut search_from = 0usize;
    while let Some(pos) = lower[search_from..].find(attr) {
        let start = search_from + pos;
        let after = start + attr.len();
        // Attribute boundary: must be preceded by whitespace and followed by '='.
        let preceded_ok = start == 0
            || tag[..start]
                .chars()
                .last()
                .map(|c| c.is_whitespace())
                .unwrap_or(false);
        let rest = &tag[after..];
        let rest_trim = rest.trim_start();
        if preceded_ok && rest_trim.starts_with('=') {
            let after_eq = rest_trim[1..].trim_start();
            let mut chars = after_eq.chars();
            let quote = chars.next()?;
            if quote == '"' || quote == '\'' {
                let body = &after_eq[1..];
                if let Some(end) = body.find(quote) {
                    return Some(body[..end].to_string());
                }
            } else {
                // Unquoted attribute value ends at whitespace or '>'.
                let end = after_eq
                    .find(|c: char| c.is_whitespace() || c == '>')
                    .unwrap_or(after_eq.len());
                return Some(after_eq[..end].to_string());
            }
        }
        search_from = after;
    }
    None
}

fn meta_content(html: &str, key: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0usize;
    while let Some(pos) = lower[from..].find("<meta") {
        let start = from + pos;
        let Some(rel_end) = html[start..].find('>') else {
            break;
        };
        let tag = &html[start..=start + rel_end];
        let property = find_attr(tag, "property");
        let name = find_attr(tag, "name");
        let matches_key = property
            .as_deref()
            .map(|v| v.eq_ignore_ascii_case(key))
            .unwrap_or(false)
            || name
                .as_deref()
                .map(|v| v.eq_ignore_ascii_case(key))
                .unwrap_or(false);
        if matches_key {
            if let Some(content) = find_attr(tag, "content") {
                if let Some(value) = clean(Some(&content)) {
                    return Some(value);
                }
            }
        }
        from = start + rel_end + 1;
    }
    None
}

fn tag_inner(html: &str, open: &str, close: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find(open)?;
    let after_open = start + open.len();
    let gt = lower[after_open..].find('>')? + after_open;
    let content_start = gt + 1;
    let end = lower[content_start..].find(close)? + content_start;
    clean(Some(&html[content_start..end]))
}

fn safe_slice(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub(crate) fn extract_article_meta(html: &str) -> Option<Value> {
    if html.is_empty() {
        return None;
    }
    let lower_head = html.to_ascii_lowercase();
    let head = match lower_head.find("</head>") {
        Some(pos) if pos > 0 => &html[..pos],
        _ => safe_slice(html, 20000),
    };
    let og_title = meta_content(head, "og:title");
    let tw_title = meta_content(head, "twitter:title");
    let doc_title = tag_inner(html, "<title", "</title>");
    let h1 = tag_inner(html, "<h1", "</h1>");
    let (title, title_source) = if let Some(v) = og_title {
        (v, "og:title")
    } else if let Some(v) = tw_title {
        (v, "twitter:title")
    } else if let Some(v) = doc_title {
        (v, "<title>")
    } else if let Some(v) = h1 {
        (v, "<h1>")
    } else {
        return None;
    };
    let description = meta_content(head, "og:description")
        .or_else(|| meta_content(head, "twitter:description"))
        .or_else(|| meta_content(head, "description"));
    let site_name = meta_content(head, "og:site_name");
    let mut map = Map::new();
    map.insert("title".into(), json!(title));
    if let Some(desc) = description {
        map.insert("description".into(), json!(desc));
    }
    map.insert("titleSource".into(), json!(title_source));
    if let Some(site) = site_name {
        map.insert("siteName".into(), json!(site));
    }
    Some(Value::Object(map))
}

fn is_uninformative_title(title: &str, site_name: Option<&str>) -> bool {
    let t = title.trim().to_lowercase();
    if t.chars().count() < 12 {
        return true;
    }
    const NOISE: &[&str] = &[
        "access denied",
        "just a moment",
        "attention required",
        "are you a robot",
        "enable javascript",
        "verify you are human",
        "403 forbidden",
        "404 not found",
        "page not found",
        "subscribe to continue",
        "sign in",
        "log in",
        "cookie",
        "privacy policy",
        "terms of service",
        "content unavailable",
    ];
    if NOISE.iter().any(|n| t.contains(n)) {
        return true;
    }
    if let Some(site) = site_name {
        if t == site.trim().to_lowercase() {
            return true;
        }
    }
    false
}

fn strip_site_suffix(title: &str, site_name: Option<&str>) -> String {
    let trimmed = title.trim();
    let Some(site) = site_name.map(str::trim).filter(|s| !s.is_empty()) else {
        return trimmed.to_string();
    };
    let lower = trimmed.to_lowercase();
    let site_lower = site.to_lowercase();
    if !lower.ends_with(&site_lower) {
        return trimmed.to_string();
    }
    let prefix_len = lower.len() - site_lower.len();
    let mut out = trimmed[..prefix_len].trim_end();
    if let Some(ch) = out.chars().last() {
        if matches!(ch, '-' | '|' | '–' | '—') {
            out = out[..out.len() - ch.len_utf8()].trim_end();
        }
    }
    if out.chars().count() >= 8 {
        out.to_string()
    } else {
        trimmed.to_string()
    }
}

fn article_key(raw: &str) -> Option<String> {
    let url = reqwest::Url::parse(raw.trim()).ok()?;
    let host_raw = url.host_str()?.to_lowercase();
    let host = host_raw.strip_prefix("www.").unwrap_or(&host_raw).to_string();
    let host = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host,
    };
    let path = url.path().trim_end_matches('/').to_lowercase();
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some(format!("{host}{path}"))
}

fn url_is_safe(url: &reqwest::Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_matches(|c| c == '[' || c == ']').to_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "::1"
        || host.starts_with("fe80:")
        || host.starts_with("fc")
        || host.starts_with("fd")
    {
        return false;
    }
    let is_ipv4 = host.split('.').count() == 4 && host.split('.').all(|p| p.parse::<u8>().is_ok());
    if is_ipv4 {
        if host.starts_with("127.")
            || host.starts_with("0.")
            || host.starts_with("10.")
            || host.starts_with("169.254.")
            || host.starts_with("192.168.")
        {
            return false;
        }
        if let Some(second) = host.split('.').nth(1).and_then(|p| p.parse::<u8>().ok()) {
            if host.starts_with("172.") && (16..=31).contains(&second) {
                return false;
            }
        }
    }
    true
}

fn now_iso() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    format!(
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

/// Fetch and extract metadata for one article URL; `None` for anything unusable.
async fn fetch_article_meta(raw_url: &str) -> Option<Value> {
    let url = reqwest::Url::parse(raw_url.trim()).ok()?;
    if !url_is_safe(&url) {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
        .build()
        .ok()?;
    let resp = client
        .get(url)
        .header(
            "user-agent",
            "Mozilla/5.0 (compatible; BlackEclipse/1.0; +https://github.com/)",
        )
        .header("accept", "text/html,application/xhtml+xml")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    if let Some(ct) = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
    {
        let ct = ct.to_lowercase();
        if !ct.contains("html") && !ct.contains("xml") {
            return None;
        }
    }
    let mut bytes: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else { return None };
        let room = MAX_HTML_BYTES.saturating_sub(bytes.len());
        if chunk.len() > room {
            bytes.extend_from_slice(&chunk[..room]);
            break;
        }
        bytes.extend_from_slice(&chunk);
    }
    let html = String::from_utf8_lossy(&bytes);
    let mut meta = extract_article_meta(&html)?;
    let title = meta.get("title").and_then(Value::as_str)?.to_string();
    let site_name = meta
        .get("siteName")
        .and_then(Value::as_str)
        .map(str::to_string);
    if is_uninformative_title(&title, site_name.as_deref()) {
        return None;
    }
    let cleaned = strip_site_suffix(&title, site_name.as_deref());
    if let Some(obj) = meta.as_object_mut() {
        obj.insert("title".into(), json!(cleaned));
    }
    Some(meta)
}

/* ------------------------------------------------------------ config cache */

fn bucket_of(key: &str) -> u32 {
    let mut hash: u32 = 0;
    for unit in key.encode_utf16() {
        hash = hash.wrapping_mul(31).wrapping_add(unit as u32);
    }
    hash % BUCKETS
}

async fn read_config_json(db: &JddsDb, key: &str) -> Value {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1")
        .bind(key)
        .fetch_optional(db.pool())
        .await
        .ok()
        .flatten();
    let Some(row) = row else {
        return json!({});
    };
    let raw: String = row.get("value");
    serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| json!({}))
}

async fn write_config_json(db: &JddsDb, key: &str, value: &Value) {
    let text = value.to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(text)
    .execute(db.pool())
    .await;
}

async fn read_cache(db: &JddsDb, key: &str) -> Option<Value> {
    let bucket_key = format!("{CACHE_KEY}:{}", bucket_of(key));
    let part = read_config_json(db, &bucket_key).await;
    part.get(key).cloned()
}

async fn save_cache(db: &JddsDb, entries: &[(String, Value)]) {
    if entries.is_empty() {
        return;
    }
    let mut by_bucket: HashMap<u32, Vec<(String, Value)>> = HashMap::new();
    for (key, entry) in entries {
        by_bucket
            .entry(bucket_of(key))
            .or_default()
            .push((key.clone(), entry.clone()));
    }
    for (bucket, new_entries) in by_bucket {
        let bucket_key = format!("{CACHE_KEY}:{bucket}");
        let existing = read_config_json(db, &bucket_key).await;
        let mut merged: Map<String, Value> = existing.as_object().cloned().unwrap_or_default();
        for (key, entry) in new_entries {
            merged.insert(key, entry);
        }
        if merged.len() > MAX_CACHE_ENTRIES {
            let mut items: Vec<(String, Value)> = merged.into_iter().collect();
            items.sort_by(|a, b| {
                let ta = a.1.get("at").and_then(Value::as_str).unwrap_or("");
                let tb = b.1.get("at").and_then(Value::as_str).unwrap_or("");
                tb.cmp(ta)
            });
            items.truncate(MAX_CACHE_ENTRIES);
            merged = items.into_iter().collect();
        }
        write_config_json(db, &bucket_key, &Value::Object(merged)).await;
    }
}

async fn get_article(
    State(state): State<ArticleState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry_after) = check_rate(&client_key(&headers)) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(axum::http::header::RETRY_AFTER, retry_after.to_string())],
            Json(json!({"error": "Too many requests - slow down"})),
        )
            .into_response();
    }
    let Some(id) = params.get("id").map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "note": "id is required"})),
        )
            .into_response();
    };

    let row = match sqlx::query("SELECT * FROM GeopoliticalEvent WHERE id = ?1 OR dedupKey = ?1 LIMIT 1")
        .bind(id)
        .fetch_optional(state.db.pool())
        .await
    {
        Ok(row) => row,
        Err(_) => return Json(json!({"available": false, "note": "Could not read the article."})).into_response(),
    };
    let Some(row) = row else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"available": false, "note": "Event not found."})),
        )
            .into_response();
    };
    let event = row_to_event(&row);
    if let Some(headline) = event
        .get("headline")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return Json(json!({
            "available": true,
            "cached": true,
            "source": "event",
            "headline": headline,
            "description": event.get("description").cloned().unwrap_or(Value::Null),
        }))
        .into_response();
    }

    let urls: Vec<String> = event
        .get("sources")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.get("url").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let attempted = urls.len().min(MAX_ATTEMPTS_PER_EVENT);

    let mut seen = HashSet::new();
    let mut candidates: Vec<(String, String)> = Vec::new();
    for url in &urls {
        let Some(key) = article_key(url) else { continue };
        if !seen.insert(key.clone()) {
            continue;
        }
        candidates.push((url.clone(), key));
    }
    candidates.truncate(MAX_ATTEMPTS_PER_EVENT);
    if candidates.is_empty() {
        return Json(json!({
            "available": false,
            "cached": false,
            "note": "This event carries no source URL to read.",
            "attempted": attempted,
        }))
        .into_response();
    }

    for (_, key) in &candidates {
        if let Some(hit) = read_cache(&state.db, key).await {
            let meta = hit.get("meta").filter(|m| m.is_object());
            if let Some(meta) = meta {
                return Json(json!({
                    "available": true,
                    "cached": true,
                    "source": "article",
                    "headline": meta.get("title").cloned().unwrap_or(Value::Null),
                    "description": meta.get("description").cloned().unwrap_or(Value::Null),
                    "titleSource": meta.get("titleSource").cloned().unwrap_or(Value::Null),
                    "siteName": meta.get("siteName").cloned().unwrap_or(Value::Null),
                    "url": hit.get("fetchedUrl").cloned().unwrap_or(Value::Null),
                }))
                .into_response();
            }
            return Json(json!({
                "available": false,
                "cached": true,
                "note": "The linked article did not expose a headline (paywall, block or non-HTML page).",
                "attempted": attempted,
            }))
            .into_response();
        }
    }

    let mut fresh: Vec<(String, Value)> = Vec::new();
    for (url, key) in &candidates {
        let meta = fetch_article_meta(url).await;
        let entry = json!({
            "meta": meta.clone().unwrap_or(Value::Null),
            "at": now_iso(),
            "fetchedUrl": url,
        });
        fresh.push((key.clone(), entry));
        if let Some(meta) = meta {
            save_cache(&state.db, &fresh).await;
            return Json(json!({
                "available": true,
                "cached": false,
                "source": "article",
                "headline": meta.get("title").cloned().unwrap_or(Value::Null),
                "description": meta.get("description").cloned().unwrap_or(Value::Null),
                "titleSource": meta.get("titleSource").cloned().unwrap_or(Value::Null),
                "siteName": meta.get("siteName").cloned().unwrap_or(Value::Null),
                "url": url,
            }))
            .into_response();
        }
    }
    save_cache(&state.db, &fresh).await;
    Json(json!({
        "available": false,
        "cached": false,
        "note": "The linked article did not expose a headline (paywall, block or non-HTML page).",
        "attempted": attempted,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn extracts_og_meta_and_prefers_og_over_title() {
        let html = r#"<html><head>
            <title>Fallback Title Here - Example</title>
            <meta property="og:title" content="Oil spikes after tanker attack &amp; talks stall">
            <meta property="og:description" content="Details   here">
            <meta property="og:site_name" content="Example News">
        </head><body><h1>Something</h1></body></html>"#;
        let meta = extract_article_meta(html).unwrap();
        assert_eq!(meta["title"], "Oil spikes after tanker attack & talks stall");
        assert_eq!(meta["titleSource"], "og:title");
        assert_eq!(meta["description"], "Details here");
        assert_eq!(meta["siteName"], "Example News");
        assert!(!is_uninformative_title("Oil spikes after tanker attack & talks stall", Some("Example News")));
        assert!(is_uninformative_title("Access Denied", None));
        assert_eq!(
            strip_site_suffix("Breaking headline - Example News", Some("Example News")),
            "Breaking headline"
        );
    }

    #[test]
    fn reverse_attribute_order_and_entities_decode() {
        let html = r#"<html><head>
            <meta content="&#8217;Quoted&#8217; &mdash; headline" property="og:title">
        </head></html>"#;
        let meta = extract_article_meta(html).unwrap();
        assert_eq!(meta["title"], "’Quoted’ — headline");
        assert_eq!(meta["titleSource"], "og:title");
    }

    #[test]
    fn normalizes_article_keys() {
        assert_eq!(
            article_key("https://www.Reuters.com/markets/oil/?utm=1").unwrap(),
            "reuters.com/markets/oil"
        );
        assert!(article_key("not a url").is_none());
        // A bare root path normalizes to empty and is rejected, matching TS.
        assert!(article_key("https://example.com/").is_none());
        assert_eq!(article_key("https://example.com/a").unwrap(), "example.com/a");
    }

    #[tokio::test]
    async fn article_route_serves_cached_source_meta_and_reports_missing_event() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-article-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE GeopoliticalEvent (id TEXT PRIMARY KEY, dedupKey TEXT, title TEXT, summary TEXT, headline TEXT, description TEXT, actors TEXT, providerCodes TEXT, placeName TEXT, geoMethod TEXT, eventType TEXT, category TEXT, severity TEXT, channels TEXT, commodities TEXT, sectors TEXT, securities TEXT, countries TEXT, lon REAL, lat REAL, confidence REAL, relevance REAL, relevanceReasons TEXT, sourceCount INTEGER, sources TEXT, primarySource TEXT, publishedAt DATETIME, firstSeen DATETIME, lastUpdated DATETIME, status TEXT)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query(
            r#"INSERT INTO GeopoliticalEvent (id, dedupKey, title, headline, eventType, severity, channels, commodities, sectors, securities, countries, confidence, relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt, firstSeen, lastUpdated, status)
               VALUES ('e1','d1','Tanker event',NULL,'shipping','high','[]','[]','[]','[]','[]',0.8,0.9,'[]',1,'[{"url":"https://news.example.com/oil/story"}]','gdelt','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','active')"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        // Seed the cached metadata for the event's article URL.
        let key = article_key("https://news.example.com/oil/story").unwrap();
        let bucket_key = format!("{CACHE_KEY}:{}", bucket_of(&key));
        let cached = json!({
            key.clone(): {
                "meta": {"title": "Real cached headline", "description": "Desc", "titleSource": "og:title"},
                "at": "2026-01-01T00:00:00.000Z",
                "fetchedUrl": "https://news.example.com/oil/story"
            }
        });
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES (?1, ?2)")
            .bind(&bucket_key)
            .bind(cached.to_string())
            .execute(db.pool())
            .await
            .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_article_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let body: Value = client
            .get(format!("{base}/api/investor-eye/article?id=e1"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["available"], true);
        assert_eq!(body["cached"], true);
        assert_eq!(body["source"], "article");
        assert_eq!(body["headline"], "Real cached headline");
        assert_eq!(body["url"], "https://news.example.com/oil/story");

        let missing = client
            .get(format!("{base}/api/investor-eye/article?id=nope"))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        let missing_body: Value = missing.json().await.unwrap();
        assert_eq!(missing_body["note"], "Event not found.");

        let bad = client
            .get(format!("{base}/api/investor-eye/article"))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
