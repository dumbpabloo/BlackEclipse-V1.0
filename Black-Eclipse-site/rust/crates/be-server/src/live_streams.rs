//! Native `GET /api/live-streams` — resolves each configured YouTube channel's
//! current live video id/status server-side with a 3-minute cache.
//! Mirrors `src/lib/dashboard/live-channels.ts` + `live-resolver.ts`.

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::Query;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::future::join_all;
use serde_json::{json, Value};

struct Channel {
    id: &'static str,
    channel_id: &'static str,
    handle: &'static str,
}

const CHANNELS: [Channel; 26] = [
    Channel { id: "bloomberg-tv", channel_id: "UCIALMKvObZNtJ6AmdCLP7Lg", handle: "@markets" },
    Channel { id: "cnbc-tv", channel_id: "UCvJJ_dzjViJCoLf5uKUTwoA", handle: "@CNBC" },
    Channel { id: "yahoo-finance", channel_id: "UCEAZeUIeJs0IjQiqTCdVSIg", handle: "@YahooFinance" },
    Channel { id: "moneycontrol", channel_id: "UChftTVI0QJmyXkajQYt2tiQ", handle: "@moneycontrol" },
    Channel { id: "fox-business", channel_id: "UCXIJgqnII2ZOINSWNOGFThA", handle: "@FoxBusiness" },
    Channel { id: "sky-news", channel_id: "UCkFclpi8U9VJjfxLYoms7Aw", handle: "@SkyNews" },
    Channel { id: "al-jazeera-en", channel_id: "UCNye-wNBqNL5ZzHSJj3l8Bg", handle: "@aljazeeraenglish" },
    Channel { id: "dw-news", channel_id: "UCbbS1GE942k3UVqpLklyhIA", handle: "@dwnews" },
    Channel { id: "france24-en", channel_id: "UCCCPCZNChQdGa9EkATeye4g", handle: "@FRANCE24English" },
    Channel { id: "abc-news-au", channel_id: "UCxcrzzhQDj5zKJbXfIscCtg", handle: "@abcnewsaustralia" },
    Channel { id: "trt-world", channel_id: "UCnyCrv8b7bu0oWFXGyHaPzg", handle: "@trtworld" },
    Channel { id: "euronews-en", channel_id: "UCSrZ3UV4jOidv8ppoVuvW9Q", handle: "@euronews" },
    Channel { id: "nhk-world", channel_id: "UCSPEjw8F2nQDtmUKPFNF7_A", handle: "@NHKWORLDJAPAN" },
    Channel { id: "cna", channel_id: "UC83jt4dlz1Gjl58fzQrrKZg", handle: "@channelnewsasia" },
    Channel { id: "cnbc-tv18", channel_id: "UCmRbHAgG2k2vDUvb3xsEunQ", handle: "@CNBC-TV18" },
    Channel { id: "et-now", channel_id: "UCI_mwTKUhicNzFrhm33MzBQ", handle: "@ETNow" },
    Channel { id: "zee-business", channel_id: "UCkXopQ3ubd-rnXnStZqCl2w", handle: "@ZeeBusiness" },
    Channel { id: "cnbc-awaaz", channel_id: "UCQIycDaLsBpMKjOCeaKUYVg", handle: "@cnbcawaaz" },
    Channel { id: "india-today", channel_id: "UCYPvAwZP8pZhSMW8qs7cVCw", handle: "@IndiaToday" },
    Channel { id: "wion", channel_id: "UC_gUM8rL-Lrg6O3adPW9K1g", handle: "@WION" },
    Channel { id: "ndtv-profit", channel_id: "UCJEtD6JDgNKxcPJPBOAf-Tg", handle: "@ndtvprofit" },
    Channel { id: "geo-news", channel_id: "UCe9JSDmyqNgA_l2BzGHq1Ug", handle: "@geonews" },
    Channel { id: "samaa-tv", channel_id: "UCeBBZIOxTImZ_8sabWVQwBA", handle: "@SamaaTV" },
    Channel { id: "ptv-news", channel_id: "UC5RvV_LtR1dxPCVFGw6dxXA", handle: "@PTVNewsOfficial" },
    Channel { id: "ary-news", channel_id: "UCwQjXDfumjqAXnkqi2AtsNQ", handle: "@ARYNews" },
    Channel { id: "dunya-news", channel_id: "UCG7xCQTxgy93j6r49wl48rw", handle: "@DunyaNews" },
];

