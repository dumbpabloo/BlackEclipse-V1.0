//! Native `GET /api/news` — JDDS-backed news feed with search operators,
//! watchlist filters, story clustering, deterministic importance scoring and
//! the tier-weighted 24h market pulse.
//!
//! Mirrors `src/app/api/news/route.ts`, `src/lib/news/importance.ts`,
//! `src/lib/news/cluster.ts` and the `news-rss` data-source preference check.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::econ_calendar::fetch_economic_calendar;
use crate::journal::iso_z;
use crate::journal_trades::{iso_from_ms, parse_ms};

const SOURCE_PREFS_KEY: &str = "data_source_prefs_v1";
const ALERTS_CAL_CACHE_MS: i64 = 10 * 60 * 1000;

#[derive(Clone)]
struct NewsFeedState {
    db: JddsDb,
    root: PathBuf,
}

pub fn build_news_feed_router(db: JddsDb, root: PathBuf) -> Router {
    Router::new()
        .route("/api/news", get(get_news))
        .route("/api/news/alerts", get(get_news_alerts))
        .with_state(NewsFeedState { db, root })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Mirrors `isDataSourceEnabled(id)`: absent prefs keep legacy behavior (on);
/// only an explicit `sources[id] === false` disables the source.
pub(crate) async fn is_data_source_enabled(pool: &SqlitePool, id: &str) -> bool {
    let raw: Option<String> = sqlx::query_scalar("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(SOURCE_PREFS_KEY)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let Some(raw) = raw else {
        return true;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return true;
    };
    let Some(sources) = parsed.get("sources").and_then(Value::as_object) else {
        return true;
    };
    !matches!(sources.get(id), Some(Value::Bool(false)))
}

/* ------------------------------------------------------------ importance */

const TIER_POINTS: [(i64, i64); 4] = [(1, 30), (2, 20), (3, 10), (4, 2)];

const HIGH_IMPACT_CATEGORIES: [&str; 9] = [
    "CENTRAL BANKS",
    "INFLATION",
    "JOBS",
    "ECONOMIC",
    "GEOPOLITICS",
    "WAR",
    "TRADE",
    "REGULATORY",
    "ENERGY",
];

const MARKET_CATEGORIES: [&str; 7] = [
    "MARKETS",
    "STOCKS",
    "BONDS",
    "FOREX",
    "CRYPTO",
    "COMMODITIES",
    "DEFENSE",
];

const MACRO_KEYWORDS: [&str; 24] = [
    "rate decision",
    "rate hike",
    "rate cut",
    "interest rate",
    "fomc",
    "central bank",
    "ecb",
    "boj",
    "boe",
    "fed ",
    "cpi",
    "inflation",
    "nonfarm",
    "non-farm",
    "payroll",
    "unemployment",
    "gdp",
    "recession",
    "monetary policy",
    "quantitative",
    "stimulus",
    "austerity",
    "debt ceiling",
    "rate decision",
];

const CORPORATE_KEYWORDS: [&str; 23] = [
    "earnings",
    "guidance",
    "profit warning",
    "bankruptcy",
    "default",
    "halted",
    "halt",
    "suspended",
    "delisted",
    "merger",
    "acquisition",
    "buyout",
    "takeover",
    "ipo",
    "dividend",
    "buyback",
    "fraud",
    "investigation",
    "recall",
    "resign",
    "ceo",
    "restatement",
    "short seller",
];

const GEOPOLITICAL_KEYWORDS: [&str; 17] = [
    "sanctions",
    "sanction",
    "tariff",
    "embargo",
    "war",
    "invasion",
    "airstrike",
    "air strike",
    "ceasefire",
    "opec",
    "shipping",
    "blockade",
    "cyberattack",
    "nationalize",
    "coup",
    "martial law",
    "sanctions",
];

const SHOCK_KEYWORDS: [&str; 11] = [
    "crash",
    "plunge",
    "selloff",
    "sell-off",
    "circuit breaker",
    "meltdown",
    "record high",
    "record low",
    "flash crash",
    "contagion",
    "bailout",
];

const ANALYSIS_PREFIXES: [&str; 16] = [
    "why", "what", "how", "when", "where", "who", "here's", "here’s", "explained",
    "analysis", "opinion", "preview", "recap", "outlook", "stocks to", "things to",
];

const TICKER_ALIASES: [(&str, &str); 19] = [
    ("NVDA", "nvidia"),
    ("AAPL", "apple"),
    ("MSFT", "microsoft"),
    ("TSLA", "tesla"),
    ("AMZN", "amazon"),
    ("GOOGL", "google"),
    ("META", "meta"),
    ("NFLX", "netflix"),
    ("AMD", "amd"),
    ("INTC", "intel"),
    ("ORCL", "oracle"),
    ("AVGO", "broadcom"),
    ("COIN", "coinbase"),
    ("PLTR", "palantir"),
    ("HOOD", "robinhood"),
    ("SPY", "s&p"),
    ("QQQ", "nasdaq"),
    ("BTC", "bitcoin"),
    ("ETH", "ethereum"),
];

fn includes_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| haystack.contains(n))
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn contains_word(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let hay: Vec<char> = haystack.chars().collect();
    let ndl: Vec<char> = needle.chars().collect();
    if ndl.len() > hay.len() {
        return false;
    }
    for start in 0..=hay.len() - ndl.len() {
        if hay[start..start + ndl.len()] == ndl[..] {
            let before_ok = start == 0 || !is_word_char(hay[start - 1]);
            let after_ok = start + ndl.len() == hay.len() || !is_word_char(hay[start + ndl.len()]);
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

fn mentions_symbol(symbol: &str, text_upper: &str, text_lower: &str) -> bool {
    if symbol.is_empty() {
        return false;
    }
    if let Some((_, alias)) = TICKER_ALIASES.iter().find(|(s, _)| *s == symbol) {
        if text_lower.contains(alias) {
            return true;
        }
    }
    let token: String = symbol
        .chars()
        .filter(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    if token.is_empty() {
        return false;
    }
    contains_word(text_upper, &token)
}

fn is_analysis_headline(headline: &str) -> bool {
    let t = headline.trim();
    for prefix in ANALYSIS_PREFIXES {
        if let Some(head) = t.get(..prefix.len()) {
            if head.eq_ignore_ascii_case(prefix) {
                return true;
            }
        }
    }
    // Numeric listicle prefixes: `3 `, `5 `, `7 `, `10 `.
    for num in ["3 ", "5 ", "7 ", "10 "] {
        if t.starts_with(num) {
            return true;
        }
    }
    false
}

struct ImportanceInput {
    headline: String,
    summary: Option<String>,
    tier: Option<i64>,
    category: Option<String>,
    ticker: Option<String>,
    sentiment: Option<String>,
    timestamp_ms: Option<i64>,
    source_count: Option<i64>,
}

struct ImportanceResult {
    score: i64,
    level: &'static str,
    reasons: Vec<String>,
    affected: Vec<String>,
    is_breaking: bool,
    confidence: &'static str,
    direction: &'static str,
    horizon: &'static str,
    invalidates: Vec<String>,
}

fn score_news_importance(
    item: &ImportanceInput,
    now: i64,
    watchlist: &[String],
    portfolio: &[String],
) -> ImportanceResult {
    let mut reasons: Vec<String> = Vec::new();
    let mut affected: Vec<String> = Vec::new();
    let watch_set: Vec<String> = dedupe_upper(watchlist);
    let portfolio_set: Vec<String> = dedupe_upper(portfolio);
    let mut score = 0i64;

    let tier = item.tier.unwrap_or(3);
    let tier_points = TIER_POINTS
        .iter()
        .find(|(t, _)| *t == tier)
        .map(|(_, p)| *p)
        .unwrap_or(8);
    score += tier_points;
    if tier == 1 {
        reasons.push("Tier-1 wire".to_string());
    } else if tier == 2 {
        reasons.push("Tier-2 outlet".to_string());
    }

    let sources = item.source_count.unwrap_or(1).max(1);
    if sources >= 4 {
        score += 18;
        reasons.push(format!("{sources} sources"));
    } else if sources == 3 {
        score += 12;
        reasons.push("3 sources".to_string());
    } else if sources == 2 {
        score += 7;
        reasons.push("2 sources".to_string());
    }

    let age_ts = item.timestamp_ms.unwrap_or(0);
    let age = if item.timestamp_ms.is_some() {
        ((now - age_ts) as f64 / 60_000.0).max(0.0)
    } else {
        0.0
    };
    if age <= 15.0 {
        score += 22;
        reasons.push("just in".to_string());
    } else if age <= 60.0 {
        score += 16;
        reasons.push("fresh".to_string());
    } else if age <= 180.0 {
        score += 10;
    } else if age <= 720.0 {
        score += 5;
    } else if age <= 1440.0 {
        score += 2;
    }

    let category = item.category.clone().unwrap_or_default().to_uppercase();
    if HIGH_IMPACT_CATEGORIES.contains(&category.as_str()) {
        score += 16;
        reasons.push(category.to_lowercase());
    } else if MARKET_CATEGORIES.contains(&category.as_str()) {
        score += 9;
    } else if !category.is_empty() {
        score += 3;
    }

    let text = format!(
        "{} {}",
        item.headline,
        item.summary.clone().unwrap_or_default()
    )
    .to_lowercase();
    let mut keyword_points = 0i64;
    let has_macro = includes_any(&text, &MACRO_KEYWORDS);
    if has_macro {
        keyword_points += 14;
        reasons.push("macro release".to_string());
    }
    let has_geo = includes_any(&text, &GEOPOLITICAL_KEYWORDS);
    if has_geo {
        keyword_points += 14;
        reasons.push("geopolitical risk".to_string());
    }
    let has_corporate = includes_any(&text, &CORPORATE_KEYWORDS);
    if has_corporate {
        keyword_points += 10;
        reasons.push("corporate event".to_string());
    }
    let has_shock = includes_any(&text, &SHOCK_KEYWORDS);
    if has_shock {
        keyword_points += 10;
        reasons.push("market shock".to_string());
    }
    score += keyword_points.min(20);

    let text_upper = text.to_uppercase();
    let item_ticker = item
        .ticker
        .clone()
        .filter(|t| !t.is_empty())
        .map(|t| t.to_uppercase());
    let portfolio_hits: Vec<String> = portfolio_set
        .iter()
        .filter(|s| {
            item_ticker.as_deref() == Some(s.as_str())
                || mentions_symbol(s, &text_upper, &text)
        })
        .cloned()
        .collect();
    let watchlist_hits: Vec<String> = watch_set
        .iter()
        .filter(|s| {
            item_ticker.as_deref() == Some(s.as_str())
                || mentions_symbol(s, &text_upper, &text)
        })
        .cloned()
        .collect();

    let mut relevance: Vec<String> = Vec::new();
    if let Some(t) = &item_ticker {
        relevance.push(t.clone());
    }
    for s in &portfolio_hits {
        if !relevance.contains(s) {
            relevance.push(s.clone());
        }
    }
    for s in &watchlist_hits {
        if !relevance.contains(s) {
            relevance.push(s.clone());
        }
    }
    affected.extend(relevance.iter().cloned());

    if !portfolio_hits.is_empty() {
        score += 18;
        reasons.push(format!("affects your holding \u{00B7} {}", portfolio_hits[0]));
    } else if !watchlist_hits.is_empty() {
        score += 12;
        reasons.push(format!("on your watchlist \u{00B7} {}", watchlist_hits[0]));
    } else if item_ticker.is_some() {
        score += 8;
    }

    if is_analysis_headline(&item.headline) {
        score -= 12;
        reasons.push("analysis, not a new event".to_string());
    }
    if tier >= 4 && sources <= 1 {
        score -= 8;
        reasons.push("single low-tier source".to_string());
    }
    if age > 24.0 * 60.0 {
        score -= 10;
        reasons.push("stale".to_string());
    }

    let score = score.clamp(0, 100);
    let level = if score >= 75 {
        "critical"
    } else if score >= 55 {
        "high"
    } else if score >= 38 {
        "medium"
    } else {
        "low"
    };
    let is_breaking = age <= 15.0 && score >= 55;
    let confidence = if sources >= 3 || (tier == 1 && sources >= 2) {
        "high"
    } else if sources >= 2 || tier <= 2 {
        "medium"
    } else {
        "low"
    };
    let direction = match item.sentiment.as_deref().unwrap_or("").to_lowercase().as_str() {
        "bullish" => "bullish",
        "bearish" => "bearish",
        _ => "neutral",
    };
    let macro_category = matches!(
        category.as_str(),
        "CENTRAL BANKS" | "INFLATION" | "JOBS" | "ECONOMIC"
    );
    let horizon = if has_macro || macro_category {
        "macro"
    } else if is_breaking || has_corporate {
        "intraday"
    } else {
        "days"
    };
    let mut invalidates: Vec<String> = vec![
        "If the source retracts or materially corrects the story".to_string(),
    ];
    if confidence != "low" {
        invalidates.push("If a second independent wire reports the opposite".to_string());
    }
    if horizon == "macro" {
        invalidates.push("If the print lands near forecast and the move fades".to_string());
    } else if let Some(first) = affected.first() {
        invalidates.push(format!("If {first} reverses after the session opens"));
    }

    ImportanceResult {
        score,
        level,
        reasons,
        affected,
        is_breaking,
        confidence,
        direction,
        horizon,
        invalidates,
    }
}

fn dedupe_upper(values: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for v in values {
        let upper = v.to_uppercase();
        if !out.contains(&upper) {
            out.push(upper);
        }
    }
    out
}

/* ------------------------------------------------------------ clustering */

struct ClusterInput {
    headline: String,
    source: String,
    timestamp_ms: Option<i64>,
}

fn headline_features(headline: &str) -> Vec<String> {
    let mut cleaned = String::new();
    for c in headline.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c.is_whitespace() {
            cleaned.push(c);
        } else {
            cleaned.push(' ');
        }
    }
    cleaned
        .split_whitespace()
        .filter(|w| w.len() > 3)
        .map(str::to_string)
        .collect()
}

fn jaccard(a: &[String], b: &[String]) -> f64 {
    let sa: HashSet<&str> = a.iter().map(String::as_str).collect();
    let sb: HashSet<&str> = b.iter().map(String::as_str).collect();
    if sa.is_empty() || sb.is_empty() {
        return 0.0;
    }
    let inter = sa.iter().filter(|w| sb.contains(*w)).count();
    inter as f64 / (sa.len() + sb.len() - inter) as f64
}

fn cluster_indices(rows: &[ClusterInput]) -> Vec<(usize, i64, Vec<String>)> {
    let feats: Vec<Vec<String>> = rows.iter().map(|r| headline_features(&r.headline)).collect();
    let mut used = vec![false; rows.len()];
    let mut out = Vec::new();
    for i in 0..rows.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut sources: Vec<String> = vec![rows[i].source.clone()];
        let ts_i = rows[i].timestamp_ms;
        for j in i + 1..rows.len() {
            if used[j] {
                continue;
            }
            if let (Some(a), Some(b)) = (ts_i, rows[j].timestamp_ms) {
                if (a - b).abs() > 36 * 3600 * 1000 {
                    continue;
                }
            }
            if jaccard(&feats[i], &feats[j]) >= 0.55 {
                used[j] = true;
                if !sources.contains(&rows[j].source) {
                    sources.push(rows[j].source.clone());
                }
            }
        }
        let count = sources.len() as i64;
        sources.truncate(5);
        out.push((i, count, sources));
    }
    out
}

/* ------------------------------------------------------------ rows + query */

#[derive(Clone)]
struct NewsRow {
    id: String,
    source: String,
    ticker: Option<String>,
    headline: String,
    summary: Option<String>,
    sentiment: String,
    timestamp_ms: Option<i64>,
    timestamp_raw: String,
    url: Option<String>,
    category: Option<String>,
    region: Option<String>,
    tier: Option<i64>,
    source_count: Option<i64>,
    cluster_sources: Option<Vec<String>>,
}

fn row_from_sql(row: &sqlx::sqlite::SqliteRow) -> NewsRow {
    let timestamp_raw: String = row.get("timestamp");
    NewsRow {
        id: row.get("id"),
        source: row.get("source"),
        ticker: row.get("ticker"),
        headline: row.get("headline"),
        summary: row.get("summary"),
        sentiment: row.get("sentiment"),
        timestamp_ms: parse_ms(&timestamp_raw),
        timestamp_raw,
        url: row.get("url"),
        category: row.get("category"),
        region: row.get("region"),
        tier: row.get("tier"),
        source_count: None,
        cluster_sources: None,
    }
}

impl NewsRow {
    fn timestamp_iso(&self) -> String {
        match self.timestamp_ms {
            Some(ms) => iso_from_ms(ms),
            None => iso_z(&self.timestamp_raw),
        }
    }

    fn to_alert_json(&self, importance: &ImportanceResult) -> Value {
        json!({
            "id": self.id,
            "source": self.source,
            "headline": self.headline,
            "summary": self.summary,
            "url": self.url,
            "ticker": self.ticker,
            "category": self.category,
            "region": self.region,
            "tier": self.tier,
            "sentiment": self.sentiment,
            "timestamp": self.timestamp_iso(),
            "sourceCount": self.source_count.unwrap_or(1),
            "clusterSources": self.cluster_sources.clone().unwrap_or_default(),
            "importance": importance.score,
            "alertLevel": importance.level,
            "importanceReasons": importance.reasons,
            "isBreaking": importance.is_breaking,
            "confidence": importance.confidence,
            "direction": importance.direction,
            "horizon": importance.horizon,
            "invalidates": importance.invalidates,
            "affected": importance.affected,
        })
    }

    fn to_json(&self, importance: &ImportanceResult) -> Value {
        let timestamp = self.timestamp_iso();
        let mut obj = Map::new();
        obj.insert("id".into(), json!(self.id));
        obj.insert("source".into(), json!(self.source));
        obj.insert("ticker".into(), json!(self.ticker));
        obj.insert("headline".into(), json!(self.headline));
        obj.insert("summary".into(), json!(self.summary));
        obj.insert("sentiment".into(), json!(self.sentiment));
        obj.insert("timestamp".into(), json!(timestamp));
        obj.insert("url".into(), json!(self.url));
        obj.insert("category".into(), json!(self.category));
        obj.insert("region".into(), json!(self.region));
        obj.insert("tier".into(), json!(self.tier));
        if let Some(count) = self.source_count {
            obj.insert("sourceCount".into(), json!(count));
        }
        if let Some(sources) = &self.cluster_sources {
            obj.insert("clusterSources".into(), json!(sources));
        }
        obj.insert("importance".into(), json!(importance.score));
        obj.insert("alertLevel".into(), json!(importance.level));
        obj.insert("importanceReasons".into(), json!(importance.reasons));
        obj.insert("isBreaking".into(), json!(importance.is_breaking));
        obj.insert("confidence".into(), json!(importance.confidence));
        obj.insert("direction".into(), json!(importance.direction));
        obj.insert("horizon".into(), json!(importance.horizon));
        obj.insert("invalidates".into(), json!(importance.invalidates));
        obj.insert("affected".into(), json!(importance.affected));
        Value::Object(obj)
    }

    fn importance_input(&self) -> ImportanceInput {
        ImportanceInput {
            headline: self.headline.clone(),
            summary: self.summary.clone(),
            tier: self.tier,
            category: self.category.clone(),
            ticker: self.ticker.clone(),
            sentiment: Some(self.sentiment.clone()),
            timestamp_ms: self.timestamp_ms,
            source_count: self.source_count,
        }
    }
}

enum OrCond {
    TickerIn(Vec<String>),
    HeadlineContains(String),
    SummaryContains(String),
}

struct NewsFilter {
    category: Option<String>,
    region: Option<String>,
    tier: Option<i64>,
    sentiment: Option<String>,
    ticker: Option<String>,
    or_group: Option<Vec<OrCond>>,
}

fn build_where(filter: &NewsFilter) -> (String, Vec<String>) {
    let mut clauses: Vec<String> = Vec::new();
    let mut binds: Vec<String> = Vec::new();
    if let Some(category) = &filter.category {
        clauses.push("category = ?".to_string());
        binds.push(category.clone());
    }
    if let Some(region) = &filter.region {
        clauses.push("region = ?".to_string());
        binds.push(region.clone());
    }
    if let Some(tier) = filter.tier {
        clauses.push("tier = ?".to_string());
        binds.push(tier.to_string());
    }
    if let Some(sentiment) = &filter.sentiment {
        clauses.push("sentiment = ?".to_string());
        binds.push(sentiment.clone());
    }
    if let Some(ticker) = &filter.ticker {
        clauses.push("ticker = ?".to_string());
        binds.push(ticker.clone());
    }
    if let Some(group) = &filter.or_group {
        let mut parts: Vec<String> = Vec::new();
        for cond in group {
            match cond {
                OrCond::TickerIn(list) => {
                    if !list.is_empty() {
                        let placeholders = vec!["?"; list.len()].join(",");
                        parts.push(format!("ticker IN ({placeholders})"));
                        for item in list {
                            binds.push(item.clone());
                        }
                    }
                }
                OrCond::HeadlineContains(q) => {
                    parts.push("headline LIKE ?".to_string());
                    binds.push(format!("%{q}%"));
                }
                OrCond::SummaryContains(q) => {
                    parts.push("summary LIKE ?".to_string());
                    binds.push(format!("%{q}%"));
                }
            }
        }
        if !parts.is_empty() {
            clauses.push(format!("({})", parts.join(" OR ")));
        }
    }
    if clauses.is_empty() {
        ("1=1".to_string(), binds)
    } else {
        (clauses.join(" AND "), binds)
    }
}

async fn count_news(pool: &SqlitePool, filter: &NewsFilter) -> Result<i64, sqlx::Error> {
    let (where_sql, binds) = build_where(filter);
    let sql = format!("SELECT COUNT(*) FROM NewsItem WHERE {where_sql}");
    let mut query = sqlx::query_scalar::<_, i64>(&sql);
    for value in &binds {
        query = query.bind(value.as_str());
    }
    query.fetch_one(pool).await
}

const NEWS_COLUMNS: &str = "id, source, ticker, headline, summary, sentiment, timestamp, url, category, region, tier";

async fn fetch_news_rows(
    pool: &SqlitePool,
    filter: &NewsFilter,
    sort_asc: bool,
    skip: i64,
    take: i64,
) -> Result<Vec<NewsRow>, sqlx::Error> {
    let (where_sql, binds) = build_where(filter);
    let order = if sort_asc { "ASC" } else { "DESC" };
    let mut sql_binds = binds.clone();
    sql_binds.push(take.to_string());
    sql_binds.push(skip.to_string());
    let sql = format!(
        "SELECT {NEWS_COLUMNS} FROM NewsItem WHERE {where_sql} ORDER BY timestamp {order} LIMIT ? OFFSET ?"
    );
    let mut query = sqlx::query(&sql);
    for value in &sql_binds {
        query = query.bind(value.as_str());
    }
    let rows = query.fetch_all(pool).await?;
    Ok(rows.iter().map(row_from_sql).collect())
}

fn pulse_threshold(now: i64) -> String {
    let iso = iso_from_ms(now - 24 * 60 * 60 * 1000);
    format!("{}+00:00", iso.trim_end_matches('Z'))
}

async fn load_pulse(pool: &SqlitePool, now: i64) -> Result<(Map<String, Value>, f64), sqlx::Error> {
    let threshold = pulse_threshold(now);
    let pulse_rows = sqlx::query(
        "SELECT sentiment, COUNT(*) as c FROM NewsItem WHERE timestamp >= ? GROUP BY sentiment",
    )
    .bind(&threshold)
    .fetch_all(pool)
    .await?;
    let mut pulse = Map::new();
    for row in pulse_rows {
        let sentiment: String = row.get("sentiment");
        let count: i64 = row.get("c");
        pulse.insert(sentiment, json!(count));
    }

    let tier_rows = sqlx::query(
        "SELECT sentiment, tier, COUNT(*) as c FROM NewsItem WHERE timestamp >= ? GROUP BY sentiment, tier",
    )
    .bind(&threshold)
    .fetch_all(pool)
    .await?;
    let mut w_bull = 0.0f64;
    let mut w_bear = 0.0f64;
    for row in tier_rows {
        let sentiment: String = row.get("sentiment");
        let tier: Option<i64> = row.get("tier");
        let count: i64 = row.get("c");
        let weight = match tier.unwrap_or(3) {
            1 => 4.0,
            2 => 2.5,
            3 => 1.5,
            4 => 1.0,
            _ => 1.5,
        };
        if sentiment == "bullish" {
            w_bull += count as f64 * weight;
        } else if sentiment == "bearish" {
            w_bear += count as f64 * weight;
        }
    }
    let total = w_bull + w_bear;
    let score = if total > 0.0 {
        (w_bull - w_bear) / total
    } else {
        0.0
    };
    let rounded = (score * 1000.0).round() / 1000.0;
    Ok((pulse, rounded))
}

/* ------------------------------------------------------------ route */

fn js_parse_int(raw: &str) -> Option<i64> {
    let trimmed = raw.trim_start();
    if trimmed.is_empty() {
        return None;
    }
    let (sign, rest) = match trimmed.as_bytes()[0] {
        b'-' => (-1i64, &trimmed[1..]),
        b'+' => (1i64, &trimmed[1..]),
        _ => (1i64, trimmed),
    };
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let value: i64 = digits.parse().ok()?;
    Some(sign * value)
}

fn parse_paging(raw: Option<&String>, default: i64) -> i64 {
    let value = raw
        .map(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    if value.is_empty() {
        return default;
    }
    js_parse_int(value).unwrap_or(default)
}

async fn get_news(
    State(state): State<NewsFeedState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    if !is_data_source_enabled(pool, "news-rss").await {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": "News feeds are disabled in setup. Enable News headlines to see them."
            })),
        )
            .into_response();
    }
    let now = now_ms();
    let page = parse_paging(query.get("page"), 1).max(1);
    let limit = parse_paging(query.get("limit"), 10).clamp(1, 200);
    let category = query
        .get("category")
        .filter(|s| !s.is_empty())
        .cloned();
    let region = query.get("region").filter(|s| !s.is_empty()).cloned();
    let tier_param = query.get("tier").cloned().unwrap_or_default();
    let tier = if tier_param.is_empty() {
        None
    } else {
        js_parse_int(&tier_param)
    };
    let sentiment = query
        .get("sentiment")
        .filter(|s| !s.is_empty())
        .cloned();
    let ticker = query.get("ticker").filter(|s| !s.is_empty()).cloned();
    let cluster = query.get("cluster").map(|s| s != "0").unwrap_or(true);
    let raw_q = query
        .get("q")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let sort_param = query.get("sort").map(|s| s.as_str()).unwrap_or("");
    let sort_asc = sort_param == "oldest";
    let importance_mode = sort_param == "importance";
    let min_importance_raw = parse_paging(query.get("minImportance"), 0);
    let min_importance = min_importance_raw.clamp(0, 100);
    let parse_list = |value: Option<&String>, cap: usize| -> Vec<String> {
        value
            .map(|s| s.split(','))
            .into_iter()
            .flatten()
            .map(|t| t.trim().to_uppercase())
            .filter(|t| !t.is_empty())
            .take(cap)
            .collect()
    };
    let watchlist = parse_list(query.get("tickers"), 100);
    let portfolio = parse_list(query.get("portfolio"), 200);

    // Search operators: ticker:NVDA sentiment:bearish category:CRYPTO
    let mut tokens: Vec<String> = Vec::new();
    let mut op_ticker = ticker.clone();
    let mut op_sentiment = sentiment.clone();
    let mut op_category = category.clone();
    for raw_tok in raw_q.split_whitespace().filter(|t| !t.is_empty()) {
        if let Some((key, val)) = raw_tok.split_once(':') {
            if !val.is_empty()
                && (key.eq_ignore_ascii_case("ticker")
                    || key.eq_ignore_ascii_case("sentiment")
                    || key.eq_ignore_ascii_case("category"))
            {
                let key_lower = key.to_ascii_lowercase();
                if key_lower == "ticker" {
                    op_ticker = Some(val.to_uppercase());
                } else if key_lower == "sentiment" {
                    op_sentiment = Some(val.to_lowercase());
                } else if key_lower == "category" {
                    op_category = Some(val.to_uppercase());
                }
                continue;
            }
        }
        tokens.push(raw_tok.to_string());
    }
    let q = tokens.join(" ").to_lowercase().trim().to_string();

    let name_map: [(&str, &str); 15] = [
        ("AAPL", "apple"),
        ("MSFT", "microsoft"),
        ("NVDA", "nvidia"),
        ("TSLA", "tesla"),
        ("AMZN", "amazon"),
        ("GOOGL", "google"),
        ("META", "meta"),
        ("NFLX", "netflix"),
        ("INTC", "intel"),
        ("AMD", "amd"),
        ("ORCL", "oracle"),
        ("AVGO", "broadcom"),
        ("COIN", "coinbase"),
        ("PLTR", "palantir"),
        ("HOOD", "robinhood"),
    ];

    let mut or_group: Option<Vec<OrCond>> = None;
    if !watchlist.is_empty() {
        let mut ors = vec![OrCond::TickerIn(watchlist.clone())];
        for t in &watchlist {
            if let Some((_, name)) = name_map.iter().find(|(sym, _)| sym == t) {
                ors.push(OrCond::HeadlineContains((*name).to_string()));
            }
        }
        or_group = Some(ors);
    }
    if !q.is_empty() {
        or_group = Some(vec![
            OrCond::HeadlineContains(q.clone()),
            OrCond::SummaryContains(q.clone()),
        ]);
    }

    let filter = NewsFilter {
        category: op_category.filter(|s| !s.is_empty()),
        region: region.filter(|s| !s.is_empty()),
        tier,
        sentiment: op_sentiment.filter(|s| !s.is_empty()),
        ticker: op_ticker
            .filter(|s| !s.is_empty())
            .map(|t| t.to_uppercase()),
        or_group,
    };

    let query_news = || async {
        let raw_total = count_news(pool, &filter).await?;
        let take_rows = if importance_mode {
            400
        } else if cluster {
            600
        } else {
            limit
        };
        let skip = if importance_mode || cluster {
            0
        } else {
            (page - 1) * limit
        };
        let mut rows =
            fetch_news_rows(pool, &filter, sort_asc, skip, take_rows).await?;
        let (pulse, news_score) = load_pulse(pool, now).await?;

        let mut clustered: Vec<NewsRow> = Vec::new();
        if cluster {
            let inputs: Vec<ClusterInput> = rows
                .iter()
                .map(|r| ClusterInput {
                    headline: r.headline.clone(),
                    source: r.source.clone(),
                    timestamp_ms: r.timestamp_ms,
                })
                .collect();
            for (idx, count, sources) in cluster_indices(&inputs) {
                let mut row = rows[idx].clone();
                row.source_count = Some(count);
                row.cluster_sources = Some(sources);
                clustered.push(row);
            }
        } else {
            clustered = rows.clone();
        }
        rows = clustered;

        if importance_mode {
            let mut scored: Vec<(NewsRow, ImportanceResult)> = rows
                .into_iter()
                .map(|r| {
                    let imp = score_news_importance(&r.importance_input(), now, &watchlist, &portfolio);
                    (r, imp)
                })
                .filter(|(_, imp)| imp.score >= min_importance)
                .collect();
            scored.sort_by(|a, b| {
                b.1.score
                    .cmp(&a.1.score)
                    .then_with(|| {
                        b.0.timestamp_ms
                            .unwrap_or(0)
                            .cmp(&a.0.timestamp_ms.unwrap_or(0))
                    })
            });
            let total = scored.len() as i64;
            let start = ((page - 1) * limit).max(0) as usize;
            let page_items: Vec<(NewsRow, ImportanceResult)> = scored
                .into_iter()
                .skip(start)
                .take(limit as usize)
                .collect();
            let out: Vec<Value> = page_items
                .iter()
                .map(|(row, imp)| row.to_json(imp))
                .collect();
            Ok::<_, sqlx::Error>((out, total, pulse, news_score))
        } else {
            let (total, page_rows): (i64, Vec<NewsRow>) = if cluster {
                let total = rows.len() as i64;
                let start = ((page - 1) * limit).max(0) as usize;
                (total, rows.into_iter().skip(start).take(limit as usize).collect())
            } else {
                (raw_total, rows)
            };
            let out: Vec<Value> = page_rows
                .iter()
                .map(|row| {
                    let imp = score_news_importance(&row.importance_input(), now, &watchlist, &portfolio);
                    row.to_json(&imp)
                })
                .collect();
            Ok((out, total, pulse, news_score))
        }
    };

    match query_news().await {
        Ok((news, total, pulse, news_score)) => {
            let last_ingest: Option<String> = sqlx::query_scalar(
                "SELECT lastRunAt FROM CronJob WHERE type = 'news_refresh' LIMIT 1",
            )
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();
            let last_ingest_at = match last_ingest {
                Some(raw) if !raw.is_empty() => json!(iso_z(&raw)),
                _ => Value::Null,
            };
            let total_pages = ((total as f64) / (limit as f64)).ceil() as i64;
            Json(json!({
                "news": news,
                "source": "jdds",
                "lastIngestAt": last_ingest_at,
                "pulse": pulse,
                "newsScore": news_score,
                "pagination": {
                    "page": page,
                    "limit": limit,
                    "total": total,
                    "totalPages": total_pages,
                },
            }))
            .into_response()
        }
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "news": [],
                "source": "error",
                "pulse": {},
                "error": "Could not read the news database.",
                "pagination": { "page": page, "limit": limit, "total": 0, "totalPages": 0 },
            })),
        )
            .into_response(),
    }
}

