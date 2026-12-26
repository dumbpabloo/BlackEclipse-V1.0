//! Native news ingestion + `POST /api/cron/refresh-news`.
//!
//! Mirrors `src/lib/news/ingest.ts` and `src/lib/sentiment.ts`: fetch enabled
//! RSS/Atom feeds through the outbound URL safety gate, parse items, extract
//! tickers from the JDDS universe, score deterministic sentiment, idempotently
//! upsert `NewsItem` rows, prune old items, backfill missing tickers, update
//! the `news_refresh` CronJob and persist per-feed health.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};
use crate::news_feed::is_data_source_enabled;
use crate::news_lexicons::{
    BEAR_WORDS, BULL_WORDS, COMPANY_NAMES, NEGATORS, PHRASES, TICKER_STOP_WORDS,
};
use crate::safe_http::{outbound_url_safe, safe_get_allow_http};
use crate::settings_api::get_news_feeds;

const NEWS_REFRESH_TYPE: &str = "news_refresh";
const DEFAULT_NEWS_INTERVAL_MIN: i64 = 5;
const PER_FEED: usize = 20;
const RETENTION_DAYS: i64 = 14;
const FEED_HEALTH_KEY: &str = "news_feed_health";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const FEED_TIMEOUT_MS: u64 = 20_000;
const FEED_MAX_BYTES: usize = 6 * 1024 * 1024;

static INGESTING: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
struct NewsIngestState {
    db: JddsDb,
}

pub fn build_news_ingest_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/cron/refresh-news", post(post_refresh_news))
        .with_state(NewsIngestState { db })
}

/* ------------------------------------------------------------ public trigger */

#[derive(Default, Clone, Copy, Debug)]
#[allow(dead_code)]
pub(crate) struct IngestSummary {
    pub feeds: usize,
    pub ok: usize,
    pub failed: usize,
    pub created: usize,
    pub total: usize,
}