const LIVE_CATEGORIES: [(&str, &str); 14] = [
    ("financial", "Financial"),
    ("business", "Business"),
    ("markets", "Markets"),
    ("breaking-news", "Breaking News"),
    ("geopolitics", "Geopolitics"),
    ("economics", "Economics"),
    ("commodities", "Commodities & Energy"),
    ("technology", "Technology"),
    ("us", "US Markets"),
    ("europe", "Europe"),
    ("asia", "Asia"),
    ("india", "India"),
    ("pakistan", "Pakistan"),
    ("china", "China"),
];

pub fn build_live_streams_router() -> Router {
    Router::new().route("/api/live-streams", get(get_live_streams))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn iso_now() -> String {
    let ms = now_ms();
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

/// Extract an 11-char YouTube video id starting at `rest`.
fn take_video_id(rest: &str) -> Option<String> {
    let id: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if id.len() == 11 {
        Some(id)
    } else if id.len() > 11 {
        Some(id.chars().take(11).collect())
    } else {
        None
    }
}

fn parse_channel_live_page(html: &str) -> (Option<String>, &'static str, Option<&'static str>) {
    let canonical_marker = "<link rel=\"canonical\" href=\"https://www.youtube.com/watch?v=";
    let video_id = html.find(canonical_marker).and_then(|idx| {
        let rest = &html[idx + canonical_marker.len()..];
        let id: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if id.len() == 11 {
            Some(id)
        } else {
            None
        }
    });
    let is_live = html.contains("\"isLive\":true");
    let embed_ok = html.contains("\"playableInEmbed\":true");
    let embed_no = html.contains("\"playableInEmbed\":false");
    if video_id.is_none() || !is_live {
        return (None, "offline", Some("no live broadcast"));
    }
    if embed_no && !embed_ok {
        return (video_id, "unavailable", Some("not embeddable"));
    }
    (video_id, "live", None)
}

fn stream_value(video_id: Option<&str>, status: &str, reason: Option<&str>, checked_at: &str, cached: bool) -> Value {
    let mut map = serde_json::Map::new();
    map.insert("videoId".into(), video_id.map(|v| json!(v)).unwrap_or(Value::Null));
    map.insert("status".into(), json!(status));
    if let Some(reason) = reason {
        map.insert("reason".into(), json!(reason));
    }
    map.insert("checkedAt".into(), json!(checked_at));
    map.insert("cached".into(), json!(cached));
    Value::Object(map)
}

async fn fetch_channel_live(client: &reqwest::Client, handle: &str, channel_id: &str) -> Value {
    let checked_at = iso_now();
    let mut urls = Vec::new();
    if !handle.is_empty() {
        urls.push(format!("https://www.youtube.com/{handle}/live"));
    }
    if !channel_id.is_empty() {
        urls.push(format!("https://www.youtube.com/channel/{channel_id}/live"));
    }
    let mut last_reason = "not resolved".to_string();
    for url in urls {
        let resp = match client
            .get(&url)
            .header(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            )
            .header("Accept-Language", "en-US,en;q=0.9")
            .timeout(std::time::Duration::from_secs(12))
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(err) => {
                last_reason = err.to_string().chars().take(120).collect();
                continue;
            }
        };
        if !resp.status().is_success() {
            last_reason = format!("http {}", resp.status().as_u16());
            continue;
        }
        let redirected_id = resp
            .url()
            .as_str()
            .find("watch?v=")
            .and_then(|idx| take_video_id(&resp.url().as_str()[idx + 8..]));
        let html = resp.text().await.unwrap_or_default();
        let (parsed_id, status, reason) = parse_channel_live_page(&html);
        let video_id = parsed_id.or_else(|| {
            if status == "live" {
                redirected_id.clone()
            } else {
                None
            }
        });
        if status == "live" {
            if let Some(vid) = video_id {
                return stream_value(Some(&vid), "live", None, &checked_at, false);
            }
        }
        if let Some(reason) = reason {
            last_reason = reason.to_string();
        }
    }
    let has_http = last_reason
        .find("http ")
        .map(|idx| {
            last_reason[idx + 5..]
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .count()
                == 3
        })
        .unwrap_or(false);
    let status = if has_http { "unknown" } else { "offline" };
    stream_value(None, status, Some(&last_reason), &checked_at, false)
}

fn cache() -> &'static tokio::sync::Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

async fn resolve_channel(client: reqwest::Client, handle: String, channel_id: String) -> Value {
    let key = format!("h:{handle}|c:{channel_id}");
    let now = now_ms();
    {
        let guard = cache().lock().await;
        if let Some((at, value)) = guard.get(&key) {
            if now - at < 3 * 60 * 1000 {
                let mut cached = value.clone();
                if let Some(map) = cached.as_object_mut() {
                    map.insert("cached".into(), json!(true));
                }
                return cached;
            }
        }
    }
    let value = fetch_channel_live(&client, &handle, &channel_id).await;
    {
        let mut guard = cache().lock().await;
        guard.insert(key, (now, value.clone()));
    }
    value
}

async fn get_live_streams(Query(params): Query<HashMap<String, String>>) -> Response {
    let ids: Vec<String> = match params.get("ids").filter(|s| !s.trim().is_empty()) {
        Some(raw) => raw
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        None => CHANNELS.iter().map(|c| c.id.to_string()).collect(),
    };
    let mut targets: Vec<(String, String, String)> = Vec::new();
    for id in ids {
        if let Some(channel) = CHANNELS.iter().find(|c| c.id == id) {
            if !channel.handle.is_empty() || !channel.channel_id.is_empty() {
                targets.push((
                    channel.id.to_string(),
                    channel.handle.to_string(),
                    channel.channel_id.to_string(),
                ));
            }
        }
    }
    if targets.is_empty() {
        return Json(json!({"streams": {}, "checkedAt": iso_now()})).into_response();
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| crate::safe_http::shared_client());
    let results = join_all(targets.into_iter().map(|(id, handle, channel_id)| {
        let client = client.clone();
        async move { (id, resolve_channel(client, handle, channel_id).await) }
    }))
    .await;
    let mut streams = serde_json::Map::new();
    for (id, value) in results {
        streams.insert(id, value);
    }
    let categories: Vec<Value> = LIVE_CATEGORIES
        .iter()
        .map(|(id, label)| json!({"id": id, "label": label}))
        .collect();
    Json(json!({
        "streams": Value::Object(streams),
        "checkedAt": iso_now(),
        "categories": categories,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_channel_live_page_states() {
        let live = r#"<link rel="canonical" href="https://www.youtube.com/watch?v=abcDEF12345"><script>{"isLive":true,"playableInEmbed":true}</script>"#;
        let (id, status, reason) = parse_channel_live_page(live);
        assert_eq!(id.as_deref(), Some("abcDEF12345"));
        assert_eq!(status, "live");
        assert_eq!(reason, None);

        let blocked = r#"<link rel="canonical" href="https://www.youtube.com/watch?v=abcDEF12345"><script>{"isLive":true,"playableInEmbed":false}</script>"#;
        assert_eq!(parse_channel_live_page(blocked), (Some("abcDEF12345".into()), "unavailable", Some("not embeddable")));

        let offline = r#"<link rel="canonical" href="https://www.youtube.com/watch?v=abcDEF12345"><script>{"isLive":false}</script>"#;
        assert_eq!(parse_channel_live_page(offline), (None, "offline", Some("no live broadcast")));
    }
}