/* ------------------------------------------------------------ high-alert band */

fn iso_plus_offset(ms: i64) -> String {
    let iso = iso_from_ms(ms);
    format!("{}+00:00", iso.trim_end_matches('Z'))
}

fn alerts_calendar_cache() -> &'static Mutex<Option<(i64, Vec<Value>, String)>> {
    static CACHE: Mutex<Option<(i64, Vec<Value>, String)>> = Mutex::new(None);
    &CACHE
}

async fn get_alerts_calendar(root: &Path, now: i64) -> (Vec<Value>, String) {
    {
        let guard = alerts_calendar_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some((at, events, source)) = guard.clone() {
            if now - at < ALERTS_CAL_CACHE_MS {
                return (events, source);
            }
        }
    }
    let data = fetch_economic_calendar(root).await;
    let events = data
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let source = data
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("unavailable")
        .to_string();
    let mut guard = alerts_calendar_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    // If the fresh fetch failed completely and we still have cached events,
    // keep serving those (honest: source stays cached/unavailable).
    if events.is_empty() {
        if let Some((_, prev_events, prev_source)) = guard.as_ref() {
            if !prev_events.is_empty() {
                return (prev_events.clone(), prev_source.clone());
            }
        }
    }
    *guard = Some((now, events.clone(), source.clone()));
    (events, source)
}