/// Start the in-server news-refresh cron. The old Next `instrumentation.ts`
/// owned this scheduler; after the desktop/SPA cutover nothing triggered
/// ingestion, so headlines went stale. Runs while `be-server` is alive and
/// mirrors the original cadence: 60 s boot grace, then a due check each minute.
pub fn spawn_news_refresh_scheduler(db: JddsDb) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            if let Err(err) = refresh_news_if_due(&db).await {
                eprintln!("[be-server] news refresh cycle failed: {err}");
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

async fn refresh_news_if_due(db: &JddsDb) -> Result<(), String> {
    let pool = db.pool();
    if !is_data_source_enabled(pool, "news-rss").await {
        return Ok(());
    }
    let row = sqlx::query(
        "SELECT enabled, intervalMinutes, lastRunAt FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(NEWS_REFRESH_TYPE)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let interval_min = row
        .as_ref()
        .and_then(|r| r.try_get::<i64, _>("intervalMinutes").ok())
        .unwrap_or(DEFAULT_NEWS_INTERVAL_MIN)
        .max(1);
    if let Some(row) = &row {
        let enabled = row.try_get::<i64, _>("enabled").unwrap_or(1) != 0;
        if !enabled {
            return Ok(());
        }
        if let Ok(Some(last)) = row.try_get::<Option<String>, _>("lastRunAt") {
            if let Some(last_ms) = parse_ms(&last) {
                if now_ms() - last_ms < interval_min * 60_000 {
                    return Ok(());
                }
            }
        }
    } else {
        let _ = sqlx::query(
            "INSERT INTO CronJob (id, type, intervalMinutes, enabled) VALUES (?1, ?2, ?3, 1) \
             ON CONFLICT(type) DO NOTHING",
        )
        .bind(new_id("cj"))
        .bind(NEWS_REFRESH_TYPE)
        .bind(DEFAULT_NEWS_INTERVAL_MIN)
        .execute(pool)
        .await;
    }
    trigger_news_ingest(db).await?;
    Ok(())
}

/// Concurrency-guarded news ingestion cycle (mirrors `triggerNewsIngest` +
/// `runNewsIngest`). Returns an error only for non-feed failures (DB prune,
/// backfill or CronJob bookkeeping).
pub(crate) async fn trigger_news_ingest(db: &JddsDb) -> Result<IngestSummary, String> {
    if INGESTING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(IngestSummary::default());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            INGESTING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;
    run_news_ingest(db.pool()).await
}

async fn run_news_ingest(pool: &SqlitePool) -> Result<IngestSummary, String> {
    if !is_data_source_enabled(pool, "news-rss").await {
        return Ok(IngestSummary::default());
    }
    let feeds_raw = get_news_feeds(pool).await;
    let feeds: Vec<FeedMeta> = feeds_raw
        .iter()
        .filter(|f| f.get("enabled").and_then(Value::as_bool) == Some(true))
        .filter_map(|f| FeedMeta::from_value(f))
        .filter(|f| outbound_url_safe(&f.url))
        .collect();
    let universe = load_universe(pool).await;

    let results = join_all(
        feeds
            .iter()
            .map(|feed| ingest_feed(pool, feed, &universe)),
    )
    .await;

    let mut ok = 0usize;
    let mut failed = 0usize;
    let mut created = 0usize;
    for result in results {
        match result {
            Ok(count) => {
                ok += 1;
                created += count;
            }
            Err(_) => failed += 1,
        }
    }
    let total = feeds.len();

    // Retention: drop items older than RETENTION_DAYS.
    let cutoff = iso_from_ms(now_ms() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    let _ = sqlx::query("DELETE FROM NewsItem WHERE timestamp < ?1")
        .bind(&cutoff)
        .execute(pool)
        .await;

    // Backfill tickers for recent items missing one.
    let _ = backfill_tickers(pool, &universe).await;

    let now = iso_from_ms(now_ms());
    sqlx::query(
        "INSERT INTO CronJob (id, type, lastRunAt, intervalMinutes, enabled) \
         VALUES (?1, ?2, ?3, ?4, 1) \
         ON CONFLICT(type) DO UPDATE SET lastRunAt = excluded.lastRunAt",
    )
    .bind(new_id("cj"))
    .bind(NEWS_REFRESH_TYPE)
    .bind(&now)
    .bind(DEFAULT_NEWS_INTERVAL_MIN)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    // Keep nextRunAt honest so /api/news/status reflects the live schedule.
    let interval_min: i64 = sqlx::query_scalar(
        "SELECT intervalMinutes FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(NEWS_REFRESH_TYPE)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .unwrap_or(DEFAULT_NEWS_INTERVAL_MIN)
    .max(1);
    let next_run = iso_from_ms(now_ms() + interval_min * 60_000);
    let _ = sqlx::query("UPDATE CronJob SET nextRunAt = ?1 WHERE type = ?2")
        .bind(&next_run)
        .bind(NEWS_REFRESH_TYPE)
        .execute(pool)
        .await;

    Ok(IngestSummary {
        feeds: total,
        ok,
        failed,
        created,
        total: created,
    })
}

async fn load_universe(pool: &SqlitePool) -> HashSet<String> {
    let rows = sqlx::query("SELECT symbol FROM Asset WHERE isActive = 1 LIMIT 20000")
        .fetch_all(pool)
        .await
        .unwrap_or_default();
    rows.iter()
        .map(|r| {
            use sqlx::Row;
            r.try_get::<String, _>("symbol")
                .unwrap_or_default()
                .to_uppercase()
        })
        .filter(|s| !s.is_empty())
        .collect()
}

/* ------------------------------------------------------------ feed model */

#[derive(Clone, Debug)]
struct FeedMeta {
    id: String,
    url: String,
    source: String,
    category: String,
    region: String,
    tier: Option<i64>,
}

impl FeedMeta {
    fn from_value(value: &Value) -> Option<Self> {
        let obj = value.as_object()?;
        let url = obj.get("url").and_then(Value::as_str)?.to_string();
        Some(FeedMeta {
            id: obj
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            url,
            source: obj
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            category: obj
                .get("category")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            region: obj
                .get("region")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            tier: obj.get("tier").and_then(Value::as_i64),
        })
    }
}

#[derive(Clone, Debug)]
struct FeedItem {
    title: String,
    link: Option<String>,
    content: String,
    date_raw: Option<String>,
}

/* ------------------------------------------------------------ feed health */

async fn read_feed_health(pool: &SqlitePool) -> Map<String, Value> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
            .bind(FEED_HEALTH_KEY)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();
    match raw.and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

async fn write_feed_health(pool: &SqlitePool, health: &Map<String, Value>) {
    let value = Value::Object(health.clone()).to_string();
    let _ = sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(FEED_HEALTH_KEY)
    .bind(&value)
    .execute(pool)
    .await;
}

async fn record_feed_health(
    pool: &SqlitePool,
    feed_id: &str,
    status: &str,
    duration_ms: i64,
    error: Option<&str>,
) {
    if feed_id.is_empty() {
        return;
    }
    let mut health = read_feed_health(pool).await;
    let now = iso_from_ms(now_ms());
    let prev = health.get(feed_id).and_then(Value::as_object).cloned();
    let prev_get = |key: &str| prev.as_ref().and_then(|p| p.get(key)).cloned();
    let mut entry = Map::new();
    entry.insert("status".into(), json!(status));
    if status == "error" {
        let message = error.unwrap_or("fetch failed").chars().take(200).collect::<String>();
        entry.insert("lastError".into(), json!(message));
        entry.insert("lastErrorAt".into(), json!(now));
        if let Some(v) = prev_get("lastOkAt") {
            if !v.is_null() {
                entry.insert("lastOkAt".into(), v);
            }
        }
    } else {
        entry.insert("lastOkAt".into(), json!(now));
        if let Some(v) = prev_get("lastError") {
            if !v.is_null() {
                entry.insert("lastError".into(), v);
            }
        }
        if let Some(v) = prev_get("lastErrorAt") {
            if !v.is_null() {
                entry.insert("lastErrorAt".into(), v);
            }
        }
    }
    entry.insert("durationMs".into(), json!(duration_ms));
    let consecutive = if status == "error" {
        prev.as_ref()
            .and_then(|p| p.get("consecutiveFails"))
            .and_then(Value::as_i64)
            .unwrap_or(0)
            + 1
    } else {
        0
    };
    entry.insert("consecutiveFails".into(), json!(consecutive));
    health.insert(feed_id.to_string(), Value::Object(entry));
    write_feed_health(pool, &health).await;
}

/* ------------------------------------------------------------ XML parsing */

fn find_ci(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let hay = haystack.as_bytes();
    let pin = needle.as_bytes();
    if pin.is_empty() || hay.len() < pin.len() || from > hay.len() - pin.len() {
        return None;
    }
    let mut i = from;
    while i + pin.len() <= hay.len() {
        if hay[i..i + pin.len()]
            .iter()
            .zip(pin.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '&' {
            let mut j = i + 1;
            let mut found = None;
            while j < chars.len() && j <= i + 12 {
                if chars[j] == ';' {
                    found = Some(j);
                    break;
                }
                if chars[j].is_whitespace() || chars[j] == '&' {
                    break;
                }
                j += 1;
            }
            if let Some(end) = found {
                let entity: String = chars[i + 1..end].iter().collect();
                let replacement = match entity.as_str() {
                    "amp" => Some("&".to_string()),
                    "lt" => Some("<".to_string()),
                    "gt" => Some(">".to_string()),
                    "quot" => Some("\"".to_string()),
                    "apos" => Some("'".to_string()),
                    "nbsp" => Some(" ".to_string()),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                            .map(|c| c.to_string())
                    }
                    _ if entity.starts_with('#') => entity[1..]
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string()),
                    _ => None,
                };
                if let Some(rep) = replacement {
                    out.push_str(&rep);
                    i = end + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn clean_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(start) = trimmed.find("<![CDATA[") {
        if let Some(rel_end) = trimmed[start + 9..].find("]]>") {
            return decode_entities(&trimmed[start + 9..start + 9 + rel_end]).trim().to_string();
        }
    }
    decode_entities(trimmed).trim().to_string()
}

/// Extract the inner text of the first matching `<name ...>...</name>` tag.
fn tag_text(inner: &str, name: &str) -> Option<String> {
    let open_needle = format!("<{name}");
    let mut search_from = 0usize;
    loop {
        let open = find_ci(inner, &open_needle, search_from)?;
        let after = open + open_needle.len();
        let rest = inner.get(after..)?;
        let first = rest.as_bytes().first().copied()?;
        if first != b'>' && first != b' ' && first != b'/' && first != b'\t' && first != b'\n' && first != b'\r' {
            search_from = open + 1;
            continue;
        }
        let gt = find_ci(inner, ">", after)?;
        let open_tag = &inner[open..=gt];
        if open_tag.ends_with("/>") {
            // Self-closing tag has no text content.
            search_from = gt + 1;
            continue;
        }
        let close_needle = format!("</{name}>");
        let close = find_ci(inner, &close_needle, gt + 1)?;
        return Some(clean_text(&inner[gt + 1..close]));
    }
}

fn attr_value(tag: &str, attr: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = format!("{attr}=");
    let mut search = 0usize;
    while let Some(idx) = lower[search..].find(&needle) {
        let pos = search + idx;
        // Ensure attribute is preceded by whitespace.
        let prev_ok = pos == 0
            || matches!(
                lower.as_bytes()[pos - 1],
                b' ' | b'\t' | b'\n' | b'\r'
            );
        if !prev_ok {
            search = pos + needle.len();
            continue;
        }
        let rest = &tag[pos + needle.len()..];
        let rest = rest.trim_start();
        let quote = rest.chars().next()?;
        if quote != '"' && quote != '\'' {
            return None;
        }
        let body = &rest[quote.len_utf8()..];
        let end = body.find(quote)?;
        return Some(decode_entities(&body[..end]));
    }
    None
}

fn parse_link(inner: &str) -> Option<String> {
    if let Some(text) = tag_text(inner, "link") {
        if !text.is_empty() {
            return Some(text);
        }
    }
    // Atom-style `<link href="..." rel="alternate"/>`
    let mut search_from = 0usize;
    let mut first_href: Option<String> = None;
    while let Some(pos) = find_ci(inner, "<link", search_from) {
        let Some(gt_rel) = find_ci(&inner[pos..], ">", 0) else {
            break;
        };
        let tag = &inner[pos..pos + gt_rel + 1];
        search_from = pos + gt_rel + 1;
        if let Some(href) = attr_value(tag, "href") {
            let rel = attr_value(tag, "rel").unwrap_or_default().to_lowercase();
            if rel == "alternate" || rel.is_empty() {
                return Some(href);
            }
            if first_href.is_none() {
                first_href = Some(href);
            }
        }
    }
    first_href
}

fn parse_entry(inner: &str) -> Option<FeedItem> {
    let title = tag_text(inner, "title").unwrap_or_default();
    let link = parse_link(inner).filter(|s| !s.is_empty());
    let mut content = String::new();
    for tag in ["content:encoded", "content", "summary", "description"] {
        if let Some(text) = tag_text(inner, tag) {
            if !text.trim().is_empty() {
                content = text;
                break;
            }
        }
    }
    let date_raw = ["pubDate", "published", "updated", "dc:date", "date"]
        .iter()
        .find_map(|tag| tag_text(inner, tag))
        .filter(|s| !s.trim().is_empty());
    if title.trim().is_empty() && link.is_none() {
        return None;
    }
    Some(FeedItem {
        title,
        link,
        content,
        date_raw,
    })
}

fn parse_feed_xml(text: &str) -> Vec<FeedItem> {
    let mut items = Vec::new();
    for tag in ["item", "entry"] {
        let open_needle = format!("<{tag}");
        let close_needle = format!("</{tag}>");
        let mut from = 0usize;
        while let Some(open) = find_ci(text, &open_needle, from) {
            let after = open + open_needle.len();
            let Some(first) = text.as_bytes().get(after).copied() else {
                break;
            };
            if first != b'>'
                && first != b' '
                && first != b'\t'
                && first != b'\n'
                && first != b'\r'
                && first != b'/'
            {
                from = open + 1;
                continue;
            }
            let Some(gt_rel) = find_ci(&text[open..], ">", 0) else {
                break;
            };
            let gt = open + gt_rel;
            if text[open..=gt].ends_with("/>") {
                from = gt + 1;
                continue;
            }
            let Some(close_rel) = find_ci(&text[gt + 1..], &close_needle, 0) else {
                break;
            };
            let close = gt + 1 + close_rel;
            if let Some(item) = parse_entry(&text[gt + 1..close]) {
                items.push(item);
            }
            from = close + close_needle.len();
        }
        if !items.is_empty() {
            break;
        }
    }
    items
}

/* ------------------------------------------------------------ dates */

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn parse_feed_date(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(ms) = parse_ms(trimmed) {
        // parse_ms treats purely numeric short strings as epoch seconds; for a
        // plain year like "2026" that is wrong, so ignore tiny readings.
        if ms > 946_684_800_000 {
            return Some(ms);
        }
    }
    // RFC 822 / RFC 2822: "Mon, 21 Dec 2026 10:00:00 GMT" (weekday optional)
    let without_day = match trimmed.find(',') {
        Some(idx) => trimmed[idx + 1..].trim(),
        None => trimmed,
    };
    let parts: Vec<&str> = without_day.split_whitespace().collect();
    if parts.len() < 5 {
        return None;
    }
    let day: i64 = parts[0].parse().ok()?;
    let month = match parts[1].to_ascii_lowercase().as_str() {
        "jan" => 1,
        "feb" => 2,
        "mar" => 3,
        "apr" => 4,
        "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "oct" => 10,
        "nov" => 11,
        "dec" => 12,
        _ => return None,
    };
    let year: i64 = if parts[2].len() == 2 {
        2000 + parts[2].parse::<i64>().ok()?
    } else {
        parts[2].parse().ok()?
    };
    let mut tparts = parts[3].split(':');
    let hour: i64 = tparts.next()?.parse().ok()?;
    let minute: i64 = tparts.next().unwrap_or("0").parse().ok()?;
    let second: i64 = tparts.next().unwrap_or("0").parse().ok()?;
    let tz = parts.get(4).copied().unwrap_or("GMT");
    let offset_min: i64 = if tz.eq_ignore_ascii_case("GMT")
        || tz.eq_ignore_ascii_case("UTC")
        || tz == "Z"
    {
        0
    } else if let Some(rest) = tz.strip_prefix('+').or_else(|| tz.strip_prefix('-')) {
        let sign = if tz.starts_with('-') { -1 } else { 1 };
        let digits: String = rest.chars().filter(|c| c.is_ascii_digit()).collect();
        if digits.len() >= 4 {
            let h: i64 = digits[0..2].parse().unwrap_or(0);
            let m: i64 = digits[2..4].parse().unwrap_or(0);
            sign * (h * 60 + m)
        } else {
            0
        }
    } else {
        match tz.to_ascii_uppercase().as_str() {
            "EST" => -5 * 60,
            "EDT" => -4 * 60,
            "CST" => -6 * 60,
            "CDT" => -5 * 60,
            "MST" => -7 * 60,
            "MDT" => -6 * 60,
            "PST" => -8 * 60,
            "PDT" => -7 * 60,
            _ => 0,
        }
    };
    let days = days_from_civil(year, month, day);
    Some(days * 86_400_000 + (hour * 3600 + minute * 60 + second) * 1000 - offset_min * 60_000)
}

/* ------------------------------------------------------------ text helpers */

fn strip_html(html: &str) -> String {
    // Replace `<...>` tags with a space.
    let mut no_tags = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        if ch == '<' {
            in_tag = true;
            no_tags.push(' ');
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            no_tags.push(ch);
        }
    }
    let mut s = no_tags
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'");
    s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    s.trim().to_string()
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn extract_ticker_candidates(headline: &str) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let chars: Vec<char> = headline.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_uppercase() && (i == 0 || !is_word_char(chars[i - 1])) {
            let start = i;
            let mut end = i;
            while end < chars.len() && chars[end].is_ascii_uppercase() {
                end += 1;
            }
            let boundary_ok = end == chars.len() || !is_word_char(chars[end]);
            let len = end - start;
            if boundary_ok && (2..=5).contains(&len) {
                let token: String = chars[start..end].iter().collect();
                if !TICKER_STOP_WORDS.contains(&token.as_str()) {
                    candidates.push(token);
                }
            }
            i = end;
        } else {
            i += 1;
        }
    }
    let lower = headline.to_lowercase();
    for (name, sym) in COMPANY_NAMES {
        if contains_word_ci(&lower, name) {
            candidates.push((*sym).to_string());
        }
    }
    candidates
}

fn contains_word_ci(haystack_lower: &str, needle_lower: &str) -> bool {
    if needle_lower.is_empty() {
        return false;
    }
    let hay: Vec<char> = haystack_lower.chars().collect();
    let pin: Vec<char> = needle_lower.chars().collect();
    if pin.len() > hay.len() {
        return false;
    }
    let mut i = 0usize;
    while i + pin.len() <= hay.len() {
        if hay[i..i + pin.len()] == pin[..] {
            let left_ok = i == 0 || !is_word_char(hay[i - 1]);
            let right_idx = i + pin.len();
            let right_ok = right_idx == hay.len() || !is_word_char(hay[right_idx]);
            if left_ok && right_ok {
                return true;
            }
        }
        i += 1;
    }
    false
}

/* ------------------------------------------------------------ sentiment */

fn word_weight(table: &[(&str, f64)], word: &str) -> f64 {
    table
        .iter()
        .find(|(w, _)| *w == word)
        .map(|(_, v)| *v)
        .unwrap_or(0.0)
}

fn guess_sentiment(text: &str) -> &'static str {
    let lower = text.to_lowercase();
    let mut normalized = String::with_capacity(lower.len());
    let mut last_space = true;
    for ch in lower.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            normalized.push(ch);
            last_space = false;
        } else if !last_space {
            normalized.push(' ');
            last_space = true;
        }
    }
    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    let mut consumed = vec![false; tokens.len()];
    let mut score = 0.0f64;

    for len in (2..=3usize).rev() {
        let mut i = 0usize;
        while i + len <= tokens.len() {
            if consumed[i] {
                i += 1;
                continue;
            }
            let mut blocked = false;
            for k in 0..len {
                if consumed[i + k] {
                    blocked = true;
                }
            }
            if blocked {
                i += 1;
                continue;
            }
            let key = tokens[i..i + len].join(" ");
            if let Some((_, weight)) = PHRASES.iter().find(|(p, _)| *p == key) {
                score += *weight;
                for k in 0..len {
                    consumed[i + k] = true;
                }
            }
            i += 1;
        }
    }

    for i in 0..tokens.len() {
        if consumed[i] {
            continue;
        }
        let t = tokens[i];
        let polarity = word_weight(BULL_WORDS, t) - word_weight(BEAR_WORDS, t);
        if polarity == 0.0 {
            continue;
        }
        let prev1 = if i >= 1 { Some(tokens[i - 1]) } else { None };
        let prev2 = if i >= 2 { Some(tokens[i - 2]) } else { None };
        let negated = prev1.map(|p| NEGATORS.contains(&p)).unwrap_or(false)
            || prev2.map(|p| NEGATORS.contains(&p)).unwrap_or(false);
        score += if negated { -polarity } else { polarity };
    }

    if score >= 2.0 {
        "bullish"
    } else if score <= -2.0 {
        "bearish"
    } else {
        "neutral"
    }
}

fn dedup_key(url: Option<&str>, headline: &str) -> String {
    let base = match url {
        Some(u) if u.starts_with("http") => u,
        _ => headline,
    };
    let normalized = base.to_lowercase();
    let normalized = normalized.trim();
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

/* ------------------------------------------------------------ ingest */

async fn fetch_feed_text(url: &str) -> Result<String, String> {
    let res = safe_get_allow_http(
        url,
        FEED_TIMEOUT_MS,
        FEED_MAX_BYTES,
        &[
            ("User-Agent", BROWSER_UA),
            (
                "Accept",
                "application/rss+xml, application/xml, text/xml, */*",
            ),
        ],
    )
    .await?;
    if !(200..300).contains(&res.status) {
        return Err(format!("HTTP {} from feed", res.status));
    }
    Ok(res.text)
}

async fn ingest_parsed_items(
    pool: &SqlitePool,
    feed: &FeedMeta,
    universe: &HashSet<String>,
    items: &[FeedItem],
) -> Result<usize, String> {
    let mut created = 0usize;
    let now = now_ms();
    for item in items {
        if item.title.trim().is_empty() {
            continue;
        }
        let summary: String = strip_html(&item.content).chars().take(400).collect();
        let text = format!("{} {}", item.title, summary);
        let mut timestamp = item
            .date_raw
            .as_deref()
            .and_then(parse_feed_date)
            .unwrap_or(now);
        if timestamp > now + 60_000 {
            timestamp = now;
        }
        let candidates = extract_ticker_candidates(&item.title);
        let mut ticker: Option<String> = None;
        for c in &candidates {
            if universe.contains(&c.to_uppercase()) {
                ticker = Some(c.clone());
                break;
            }
        }
        if ticker.is_none() && feed.category == "CRYPTO" {
            if let Some(first) = candidates.first() {
                ticker = Some(first.clone());
            }
        }
        let key = dedup_key(item.link.as_deref(), &item.title);
        let sentiment = guess_sentiment(&text);
        sqlx::query(
            "INSERT INTO NewsItem (id, source, ticker, headline, summary, sentiment, timestamp, url, category, region, tier, dedupKey) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) \
             ON CONFLICT(dedupKey) DO NOTHING",
        )
        .bind(new_id("news"))
        .bind(&feed.source)
        .bind(&ticker)
        .bind(&item.title)
        .bind(&summary)
        .bind(sentiment)
        .bind(iso_from_ms(timestamp))
        .bind(&item.link)
        .bind(&feed.category)
        .bind(&feed.region)
        .bind(feed.tier)
        .bind(&key)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        created += 1;
    }
    Ok(created)
}

async fn ingest_feed(
    pool: &SqlitePool,
    feed: &FeedMeta,
    universe: &HashSet<String>,
) -> Result<usize, String> {
    let started = Instant::now();
    let result: Result<usize, String> = async {
        let text = fetch_feed_text(&feed.url).await?;
        let parsed = parse_feed_xml(&text);
        let items: Vec<FeedItem> = parsed.into_iter().take(PER_FEED).collect();
        ingest_parsed_items(pool, feed, universe, &items).await
    }
    .await;
    let duration = started.elapsed().as_millis() as i64;
    match &result {
        Ok(_) => record_feed_health(pool, &feed.id, "ok", duration, None).await,
        Err(err) => record_feed_health(pool, &feed.id, "error", duration, Some(err)).await,
    }
    result
}

async fn backfill_tickers(pool: &SqlitePool, universe: &HashSet<String>) -> Result<usize, String> {
    let since = iso_from_ms(now_ms() - 3 * 24 * 60 * 60 * 1000);
    let rows = sqlx::query(
        "SELECT id, headline FROM NewsItem WHERE ticker IS NULL AND timestamp >= ?1 LIMIT 500",
    )
    .bind(&since)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut patched = 0usize;
    for row in &rows {
        use sqlx::Row;
        let id: String = row.try_get("id").unwrap_or_default();
        let headline: String = row.try_get("headline").unwrap_or_default();
        for c in extract_ticker_candidates(&headline) {
            if universe.contains(&c.to_uppercase()) {
                let _ = sqlx::query("UPDATE NewsItem SET ticker = ?1 WHERE id = ?2")
                    .bind(&c)
                    .bind(&id)
                    .execute(pool)
                    .await;
                patched += 1;
                break;
            }
        }
    }
    Ok(patched)
}

async fn post_refresh_news(
    State(state): State<NewsIngestState>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    match trigger_news_ingest(&state.db).await {
        Ok(_) => Json(json!({ "success": true })).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "News refresh failed" })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Row;

    #[test]
    fn parses_rss_and_atom_items() {
        let rss = r#"<?xml version="1.0"?>
        <rss version="2.0"><channel><title>Feed</title>
        <item>
          <title><![CDATA[Apple &amp; markets rally]]></title>
          <link>https://example.com/a?x=1&amp;y=2</link>
          <description>&lt;p&gt;Stocks &lt;b&gt;jump&lt;/b&gt; on earnings&lt;/p&gt;</description>
          <pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate>
        </item>
        <item>
          <title>Second story</title>
          <link>https://example.com/b</link>
          <content:encoded><![CDATA[<p>Body text</p>]]></content:encoded>
        </item>
        </channel></rss>"#;
        let items = parse_feed_xml(rss);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Apple & markets rally");
        assert_eq!(items[0].link.as_deref(), Some("https://example.com/a?x=1&y=2"));
        assert_eq!(
            strip_html(&items[0].content),
            "Stocks jump on earnings"
        );
        assert_eq!(
            parse_feed_date(items[0].date_raw.as_deref().unwrap()),
            Some(1_797_847_200_000) // 2026-12-21T10:00:00Z
        );
        assert_eq!(items[1].title, "Second story");
        assert_eq!(strip_html(&items[1].content), "Body text");

        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <title>Atom title</title>
            <link rel="alternate" href="https://example.com/atom"/>
            <published>2026-12-21T11:30:00Z</published>
            <summary type="html">&lt;p&gt;Atom summary&lt;/p&gt;</summary>
          </entry>
        </feed>"#;
        let items = parse_feed_xml(atom);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Atom title");
        assert_eq!(items[0].link.as_deref(), Some("https://example.com/atom"));
        assert_eq!(strip_html(&items[0].content), "Atom summary");
        assert_eq!(
            parse_feed_date(items[0].date_raw.as_deref().unwrap()),
            Some(1_797_852_600_000) // 2026-12-21T11:30:00Z
        );

        assert_eq!(parse_feed_date("Mon, 21 Dec 2026 12:00:00 +0200"), Some(1_797_847_200_000));
        assert_eq!(parse_feed_date("2026-12-21"), Some(1_797_811_200_000));
    }

    #[test]
    fn sentiment_matches_ts_rules() {
        assert_eq!(guess_sentiment("Stocks surge to record high"), "bullish");
        assert_eq!(guess_sentiment("Shares crash on fraud probe"), "bearish");
        assert_eq!(guess_sentiment("Company reports results"), "neutral");
        assert_eq!(guess_sentiment("Not up despite strong demand"), "neutral");
        assert_eq!(guess_sentiment("Shares rise despite weak guidance"), "neutral");
    }

    #[test]
    fn ticker_candidates_scan_symbols_and_company_names() {
        let c = extract_ticker_candidates("NVDA and AAPL rally while Apple leads");
        assert!(c.contains(&"NVDA".to_string()));
        assert!(c.contains(&"AAPL".to_string()));
        assert!(c.contains(&"AAPL".to_string()));
        // Company mapping adds AAPL; stop words like US/AI are excluded.
        let stop = extract_ticker_candidates("US AI CEO says Q1 GDP");
        assert!(stop.is_empty());
        // Word boundaries: "metal" must not match "meta".
        let metal = extract_ticker_candidates("Metal prices rise");
        assert!(!metal.contains(&"META".to_string()));
        let key1 = dedup_key(Some("https://example.com/X"), "Headline");
        let key2 = dedup_key(Some("https://example.com/x"), "Other");
        assert_eq!(key1, key2);
        assert_eq!(key1.len(), 64);
        assert_ne!(
            dedup_key(None, "Headline"),
            dedup_key(None, "Other headline")
        );
    }

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-news-ingest-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT, isActive INTEGER DEFAULT 1)",
            "CREATE TABLE NewsItem (id TEXT PRIMARY KEY, source TEXT, ticker TEXT, headline TEXT, summary TEXT, sentiment TEXT, timestamp TEXT, url TEXT, category TEXT, region TEXT, tier INTEGER, dedupKey TEXT UNIQUE)",
            "CREATE TABLE CronJob (id TEXT PRIMARY KEY, type TEXT UNIQUE, intervalMinutes INTEGER DEFAULT 15, lastRunAt TEXT, nextRunAt TEXT, enabled INTEGER DEFAULT 1)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn ingest_items_upserts_stably_and_health_tracks_failures() {
        let (db, path) = setup_db().await;
        let pool = db.pool();
        sqlx::query("INSERT INTO Asset (id, symbol, isActive) VALUES ('a1','AAPL',1),('a2','NVDA',1)")
            .execute(pool)
            .await
            .unwrap();
        let universe: HashSet<String> = ["AAPL", "NVDA"]
            .into_iter()
            .map(str::to_string)
            .collect();
        let feed = FeedMeta {
            id: "wire".into(),
            url: "https://example.com/feed".into(),
            source: "Wire".into(),
            category: "MARKETS".into(),
            region: "US".into(),
            tier: Some(1),
        };
        let items = vec![
            FeedItem {
                title: "Apple shares surge on record high".into(),
                link: Some("https://example.com/1".into()),
                content: "<p>Apple beats estimates</p>".into(),
                date_raw: Some(iso_from_ms(now_ms())),
            },
            FeedItem {
                title: "Macro wrap".into(),
                link: Some("https://example.com/2".into()),
                content: "No ticker here".into(),
                date_raw: None,
            },
        ];
        let created = ingest_parsed_items(pool, &feed, &universe, &items)
            .await
            .unwrap();
        assert_eq!(created, 2);
        // Re-ingest identical items: no duplicates, count still reports 2.
        let again = ingest_parsed_items(pool, &feed, &universe, &items)
            .await
            .unwrap();
        assert_eq!(again, 2);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM NewsItem")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(count, 2);
        let row = sqlx::query("SELECT ticker, sentiment, summary, source, category, region, tier FROM NewsItem WHERE url = 'https://example.com/1'")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(row.try_get::<String, _>("ticker").unwrap(), "AAPL");
        assert_eq!(row.try_get::<String, _>("sentiment").unwrap(), "bullish");
        assert_eq!(row.try_get::<String, _>("summary").unwrap(), "Apple beats estimates");
        assert_eq!(row.try_get::<String, _>("source").unwrap(), "Wire");
        assert_eq!(row.try_get::<i64, _>("tier").unwrap(), 1);

        // Backfill fills a ticker on a recent untagged item.
        sqlx::query("INSERT INTO NewsItem (id, source, ticker, headline, summary, sentiment, timestamp, dedupKey) VALUES ('n9','Wire',NULL,'NVDA jumps','','neutral',?1,'k9')")
            .bind(iso_from_ms(now_ms()))
            .execute(pool)
            .await
            .unwrap();
        let patched = backfill_tickers(pool, &universe).await.unwrap();
        assert_eq!(patched, 1);
        let ticker: Option<String> =
            sqlx::query_scalar("SELECT ticker FROM NewsItem WHERE id = 'n9'")
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(ticker.as_deref(), Some("NVDA"));

        // Feed health accumulation.
        record_feed_health(pool, "wire", "ok", 120, None).await;
        record_feed_health(pool, "wire", "error", 300, Some("boom")).await;
        record_feed_health(pool, "wire", "error", 250, Some("boom2")).await;
        let health = read_feed_health(pool).await;
        let wire = health.get("wire").unwrap();
        assert_eq!(wire["status"], "error");
        assert_eq!(wire["consecutiveFails"], 2);
        assert_eq!(wire["lastError"], "boom2");
        assert_eq!(wire["durationMs"], 250);
        assert!(wire.get("lastOkAt").is_some());

        // Trigger is disabled-safe when news-rss is switched off.
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('data_source_prefs_v1', '{\"sources\":{\"news-rss\":false}}')")
            .execute(pool)
            .await
            .unwrap();
        let summary = trigger_news_ingest(&db).await.unwrap();
        assert_eq!(summary.feeds, 0);
        assert_eq!(summary.created, 0);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