fn upcoming_events(events: &[Value], now: i64) -> Vec<Value> {
    let horizon_ms = 6 * 60 * 60 * 1000i64;
    let mut upcoming: Vec<(i64, Value)> = Vec::new();
    for event in events {
        if event.get("importance").and_then(Value::as_str) != Some("high") {
            continue;
        }
        let Some(date) = event.get("date").and_then(Value::as_str) else {
            continue;
        };
        let Some(ts) = parse_ms(date) else {
            continue;
        };
        if ts > now && ts - now <= horizon_ms {
            let minutes = (((ts - now) as f64) / 60_000.0).round().max(1.0) as i64;
            upcoming.push((
                ts,
                json!({
                    "id": event.get("id").cloned().unwrap_or(Value::Null),
                    "title": event.get("title").cloned().unwrap_or(Value::Null),
                    "country": event.get("country").cloned().unwrap_or(Value::Null),
                    "date": event.get("date").cloned().unwrap_or(Value::Null),
                    "minutesUntil": minutes,
                    "importance": event.get("importance").cloned().unwrap_or(Value::Null),
                    "forecast": event.get("forecast").cloned().unwrap_or(Value::Null),
                    "previous": event.get("previous").cloned().unwrap_or(Value::Null),
                }),
            ));
        }
    }
    upcoming.sort_by_key(|(ts, _)| *ts);
    upcoming.truncate(3);
    upcoming.into_iter().map(|(_, e)| e).collect()
}

fn shape_alerts(
    rows: Vec<NewsRow>,
    watchlist: &[String],
    portfolio: &[String],
    min_score: i64,
    limit: i64,
    now: i64,
) -> Vec<Value> {
    let inputs: Vec<ClusterInput> = rows
        .iter()
        .map(|r| ClusterInput {
            headline: r.headline.clone(),
            source: r.source.clone(),
            timestamp_ms: r.timestamp_ms,
        })
        .collect();
    let mut clustered: Vec<NewsRow> = Vec::new();
    for (idx, count, sources) in cluster_indices(&inputs) {
        let mut row = rows[idx].clone();
        row.source_count = Some(count);
        row.cluster_sources = Some(sources);
        clustered.push(row);
    }
    let mut scored: Vec<(i64, i64, Value)> = Vec::new();
    for row in clustered {
        let imp = score_news_importance(&row.importance_input(), now, watchlist, portfolio);
        if imp.score >= min_score && matches!(imp.level, "high" | "critical") {
            let ts = row.timestamp_ms.unwrap_or(0);
            scored.push((imp.score, ts, row.to_alert_json(&imp)));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    scored
        .into_iter()
        .take(limit.max(0) as usize)
        .map(|(_, _, value)| value)
        .collect()
}

async fn get_news_alerts(
    State(state): State<NewsFeedState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let now = now_ms();
    let limit = parse_paging(query.get("limit"), 5).clamp(1, 10);
    let min_score = parse_paging(query.get("minScore"), 55).clamp(0, 100);
    let hours = parse_paging(query.get("hours"), 24).clamp(1, 72);
    let parse_list = |value: Option<&String>, cap: usize| -> Vec<String> {
        value
            .map(|s| s.split(','))
            .into_iter()
            .flatten()
            .map(|t| t.trim().to_uppercase())
            .filter(|t| !t.is_empty())
            .take(cap)
            .collect()
    };
    let watchlist = parse_list(query.get("tickers"), 100);
    let portfolio = parse_list(query.get("portfolio"), 200);
    let pool = state.db.pool();
    let threshold = iso_plus_offset(now - hours * 60 * 60 * 1000);
    let sql = format!(
        "SELECT {NEWS_COLUMNS} FROM NewsItem WHERE timestamp >= ? ORDER BY timestamp DESC LIMIT 600"
    );
    let rows_res = sqlx::query(&sql).bind(&threshold).fetch_all(pool);
    let cal_root = state.root.clone();
    let calendar_fut = async move { get_alerts_calendar(&cal_root, now).await };
    let job_fut = sqlx::query_scalar::<_, String>(
        "SELECT lastRunAt FROM CronJob WHERE type = 'news_refresh' LIMIT 1",
    )
    .fetch_optional(pool);
    let (rows_res, (calendar_events, calendar_source), job_res) =
        tokio::join!(rows_res, calendar_fut, job_fut);
    match rows_res {
        Ok(raw_rows) => {
            let rows: Vec<NewsRow> = raw_rows.iter().map(row_from_sql).collect();
            let alerts = shape_alerts(rows, &watchlist, &portfolio, min_score, limit, now);
            let upcoming = if calendar_source == "unavailable" {
                Vec::new()
            } else {
                upcoming_events(&calendar_events, now)
            };
            let last_ingest = match job_res.ok().flatten() {
                Some(raw) if !raw.is_empty() => json!(iso_z(&raw)),
                _ => Value::Null,
            };
            Json(json!({
                "alerts": alerts,
                "upcoming": upcoming,
                "calendarSource": calendar_source,
                "threshold": min_score,
                "lookbackHours": hours,
                "lastIngestAt": last_ingest,
                "generatedAt": iso_from_ms(now),
                "source": "jdds",
            }))
            .into_response()
        }
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "alerts": [],
                "upcoming": [],
                "source": "error",
                "error": "Could not scan the news database.",
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(headline: &str, tier: Option<i64>, sentiment: &str, ticker: Option<&str>) -> ImportanceInput {
        ImportanceInput {
            headline: headline.to_string(),
            summary: Some(String::new()),
            tier,
            category: Some("MARKETS".to_string()),
            ticker: ticker.map(str::to_string),
            sentiment: Some(sentiment.to_string()),
            timestamp_ms: Some(1_767_225_600_000),
            source_count: Some(1),
        }
    }

    #[test]
    fn importance_scores_deterministically_and_explains() {
        let now = 1_767_225_600_000;
        let hot = input(
            "Fed rate decision: FOMC hikes interest rate as inflation surges",
            Some(1),
            "bearish",
            Some("NVDA"),
        );
        let r = score_news_importance(&hot, now + 60_000, &["NVDA".to_string()], &[]);
        assert_eq!(r.score, 87);
        assert_eq!(r.level, "critical");
        assert_eq!(r.direction, "bearish");
        assert_eq!(r.horizon, "macro");
        assert_eq!(r.confidence, "medium");
        assert!(r.is_breaking);
        assert!(r.reasons.iter().any(|x| x == "Tier-1 wire"));
        assert!(r.reasons.iter().any(|x| x == "just in"));
        assert!(r.reasons.iter().any(|x| x == "on your watchlist \u{00B7} NVDA"));
        assert!(r.affected.contains(&"NVDA".to_string()));

        let cold = input("Weekly roundup of small caps", Some(4), "neutral", None);
        let r2 = score_news_importance(&cold, now + 30 * 60 * 60 * 1000, &[], &[]);
        assert!(r2.score < 55);
        assert!(!r2.is_breaking);
        assert!(r2.reasons.iter().any(|x| x == "single low-tier source"));
        assert!(r2.reasons.iter().any(|x| x == "stale"));

        let analysis = input("Why Nvidia earnings matter", Some(3), "bullish", Some("NVDA"));
        let r3 = score_news_importance(&analysis, now, &[], &["NVDA".to_string()]);
        assert!(r3.reasons.iter().any(|x| x == "analysis, not a new event"));
        assert!(r3.reasons.iter().any(|x| x == "affects your holding \u{00B7} NVDA"));
    }

    #[test]
    fn clusters_same_story_within_36h() {
        let rows = vec![
            ClusterInput {
                headline: "Nvidia unveils new Blackwell AI chip for data centers".into(),
                source: "wire-a".into(),
                timestamp_ms: Some(1_000_000),
            },
            ClusterInput {
                headline: "Nvidia unveils new Blackwell AI chip for data centers".into(),
                source: "wire-b".into(),
                timestamp_ms: Some(1_000_000 + 3_600_000),
            },
            ClusterInput {
                headline: "Nvidia unveils new Blackwell AI chip for data centers".into(),
                source: "wire-c".into(),
                timestamp_ms: Some(1_000_000 + 40 * 3_600_000),
            },
            ClusterInput {
                headline: "Completely different story about oil prices".into(),
                source: "wire-d".into(),
                timestamp_ms: Some(1_000_000),
            },
        ];
        let clustered = cluster_indices(&rows);
        assert_eq!(clustered.len(), 3);
        assert_eq!(clustered[0].0, 0);
        assert_eq!(clustered[0].1, 2);
        assert_eq!(clustered[0].2, vec!["wire-a".to_string(), "wire-b".to_string()]);
        assert_eq!(clustered[1].0, 2);
        assert_eq!(clustered[1].1, 1);
    }

    #[tokio::test]
    async fn route_filters_clusters_scores_and_respects_disable_pref() {
        let path = std::env::temp_dir().join(format!(
            "be-news-feed-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let pool = db.pool();
        sqlx::query(
            r#"CREATE TABLE NewsItem (id TEXT PRIMARY KEY, source TEXT, ticker TEXT, headline TEXT,
               summary TEXT, sentiment TEXT, timestamp TEXT, url TEXT, category TEXT, region TEXT, tier INTEGER)"#,
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("CREATE TABLE CronJob (id TEXT PRIMARY KEY, type TEXT, lastRunAt TEXT)")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(pool)
            .await
            .unwrap();
        let now = now_ms();
        let recent = iso_from_ms(now - 60_000).trim_end_matches('Z').to_string() + "+00:00";
        let old = iso_from_ms(now - 40 * 3_600_000).trim_end_matches('Z').to_string() + "+00:00";
        let insert = "INSERT INTO NewsItem (id, source, ticker, headline, summary, sentiment, timestamp, url, category, region, tier) VALUES (?,?,?,?,?,?,?,?,?,?,?)";
        for (id, source, ticker, headline, sentiment, ts, region, tier) in [
            (
                "n1",
                "wire-a",
                Some("NVDA"),
                "Nvidia unveils new Blackwell AI chip for data centers",
                "bullish",
                recent.as_str(),
                "US",
                1_i64,
            ),
            (
                "n2",
                "wire-b",
                Some("NVDA"),
                "Nvidia unveils new Blackwell AI chip for data centers",
                "bullish",
                recent.as_str(),
                "US",
                2,
            ),
            (
                "n3",
                "wire-c",
                Some("AAPL"),
                "Apple faces EU antitrust investigation over App Store",
                "bearish",
                recent.as_str(),
                "EU",
                2,
            ),
            (
                "n4",
                "wire-d",
                None,
                "Old story from yesterday",
                "neutral",
                old.as_str(),
                "US",
                4,
            ),
        ] {
            sqlx::query(insert)
                .bind(id)
                .bind(source)
                .bind(ticker)
                .bind(headline)
                .bind("")
                .bind(sentiment)
                .bind(ts)
                .bind(Option::<String>::None)
                .bind("MARKETS")
                .bind(region)
                .bind(tier)
                .execute(pool)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO CronJob (id, type, lastRunAt) VALUES ('c1','news_refresh',?)")
            .bind(&recent)
            .execute(pool)
            .await
            .unwrap();

        let state = NewsFeedState {
            db: db.clone(),
            root: std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("..")
                .join(".."),
        };
        let mut q = HashMap::new();
        q.insert("limit".to_string(), "10".to_string());
        let resp = get_news(State(state.clone()), Query(q)).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["source"], "jdds");
        // Same-story headlines cluster into one card; 4 rows -> 3 cards.
        assert_eq!(body["news"].as_array().unwrap().len(), 3);
        assert_eq!(body["pagination"]["total"], 3);
        assert_eq!(body["pulse"]["bullish"], 2);
        assert_eq!(body["pulse"]["bearish"], 1);
        let first = body["news"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == "n1")
            .unwrap();
        assert_eq!(first["sourceCount"], 2);
        assert_eq!(first["clusterSources"], json!(["wire-a", "wire-b"]));
        assert!(body["lastIngestAt"].as_str().unwrap().ends_with('Z'));

        // Filter by ticker + region operator.
        let mut q = HashMap::new();
        q.insert("q".to_string(), "ticker:AAPL category:MARKETS".to_string());
        let resp = get_news(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["news"].as_array().unwrap().len(), 1);
        assert_eq!(body["news"][0]["id"], "n3");

        // Importance mode returns scored sorted rows and supports minImportance.
        let mut q = HashMap::new();
        q.insert("sort".to_string(), "importance".to_string());
        q.insert("minImportance".to_string(), "55".to_string());
        let resp = get_news(State(state.clone()), Query(q)).await;
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        let news = body["news"].as_array().unwrap();
        assert!(!news.is_empty());
        assert!(news.iter().all(|r| r["importance"].as_i64().unwrap() >= 55));

        // Explicit setup pref disables news-rss -> 503.
        sqlx::query("INSERT INTO SystemConfig (key, value) VALUES ('data_source_prefs_v1', ?)")
            .bind(r#"{"sources":{"news-rss":false}}"#)
            .execute(pool)
            .await
            .unwrap();
        let resp = get_news(State(state), Query(HashMap::new())).await;
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        pool.close().await;
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn upcoming_events_keep_high_impact_prints_within_six_hours() {
        let now = parse_ms("2026-12-21T12:00:00Z").unwrap();
        let events = vec![
            json!({"id": "soon", "date": "2026-12-21T14:00:00Z", "title": "CPI", "country": "US", "importance": "high", "forecast": "3.0", "previous": "3.2"}),
            json!({"id": "later", "date": "2026-12-21T20:00:00Z", "title": "NFP", "country": "US", "importance": "high"}),
            json!({"id": "past", "date": "2026-12-21T11:00:00Z", "title": "Old", "importance": "high"}),
            json!({"id": "low", "date": "2026-12-21T13:00:00Z", "title": "Low", "importance": "medium"}),
            json!({"id": "far", "date": "2026-12-21T18:30:00Z", "title": "Far", "importance": "high"}),
            json!({"id": "second", "date": "2026-12-21T17:30:00Z", "title": "Retail", "importance": "high", "forecast": "0.4", "previous": "0.2"}),
        ];
        let out = upcoming_events(&events, now);
        let ids: Vec<&str> = out.iter().filter_map(|e| e["id"].as_str()).collect();
        assert_eq!(ids, vec!["soon", "second"]);
        assert_eq!(out[0]["minutesUntil"], 120);
        assert_eq!(out[0]["forecast"], "3.0");
        assert_eq!(out[0]["previous"], "3.2");
    }

    #[test]
    fn shapes_high_alert_rows_sorted_and_filtered() {
        let now = parse_ms("2026-12-21T12:00:00Z").unwrap();
        let recent = iso_from_ms(now - 60_000).trim_end_matches('Z').to_string() + "+00:00";
        let row = |id: &str, headline: &str, source: &str, ticker: Option<&str>, tier: i64| NewsRow {
            id: id.to_string(),
            source: source.to_string(),
            ticker: ticker.map(str::to_string),
            headline: headline.to_string(),
            summary: None,
            sentiment: "bearish".to_string(),
            timestamp_ms: Some(now - 60_000),
            timestamp_raw: recent.clone(),
            url: None,
            category: Some("MARKETS".to_string()),
            region: Some("US".to_string()),
            tier: Some(tier),
            source_count: None,
            cluster_sources: None,
        };
        let rows = vec![
            row(
                "hot",
                "Fed rate decision: FOMC hikes interest rate as inflation surges",
                "wire-a",
                Some("NVDA"),
                1,
            ),
            row(
                "hot",
                "Fed rate decision: FOMC hikes interest rate as inflation surges",
                "wire-b",
                Some("NVDA"),
                2,
            ),
            row("cold", "Weekly roundup of small caps", "blog", None, 4),
        ];
        let alerts = shape_alerts(
            rows,
            &["NVDA".to_string()],
            &[],
            55,
            5,
            now,
        );
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0]["id"], "hot");
        assert_eq!(alerts[0]["sourceCount"], 2);
        assert_eq!(alerts[0]["alertLevel"], "critical");
        assert_eq!(alerts[0]["direction"], "bearish");
        assert_eq!(alerts[0]["affected"], json!(["NVDA"]));
        assert!(alerts[0]["timestamp"].as_str().unwrap().ends_with('Z'));
        assert_eq!(
            shape_alerts(
                vec![row("cold", "Weekly roundup of small caps", "blog", None, 4)],
                &[],
                &[],
                55,
                5,
                now
            )
            .len(),
            0
        );
    }
}
