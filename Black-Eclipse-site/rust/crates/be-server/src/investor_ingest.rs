//! Native Investor Eye live ingestion (GDELT bulk export, USGS, NASA EONET and
//! stored news headlines) plus the background refresh cron.
//!
//! The Next `instrumentation.ts` used to own the `investor_eye_refresh` cron;
//! after the desktop/SPA cutover nothing populated `GeopoliticalEvent`, so the
//! map had no events for a fresh 24h window. This module ports the ingest path
//! to Rust: fetch each enabled source, normalize/classify/score events, upsert
//! them idempotently on `dedupKey`, record `SourceRun` rows and update the
//! `investor_eye_refresh` CronJob.

use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};

use crate::guard;
use crate::investor_countries::COUNTRIES;
use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};
use crate::news_feed::is_data_source_enabled;
use crate::safe_http::{outbound_url_safe, shared_client};

const REFRESH_TYPE: &str = "investor_eye_refresh";
const DEFAULT_INTERVAL_MIN: i64 = 10;
const MIN_INTERVAL_MIN: i64 = 5;
const HOURS: f64 = 24.0;
const KEEP_THRESHOLD: f64 = 0.3;
const SOURCE_NAMES: [(&str, &str); 5] = [
    ("gdelt", "GDELT"),
    ("usgs", "USGS (earthquakes)"),
    ("news", "Market News (JDDS)"),
    ("firms", "NASA FIRMS (fires)"),
    ("eonet", "NASA EONET (natural events)"),
];

static INGESTING: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
struct IngestState {
    db: JddsDb,
}

pub fn build_investor_ingest_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/ingest", post(post_ingest))
        .with_state(IngestState { db })
}

/* ------------------------------------------------------------- scheduler */

pub fn spawn_investor_ingest_scheduler(db: JddsDb) {
    tokio::spawn(async move {
        // Match the old scheduler's quiet boot window before first ingest.
        tokio::time::sleep(Duration::from_secs(90)).await;
        loop {
            if let Err(err) = ingest_if_due(&db).await {
                eprintln!("[be-server] investor-eye cycle failed: {err}");
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

async fn ingest_if_due(db: &JddsDb) -> Result<(), String> {
    let pool = db.pool();
    let row = sqlx::query(
        "SELECT enabled, intervalMinutes, lastRunAt FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(REFRESH_TYPE)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let interval_min = row
        .as_ref()
        .and_then(|r| r.try_get::<i64, _>("intervalMinutes").ok())
        .unwrap_or(DEFAULT_INTERVAL_MIN)
        .max(MIN_INTERVAL_MIN);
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
        .bind(REFRESH_TYPE)
        .bind(DEFAULT_INTERVAL_MIN)
        .execute(pool)
        .await;
    }
    let _ = run_ingest(db, HOURS).await?;
    Ok(())
}

async fn post_ingest(State(state): State<IngestState>, headers: HeaderMap) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    match run_ingest(&state.db, HOURS).await {
        Ok(summary) => Json(json!({
            "ok": true,
            "events": summary.events,
            "sources": summary.sources,
        }))
        .into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Investor Eye ingest failed"})),
        )
            .into_response(),
    }
}

/* --------------------------------------------------------------- events */

#[derive(Clone)]
struct Event {
    id: String,
    dedup_key: String,
    title: String,
    summary: Option<String>,
    headline: Option<String>,
    description: Option<String>,
    actors: Value,
    provider_codes: Value,
    place_name: Option<String>,
    geo_method: Option<String>,
    event_type: String,
    category: Option<String>,
    severity: String,
    channels: Vec<String>,
    commodities: Vec<String>,
    sectors: Vec<String>,
    securities: Vec<String>,
    countries: Vec<String>,
    lon: Option<f64>,
    lat: Option<f64>,
    confidence: f64,
    relevance: f64,
    relevance_reasons: Vec<String>,
    source_count: i64,
    sources: Value,
    primary_source: String,
    published_ms: i64,
    first_seen_ms: i64,
    last_updated_ms: i64,
}

impl Event {
    fn new(source: &str, published_ms: i64, now: i64) -> Self {
        Self {
            id: new_id("geo"),
            dedup_key: String::new(),
            title: String::new(),
            summary: None,
            headline: None,
            description: None,
            actors: json!([]),
            provider_codes: json!({}),
            place_name: None,
            geo_method: None,
            event_type: "other".into(),
            category: None,
            severity: "low".into(),
            channels: Vec::new(),
            commodities: Vec::new(),
            sectors: Vec::new(),
            securities: Vec::new(),
            countries: Vec::new(),
            lon: None,
            lat: None,
            confidence: 0.5,
            relevance: 0.0,
            relevance_reasons: Vec::new(),
            source_count: 1,
            sources: json!([]),
            primary_source: source.into(),
            published_ms,
            first_seen_ms: now,
            last_updated_ms: now,
        }
    }
}

fn trim_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn sha40(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let out = h.finalize();
    let hex: String = out.iter().map(|b| format!("{b:02x}")).collect();
    hex.chars().take(40).collect()
}

fn article_key(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed
        .host_str()?
        .trim_start_matches("www.")
        .to_lowercase();
    let path = parsed.path().trim_end_matches('/').to_lowercase();
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some(format!("{host}{path}"))
}

fn normalize_title(title: &str) -> String {
    let lower = title.to_lowercase();
    let cleaned: String = lower
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    cleaned
        .split_whitespace()
        .filter(|t| t.len() >= 3)
        .take(8)
        .collect::<Vec<_>>()
        .join(" ")
}

/* --------------------------------------------------------- classification */

fn has_word(hay: &str, keyword: &str) -> bool {
    let k = keyword.trim().to_lowercase();
    if k.is_empty() {
        return false;
    }
    if k.contains(' ') {
        return hay.contains(&k);
    }
    for (idx, _) in hay.match_indices(&k) {
        let before = hay[..idx].chars().last();
        let after = hay[idx + k.len()..].chars().next();
        let ok_before = before.map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true);
        let ok_after = after.map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true);
        if ok_before && ok_after {
            return true;
        }
    }
    false
}

fn matched(hay: &str, keywords: &[&str]) -> usize {
    keywords.iter().filter(|k| has_word(hay, k)).count()
}

const TYPE_RULES: [(&str, i64, &[&str]); 15] = [
    ("conflict", 100, &["war", "invasion", "armed conflict", "conflict", "airstrike", "air strike", "missile", "shelling", "offensive", "ceasefire", "front line", "frontline", "combat", "troops", "military operation", "insurgency", "gunmen", "bombing"]),
    ("military", 90, &["military drill", "military exercise", "naval", "warship", "fighter jet", "deployment", "defense ministry", "defence ministry", "arms deal", "weapons", "artillery"]),
    ("sanction", 88, &["sanction", "sanctions", "blacklist", "asset freeze", "export control", "embargo", "designated entities", "ofac"]),
    ("tariff", 86, &["tariff", "tariffs", "import duty", "export duty", "countervailing", "anti-dumping", "anti dumping"]),
    ("trade", 80, &["trade deal", "trade agreement", "trade war", "trade talks", "trade dispute", "export ban", "import ban", "supply chain", "quota", "wto", "customs"]),
    ("energy", 78, &["oil", "crude", "opec", "natural gas", "lng", "pipeline", "refinery", "drilling", "energy security", "power grid", "electricity price", "petroleum", "brent", "wti"]),
    ("shipping", 76, &["shipping", "freight", "cargo", "tanker", "port", "strait", "canal", "vessel", "maritime", "container ship", "logistics", "red sea", "hormuz", "bab el mandeb", "suez"]),
    ("monetary", 74, &["interest rate", "rate hike", "rate cut", "central bank", "federal reserve", "fed ", "ecb", "monetary policy", "inflation", "bond purchase", "quantitative", "money supply"]),
    ("fiscal", 70, &["fiscal", "budget deficit", "stimulus", "government spending", "tax cut", "tax hike", "austerity", "sovereign debt", "treasury", "debt ceiling"]),
    ("regulatory", 68, &["regulator", "regulation", "antitrust", "compliance", "licensing", "ban", "probe", "investigation", "fine", "lawsuit", "court ruling"]),
    ("election", 66, &["election", "vote", "ballot", "referendum", "polls", "candidate", "coalition government", "parliament"]),
    ("protest", 64, &["protest", "demonstration", "strike action", "unrest", "riot", "rally", "marchers", "civil unrest"]),
    ("diplomatic", 60, &["summit", "diplomat", "diplomatic", "talks", "negotiation", "treaty", "ambassador", "state visit", "bilateral", "foreign minister"]),
    ("cyber", 58, &["cyberattack", "cyber attack", "ransomware", "hacking", "data breach", "malware", "phishing", "cyber"]),
    ("natural_disaster", 56, &["earthquake", "flood", "flooding", "hurricane", "typhoon", "cyclone", "wildfire", "drought", "tsunami", "volcano", "landslide", "storm"]),
];

const SEVERITY_CRITICAL: &[&str] = &["nuclear", "declares war", "declaration of war", "invasion", "catastrophic", "mass casualties", "state of emergency", "martial law", "total shutdown", "collapse", "meltdown", "default", "capitulation"];
const SEVERITY_HIGH: &[&str] = &["escalat", "major", "significant", "emergency", "crisis", "surge", "plunge", "crash", "sanctions", "airstrike", "attack", "killed", "dead", "explosion", "halt", "suspend", "blockade", "cut off", "record high", "record low"];
const SEVERITY_MEDIUM: &[&str] = &["warning", "tension", "concern", "dispute", "delay", "shortage", "pressure", "slowdown", "weaken", "risk", "threat", "fall", "rise", "ban", "probe", "restrict"];

const CHANNEL_RULES: [(&str, &[&str]); 11] = [
    ("Energy", &["oil", "crude", "gas", "lng", "opec", "pipeline", "refinery", "energy", "brent", "wti", "electricity", "power"]),
    ("Shipping & Logistics", &["shipping", "freight", "cargo", "tanker", "port", "strait", "canal", "vessel", "maritime", "logistics", "container", "suez", "hormuz", "red sea"]),
    ("Trade & Tariffs", &["tariff", "trade", "export", "import", "customs", "quota", "embargo", "sanction", "supply chain", "wto"]),
    ("Semiconductors", &["semiconductor", "chip", "chips", "foundry", "tsmc", "lithography", "wafer", "microchip", "gpu"]),
    ("Rates & Credit", &["interest rate", "central bank", "yield", "bond", "credit", "monetary", "inflation", "fed ", "ecb", "treasury", "debt"]),
    ("Currency & FX", &["currency", "exchange rate", "devaluation", "peso", "lira", "yuan", "yen", "dollar", "forex", "fx"]),
    ("Technology", &["technology", "tech", "software", "ai ", "artificial intelligence", "data center", "cloud", "cyber"]),
    ("Defense & Aerospace", &["defense", "defence", "military", "weapons", "arms", "aerospace", "missile", "fighter jet"]),
    ("Agriculture", &["wheat", "grain", "corn", "soybean", "harvest", "crop", "fertilizer", "agriculture", "food price"]),
    ("Metals & Mining", &["copper", "lithium", "aluminium", "aluminum", "iron ore", "mining", "rare earth", "nickel", "zinc", "steel"]),
    ("Financial Markets", &["stock", "equities", "market", "shares", "index", "ipo", "earnings", "valuation"]),
];

const COMMODITY_RULES: [(&str, &[&str]); 11] = [
    ("Crude Oil", &["oil", "crude", "brent", "wti", "opec", "petroleum"]),
    ("Natural Gas", &["natural gas", "lng", "henry hub", "gas pipeline"]),
    ("Gold", &["gold", "bullion", "precious metal"]),
    ("Silver", &["silver"]),
    ("Copper", &["copper"]),
    ("Wheat", &["wheat", "grain"]),
    ("Corn", &["corn", "maize"]),
    ("Lithium", &["lithium"]),
    ("Rare Earths", &["rare earth", "rare-earth"]),
    ("Uranium", &["uranium"]),
    ("Semiconductors", &["semiconductor", "chips", "chip", "foundry"]),
];

const SECTOR_RULES: [(&str, &[&str]); 11] = [
    ("Energy", &["oil", "gas", "opec", "refinery", "energy", "pipeline"]),
    ("Technology", &["technology", "tech", "software", "semiconductor", "chips", "ai", "cloud", "data center"]),
    ("Financials", &["bank", "banking", "lender", "insurer", "financial"]),
    ("Industrials", &["manufacturing", "industrial", "factory", "construction", "machinery"]),
    ("Materials", &["mining", "metals", "copper", "steel", "chemicals"]),
    ("Consumer", &["retail", "consumer", "household", "e-commerce"]),
    ("Healthcare", &["pharma", "healthcare", "biotech", "drug", "vaccine"]),
    ("Utilities", &["utility", "utilities", "power grid", "electricity"]),
    ("Defense", &["defense", "defence", "military", "weapons", "aerospace"]),
    ("Transport", &["shipping", "airline", "rail", "freight", "logistics"]),
    ("Agriculture", &["agriculture", "farming", "crop", "fertilizer"]),
];

fn classify_type(text: &str, provider_category: Option<&str>) -> String {
    let hay = format!(" {} ", text.to_lowercase());
    let mut best: Option<(&str, i64)> = None;
    for (kind, weight, keywords) in TYPE_RULES {
        let hits = matched(&hay, keywords) as i64;
        if hits == 0 {
            continue;
        }
        let score = weight + (hits - 1) * 2;
        if best.map(|(_, s)| score > s).unwrap_or(true) {
            best = Some((kind, score));
        }
    }
    if let Some((kind, _)) = best {
        return kind.to_string();
    }
    let cat = provider_category.unwrap_or("").to_lowercase();
    if cat.contains("earthquake") || cat.contains("natural") {
        "natural_disaster".into()
    } else if cat.contains("trade") {
        "trade".into()
    } else if cat.contains("conflict") || cat.contains("war") {
        "conflict".into()
    } else if cat.contains("energy") {
        "energy".into()
    } else {
        "other".into()
    }
}

fn classify_severity(text: &str, event_type: &str, magnitude: Option<f64>) -> String {
    let hay = format!(" {} ", text.to_lowercase());
    if let Some(mag) = magnitude {
        return if mag >= 7.0 {
            "critical"
        } else if mag >= 6.0 {
            "high"
        } else if mag >= 4.5 {
            "medium"
        } else {
            "low"
        }
        .into();
    }
    if matched(&hay, SEVERITY_CRITICAL) > 0 {
        return "critical".into();
    }
    if matched(&hay, SEVERITY_HIGH) > 0 {
        return "high".into();
    }
    let baseline = match event_type {
        "conflict" | "military" | "sanction" => "high",
        "tariff" | "trade" | "energy" | "shipping" | "monetary" | "fiscal"
        | "regulatory" | "cyber" | "natural_disaster" => "medium",
        _ => "low",
    };
    if matched(&hay, SEVERITY_MEDIUM) > 0 && baseline != "high" {
        return "medium".into();
    }
    baseline.into()
}

fn classify_list(text: &str, rules: &[(&str, &[&str])]) -> Vec<String> {
    let hay = format!(" {} ", text.to_lowercase());
    rules
        .iter()
        .filter(|(_, keywords)| matched(&hay, keywords) > 0)
        .map(|(label, _)| (*label).to_string())
        .collect()
}

fn confidence_of(event: &Event) -> f64 {
    let source_factor = ((event.source_count as f64 + 1.0).log2() / 6.0_f64.log2()).min(1.0);
    let primary_quality = match event.primary_source.as_str() {
        "news" => 0.55,
        _ => 0.5,
    };
    let source_quality = (primary_quality + (event.source_count - 1) as f64 * 0.05).min(1.0);
    let has_coords = event.lon.is_some() && event.lat.is_some();
    let geo_factor = if has_coords {
        1.0
    } else if !event.countries.is_empty() {
        0.75
    } else {
        0.35
    };
    let entity_factor = (event.countries.len() as f64 / 2.0 + if has_coords { 0.5 } else { 0.0 }).min(1.0);
    let score = source_factor * 0.4 + source_quality * 0.25 + geo_factor * 0.2 + entity_factor * 0.15;
    ((score * 100.0).round() / 100.0).clamp(0.05, 1.0)
}

fn score_relevance(
    quad_class: Option<i64>,
    goldstein: Option<f64>,
    num_mentions: i64,
    countries: &[String],
    is_state_dyad: bool,
    event_type: &str,
    has_economic_signal: bool,
    actor_types: &[&str],
) -> (f64, Vec<String>) {
    let mut score = 0.0_f64;
    let mut reasons: Vec<String> = Vec::new();
    if quad_class == Some(4) {
        score += 0.30;
        reasons.push("material conflict".into());
    } else if quad_class == Some(3) {
        score += 0.10;
        reasons.push("verbal conflict".into());
    }
    if matches!(
        event_type,
        "sanction" | "tariff" | "trade" | "energy" | "shipping" | "monetary" | "fiscal"
            | "conflict" | "military"
    ) {
        score += 0.22;
        reasons.push(event_type.replace('_', " "));
    }
    if has_economic_signal {
        score += 0.15;
        reasons.push("economic channel".into());
    }
    if is_state_dyad {
        score += 0.15;
        reasons.push("state-to-state".into());
    }
    const SIGNIFICANT: [&str; 11] = ["GOV", "MIL", "COP", "JUD", "LEG", "BUS", "CVL", "MED", "EDU", "NGO", "IGO"];
    const NOISE: [&str; 3] = ["SPORT", "ENT", "REL"];
    let actors: Vec<&str> = actor_types.iter().copied().filter(|a| !a.is_empty()).collect();
    if actors.iter().any(|a| SIGNIFICANT.contains(a)) {
        score += 0.08;
        reasons.push("institutional actor".into());
    }
    if let Some(g) = goldstein {
        if g <= -7.0 {
            score += 0.10;
            reasons.push("high hostility".into());
        } else if g <= -3.0 {
            score += 0.05;
            reasons.push("hostile".into());
        }
    }
    if num_mentions >= 100 {
        score += 0.10;
        reasons.push("widely reported".into());
    } else if num_mentions >= 25 {
        score += 0.06;
    } else if num_mentions >= 8 {
        score += 0.03;
    }
    if !actors.is_empty() && actors.iter().all(|a| NOISE.contains(a)) {
        score -= 0.25;
        reasons.push("non-market actor".into());
    }
    if countries.is_empty() {
        score -= 0.10;
    }
    let economic_type = matches!(
        event_type,
        "sanction" | "tariff" | "trade" | "energy" | "shipping" | "monetary" | "fiscal"
            | "conflict" | "military"
    );
    if !is_state_dyad && !economic_type && !has_economic_signal {
        score -= 0.15;
    }
    let material_conflict =
        quad_class == Some(4) || goldstein.map(|g| g <= -5.0).unwrap_or(false);
    let floored = if material_conflict {
        score.max(KEEP_THRESHOLD)
    } else {
        score
    };
    if material_conflict && score < KEEP_THRESHOLD {
        reasons.push("material conflict (floored)".into());
    }
    (((floored.clamp(0.0, 1.0)) * 1000.0).round() / 1000.0, reasons)
}

/* --------------------------------------------------------------- countries */

fn normalize_key(text: &str) -> String {
    let lower = text.to_lowercase();
    let mapped: String = lower
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    mapped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_country_iso2(text: &str) -> Vec<String> {
    let haystack = format!(" {} ", normalize_key(text));
    let mut out: Vec<String> = Vec::new();
    for def in COUNTRIES {
        let mut hit = false;
        let mut candidates: Vec<String> = vec![def.name.to_lowercase()];
        candidates.extend(def.aliases.iter().map(|a| a.to_lowercase()));
        for alias in candidates {
            let a = normalize_key(&alias);
            if a.len() < 4 {
                continue;
            }
            if haystack.contains(&format!(" {a} ")) {
                hit = true;
                break;
            }
        }
        if !hit {
            let iso = def.iso2.to_lowercase();
            if iso == "us" && haystack.contains(" us ") {
                hit = true;
            } else if iso == "gb" && (haystack.contains(" uk ") || haystack.contains(" uae ")) {
                hit = iso == "gb" && haystack.contains(" uk ");
            } else if iso == "ae" && haystack.contains(" uae ") {
                hit = true;
            }
        }
        if hit && !out.contains(&def.iso2.to_string()) {
            out.push(def.iso2.to_string());
        }
    }
    out
}

fn country_by_iso(iso: &str) -> Option<&'static crate::investor_countries::CountryDef> {
    COUNTRIES.iter().find(|c| c.iso2 == iso)
}

fn nearest_country(lon: f64, lat: f64, max_deg: f64) -> Option<&'static crate::investor_countries::CountryDef> {
    let mut best: Option<(&'static crate::investor_countries::CountryDef, f64)> = None;
    for c in COUNTRIES {
        let dx = (c.lon - lon) * (((c.lat + lat) / 2.0) * std::f64::consts::PI / 180.0).cos();
        let dy = c.lat - lat;
        let d = dx * dx + dy * dy;
        if best.map(|(_, bd)| d < bd).unwrap_or(true) {
            best = Some((c, d));
        }
    }
    best.filter(|(_, d)| *d <= max_deg * max_deg).map(|(c, _)| c)
}

fn us_state_match(place: &str) -> bool {
    const STATES: [&str; 51] = [
        "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut",
        "delaware", "florida", "georgia", "hawaii", "idaho", "illinois", "indiana", "iowa",
        "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts", "michigan",
        "minnesota", "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire",
        "new jersey", "new mexico", "new york", "north carolina", "north dakota", "ohio",
        "oklahoma", "oregon", "pennsylvania", "puerto rico", "rhode island", "south carolina",
        "south dakota", "tennessee", "texas", "utah", "vermont", "virginia", "washington",
        "west virginia", "wisconsin", "wyoming",
    ];
    let lower = place.to_lowercase();
    STATES.iter().any(|s| lower.contains(s))
}

/* --------------------------------------------------------------- fetchers */

async fn fetch_usgs_source(
    pool: &SqlitePool,
    client: &reqwest::Client,
    hours: f64,
    now: i64,
) -> Result<Vec<Event>, String> {
    if !is_data_source_enabled(pool, "usgs").await {
        return Ok(Vec::new());
    }
    let url = if hours <= 2.0 {
        "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_hour.geojson"
    } else if hours <= 36.0 {
        "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson"
    } else {
        "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson"
    };
    let resp = client
        .get(url)
        .header("User-Agent", "BlackEclipse-InvestorEye/1.0")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("USGS fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("USGS HTTP {}", resp.status().as_u16()));
    }
    let body: Value = resp.json().await.map_err(|_| "USGS returned non-JSON".to_string())?;
    let features = body
        .get("features")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for feature in features {
        let coords = feature
            .get("geometry")
            .and_then(|g| g.get("coordinates"))
            .and_then(Value::as_array);
        let Some(coords) = coords else { continue };
        let (Some(lon), Some(lat)) = (
            coords.first().and_then(Value::as_f64),
            coords.get(1).and_then(Value::as_f64),
        ) else {
            continue;
        };
        let props = feature.get("properties").cloned().unwrap_or(json!({}));
        let mag = props.get("mag").and_then(Value::as_f64);
        let place = props
            .get("place")
            .and_then(Value::as_str)
            .unwrap_or("Unknown location")
            .to_string();
        let title = props
            .get("title")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| match mag {
                Some(m) => format!("M {m:.1} earthquake — {place}"),
                None => format!("Earthquake — {place}"),
            });
        let published_ms = props
            .get("time")
            .and_then(Value::as_i64)
            .unwrap_or(now);
        let mut countries = extract_country_iso2(&place);
        if countries.is_empty() && us_state_match(&place) {
            countries.push("US".into());
        }
        if countries.is_empty() {
            if let Some(c) = nearest_country(lon, lat, 8.0) {
                countries.push(c.iso2.into());
            }
        }
        let url = props.get("url").and_then(Value::as_str).map(str::to_string);
        let mut ev = Event::new("usgs", published_ms, now);
        ev.title = trim_chars(&title, 240);
        ev.summary = Some(place.clone());
        ev.place_name = Some(place.clone());
        ev.geo_method = Some("provider".into());
        ev.event_type = "natural_disaster".into();
        ev.category = Some("earthquake".into());
        ev.severity = classify_severity(&title, "natural_disaster", mag);
        ev.channels = classify_list(&title, &CHANNEL_RULES);
        ev.commodities = classify_list(&title, &COMMODITY_RULES);
        ev.sectors = classify_list(&title, &SECTOR_RULES);
        ev.countries = countries;
        ev.lon = Some(lon);
        ev.lat = Some(lat);
        let source = json!({
            "id": "usgs",
            "name": "USGS",
            "url": url,
            "publishedAt": iso_from_ms(published_ms),
        });
        ev.sources = json!([source]);
        ev.source_count = 1;
        if let Some(id) = feature.get("id").and_then(Value::as_str) {
            ev.provider_codes = json!({"clusterSignature": format!("usgs:{id}")});
        }
        let has_econ = !ev.channels.is_empty() || !ev.commodities.is_empty() || !ev.sectors.is_empty();
        let (rel, reasons) = score_relevance(
            None, None, 0, &ev.countries, false, "natural_disaster", has_econ, &[],
        );
        ev.relevance = rel;
        ev.relevance_reasons = reasons;
        ev.confidence = confidence_of(&ev);
        // dedupKey falls back to sig stored in providerCodes
        ev.dedup_key = dedup_key_with_sig(&ev);
        out.push(ev);
    }
    Ok(out)
}

fn dedup_key_with_sig(event: &Event) -> String {
    let sources = event.sources.as_array().cloned().unwrap_or_default();
    for src in &sources {
        if let Some(url) = src.get("url").and_then(Value::as_str) {
            if let Some(key) = article_key(url) {
                return sha40(&format!("url|{}|{key}", event.event_type));
            }
        }
    }
    if let Some(sig) = event
        .provider_codes
        .get("clusterSignature")
        .and_then(Value::as_str)
    {
        return sha40(&format!("sig|{sig}"));
    }
    let mut countries = event.countries.clone();
    countries.sort();
    let bucket = event.published_ms.div_euclid(6 * 3_600_000);
    sha40(&format!(
        "{}|{}|{}|{}",
        event.event_type,
        countries.join(","),
        bucket,
        normalize_title(&event.title)
    ))
}

/* ----------------------------------------------------------------- EONET */

fn eonet_category(id: Option<&str>) -> Option<String> {
    let id = id?;
    let mapped = match id {
        "wildfires" => "fire",
        "earthquakes" => "earthquake",
        "severeStorms" => "storm",
        "volcanoes" => "volcano",
        "floods" => "flood",
        "drought" => "drought",
        "dustAndHaze" => "dust",
        "landslides" => "landslide",
        "seaLakeIce" => "sea_lake_ice",
        "snow" => "snow",
        "temperatureExtremes" => "temperature_extreme",
        "waterColor" => "water_color",
        "manmade" => "manmade",
        other => other,
    };
    Some(mapped.to_lowercase())
}

fn eonet_point(geometry: &Value) -> Option<(f64, f64)> {
    let coords = geometry.get("coordinates")?;
    let kind = geometry
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_lowercase();
    let pair = |v: &Value| -> Option<(f64, f64)> {
        let arr = v.as_array()?;
        let lon = arr.first()?.as_f64()?;
        let lat = arr.get(1)?.as_f64()?;
        Some((lon, lat))
    };
    match kind.as_str() {
        "point" => pair(coords),
        "linestring" => coords.as_array()?.first().and_then(pair),
        "polygon" => {
            let ring = coords.as_array()?.first()?.as_array()?;
            let vertices: Vec<&Value> = if ring.len() > 1 {
                let first = pair(&ring[0]);
                let last = pair(&ring[ring.len() - 1]);
                if first == last {
                    ring[..ring.len() - 1].iter().collect()
                } else {
                    ring.iter().collect()
                }
            } else {
                ring.iter().collect()
            };
            let mut sx = 0.0;
            let mut sy = 0.0;
            let mut n = 0.0;
            for v in vertices {
                if let Some((x, y)) = pair(v) {
                    sx += x;
                    sy += y;
                    n += 1.0;
                }
            }
            if n > 0.0 {
                Some((sx / n, sy / n))
            } else {
                None
            }
        }
        _ => None,
    }
}

fn eonet_severity(category: Option<&str>, mag: Option<f64>, unit: Option<&str>, text: &str) -> String {
    if let (Some(cat), Some(mag)) = (category, mag) {
        let unit_l = unit.unwrap_or("").to_lowercase();
        if cat == "storm" && (unit_l.is_empty() || unit_l.contains("kt") || unit_l.contains("knot") || unit_l.contains("m/s") || unit_l.contains("mph")) {
            let knots = if unit_l.contains("mph") { mag * 0.868976 } else { mag };
            return if knots >= 96.0 {
                "critical"
            } else if knots >= 64.0 {
                "high"
            } else if knots >= 34.0 {
                "medium"
            } else {
                "low"
            }
            .into();
        }
        if cat == "earthquake" {
            let mwp = if unit_l.contains("richter") || unit_l.is_empty() || unit_l.contains("magnitude") {
                mag
            } else {
                -1.0
            };
            if mwp >= 0.0 {
                return classify_severity(text, "natural_disaster", Some(mwp));
            }
        }
    }
    classify_severity(text, "natural_disaster", None)
}

async fn fetch_eonet_source(
    pool: &SqlitePool,
    client: &reqwest::Client,
    hours: f64,
    now: i64,
) -> Result<Vec<Event>, String> {
    if !is_data_source_enabled(pool, "eonet").await {
        return Ok(Vec::new());
    }
    let days = ((hours / 24.0).ceil() as i64).clamp(1, 20);
    let url = format!("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days={days}");
    let resp = client
        .get(&url)
        .header("User-Agent", "BlackEclipse-InvestorEye/1.0")
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("EONET fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("EONET HTTP {}", resp.status().as_u16()));
    }
    let body: Value = resp.json().await.map_err(|_| "EONET returned non-JSON".to_string())?;
    let events = body
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for raw in events {
        let geometries = raw
            .get("geometry")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if geometries.is_empty() {
            continue;
        }
        let mut sorted = geometries.clone();
        sorted.sort_by(|a, b| {
            let ta = a.get("date").and_then(Value::as_str).and_then(parse_ms);
            let tb = b.get("date").and_then(Value::as_str).and_then(parse_ms);
            tb.cmp(&ta)
        });
        let mut point: Option<(f64, f64, Option<i64>)> = None;
        for g in &sorted {
            if let Some((lon, lat)) = eonet_point(g) {
                if !(lon == 0.0 && lat == 0.0) {
                    let at = g.get("date").and_then(Value::as_str).and_then(parse_ms);
                    point = Some((lon, lat, at));
                    break;
                }
            }
        }
        let Some((lon, lat, at_ms)) = point else { continue };
        let event_id = raw
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if event_id.is_empty() {
            continue;
        }
        let title = raw
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("Natural event — {event_id}"));
        let description = raw
            .get("description")
            .and_then(Value::as_str)
            .map(|s| trim_chars(s.trim(), 400));
        let category = raw
            .get("categories")
            .and_then(Value::as_array)
            .and_then(|cats| cats.first())
            .and_then(|c| c.get("id"))
            .and_then(Value::as_str);
        let category = eonet_category(category);
        let latest_mag = geometries
            .iter()
            .filter_map(|g| {
                let mag = g.get("magnitudeValue").and_then(Value::as_f64)?;
                let at = g.get("date").and_then(Value::as_str).and_then(parse_ms);
                let unit = g.get("magnitudeUnit").and_then(Value::as_str).map(str::to_string);
                Some((at, mag, unit))
            })
            .max_by_key(|(at, _, _)| *at);
        let published_ms = at_ms.unwrap_or(now);
        let text = format!(
            "{} {} {}",
            title,
            description.clone().unwrap_or_default(),
            raw.get("categories")
                .and_then(Value::as_array)
                .map(|cats| cats
                    .iter()
                    .filter_map(|c| c.get("title").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(" "))
                .unwrap_or_default()
        );
        let country = nearest_country(lon, lat, 2.0);
        let link = raw.get("link").and_then(Value::as_str).map(str::to_string);
        let mut sources = vec![json!({
            "id": "eonet",
            "name": "NASA EONET",
            "url": link,
            "publishedAt": iso_from_ms(published_ms),
        })];
        if let Some(agencies) = raw.get("sources").and_then(Value::as_array) {
            for agency in agencies.iter().take(12) {
                let src_id = agency.get("id").and_then(Value::as_str);
                let src_name = agency.get("source").and_then(Value::as_str);
                if src_id.is_none() && src_name.is_none() {
                    continue;
                }
                sources.push(json!({
                    "id": format!("eonet:{}", src_id.or(src_name).unwrap_or("source")),
                    "name": src_name.or(src_id).unwrap_or("EONET source"),
                    "publishedAt": at_ms.map(iso_from_ms),
                }));
            }
        }
        let source_count = sources.len() as i64;
        let mut ev = Event::new("eonet", published_ms, now);
        ev.title = trim_chars(&title, 240);
        ev.summary = description.clone();
        ev.place_name = country.map(|c| c.name.to_string());
        ev.geo_method = Some("provider".into());
        ev.event_type = "natural_disaster".into();
        ev.category = category.clone();
        ev.severity = eonet_severity(
            category.as_deref(),
            latest_mag.as_ref().map(|(_, m, _)| *m),
            latest_mag.as_ref().and_then(|(_, _, u)| u.as_deref()),
            &text,
        );
        ev.channels = classify_list(&text, &CHANNEL_RULES);
        ev.commodities = classify_list(&text, &COMMODITY_RULES);
        ev.sectors = classify_list(&text, &SECTOR_RULES);
        ev.countries = country.map(|c| vec![c.iso2.to_string()]).unwrap_or_default();
        ev.lon = Some(lon);
        ev.lat = Some(lat);
        ev.source_count = source_count.max(1);
        ev.sources = Value::Array(sources);
        ev.provider_codes = json!({"clusterSignature": format!("eonet:{event_id}")});
        let has_econ = !ev.channels.is_empty() || !ev.commodities.is_empty() || !ev.sectors.is_empty();
        let (rel, reasons) = score_relevance(
            None, None, 0, &ev.countries, false, "natural_disaster", has_econ, &[],
        );
        ev.relevance = rel;
        ev.relevance_reasons = reasons;
        ev.confidence = confidence_of(&ev);
        ev.dedup_key = dedup_key_with_sig(&ev);
        out.push(ev);
    }
    Ok(out)
}

/* ------------------------------------------------------------------ news */

const RELEVANT_CATEGORIES: [&str; 14] = [
    "GEOPOLITICS", "POLITICS", "WAR", "DEFENSE", "MARKETS", "ECONOMIC", "CENTRAL BANKS",
    "INFLATION", "JOBS", "TRADE", "ENERGY", "COMMODITIES", "BONDS", "FOREX",
];

async fn fetch_news_source(
    pool: &SqlitePool,
    hours: f64,
    now: i64,
) -> Result<Vec<Event>, String> {
    if !is_data_source_enabled(pool, "news-rss").await {
        return Ok(Vec::new());
    }
    let since = iso_from_ms(now - (hours * 3_600_000.0) as i64);
    let rows = sqlx::query(
        "SELECT id, source, ticker, headline, summary, sentiment, timestamp, url, category, region \
         FROM NewsItem WHERE julianday(timestamp) >= julianday(?1) \
         ORDER BY timestamp DESC LIMIT 1500",
    )
    .bind(&since)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut out: Vec<Event> = Vec::new();
    for row in rows {
        let category: Option<String> = row.try_get("category").ok().flatten();
        if let Some(cat) = &category {
            if !RELEVANT_CATEGORIES.contains(&cat.to_uppercase().as_str()) {
                continue;
            }
        }
        let headline: String = row.try_get::<Option<String>, _>("headline").ok().flatten().unwrap_or_default();
        let headline = headline.trim().to_string();
        if headline.is_empty() {
            continue;
        }
        let summary: Option<String> = row.try_get("summary").ok().flatten();
        let text = format!("{} {}", headline, summary.clone().unwrap_or_default());
        let event_type = classify_type(&text, category.as_deref());
        if event_type == "other" {
            continue;
        }
        let timestamp: String = row.try_get("timestamp").unwrap_or_default();
        let published_ms = parse_ms(&timestamp).unwrap_or(now);
        let mut countries = extract_country_iso2(&text);
        let region: Option<String> = row.try_get("region").ok().flatten();
        if countries.is_empty() {
            if let Some(region) = region.as_deref() {
                let mapped = match region.to_uppercase().as_str() {
                    "US" => Some("US"),
                    "INDIA" => Some("IN"),
                    "UK" => Some("GB"),
                    "EU" => Some("DE"),
                    "ASIA" => Some("CN"),
                    "MENA" => Some("SA"),
                    _ => None,
                };
                if let Some(iso) = mapped {
                    countries.push(iso.to_string());
                }
            }
        }
        let primary = countries.first().and_then(|iso| country_by_iso(iso));
        let channels = classify_list(&text, &CHANNEL_RULES);
        let commodities = classify_list(&text, &COMMODITY_RULES);
        let sectors = classify_list(&text, &SECTOR_RULES);
        let sentiment: String = row.try_get("sentiment").unwrap_or_default();
        let goldstein = if sentiment.eq_ignore_ascii_case("bearish") {
            Some(-3.0)
        } else {
            None
        };
        let (relevance, relevance_reasons) = score_relevance(
            None,
            goldstein,
            1,
            &countries,
            countries.len() >= 2,
            &event_type,
            !channels.is_empty() || !commodities.is_empty() || !sectors.is_empty(),
            &[],
        );
        if relevance < KEEP_THRESHOLD {
            continue;
        }
        let source: String = row.try_get("source").unwrap_or_default();
        let url: Option<String> = row.try_get("url").ok().flatten();
        let ticker: Option<String> = row.try_get("ticker").ok().flatten();
        let mut ev = Event::new("news", published_ms, now);
        ev.title = trim_chars(&headline, 240);
        ev.summary = summary.as_deref().map(|s| trim_chars(s, 400));
        ev.headline = Some(trim_chars(&headline, 400));
        ev.description = summary.as_deref().map(|s| trim_chars(s, 800));
        ev.event_type = event_type.clone();
        ev.severity = classify_severity(&text, &event_type, None);
        ev.channels = channels;
        ev.commodities = commodities;
        ev.sectors = sectors;
        ev.securities = ticker.into_iter().collect();
        ev.countries = countries;
        if let Some(c) = primary {
            ev.lon = Some(c.lon);
            ev.lat = Some(c.lat);
            ev.place_name = Some(c.name.to_string());
            ev.geo_method = Some("centroid".into());
        }
        ev.sources = json!([{
            "id": source,
            "name": source,
            "url": url,
            "publishedAt": iso_from_ms(published_ms),
        }]);
        ev.source_count = 1;
        ev.relevance = relevance;
        ev.relevance_reasons = relevance_reasons;
        ev.confidence = confidence_of(&ev);
        ev.dedup_key = dedup_key_with_sig(&ev);
        out.push(ev);
    }
    out.sort_by(|a, b| b.relevance.partial_cmp(&a.relevance).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(250);
    Ok(out)
}

/* ----------------------------------------------------------------- GDELT */

const FIPS_SOURCE: &str = "AF=AF AL=AL AG=DZ AN=AD AO=AO AR=AR AM=AM AS=AU AU=AT AJ=AZ BF=BS BG=BD BB=BB BO=BY BE=BE BH=BZ BN=BJ BT=BT BL=BO BK=BA BC=BW BR=BR BX=BN BU=BG UV=BF BM=MM BY=BI CB=KH CM=CM CA=CA CV=CV CT=CF CD=TD CI=CL CH=CN CO=CO CN=KM CF=CG CG=CD CS=CR HR=HR CU=CU CY=CY EZ=CZ DA=DK DJ=DJ DO=DM DR=DO EC=EC EG=EG ES=SV EK=GQ ER=ER EN=EE ET=ET FJ=FJ FI=FI FR=FR FG=GF GB=GA GA=GM GG=GE GM=DE GH=GH GR=GR GL=GL GT=GT GV=GN PU=GW GY=GY HA=HT HO=HN HK=HK HU=HU IC=IS IN=IN ID=ID IR=IR IZ=IQ EI=IE IS=IL IT=IT JM=JM JA=JP JO=JO KZ=KZ KE=KE KQ=KI KN=KP KS=KR KU=KW KG=KG LA=LA LG=LV LE=LB LT=LS LI=LR LY=LY LH=LT LU=LU MC=MO MK=MK MA=MG MI=MW MY=MY MV=MV ML=ML MT=MT RM=MH MR=MR MP=MU MX=MX FM=FM MD=MD MN=MC MG=MN MJ=ME MO=MA MZ=MZ WA=NA NR=NR NP=NP NL=NL NC=NC NZ=NZ NU=NI NG=NE NI=NG NO=NO OM=OM PK=PK PS=PW PM=PA PP=PG PA=PY PE=PE RP=PH PL=PL PO=PT QA=QA RO=RO RS=RU RW=RW WS=WS SM=SM SA=SA SG=SN RB=RS SC=SC SL=SL SN=SG LO=SK SI=SI BP=SB SO=SO SF=ZA SP=ES CE=LK SD=SD SR=SR WZ=SZ SW=SE SZ=CH SY=SY TW=TW TI=TJ TZ=TZ TH=TH TT=TL TO=TG TN=TO TS=TN TU=TR TX=TM RU=RU TK=TC TV=TV UG=UG UP=UA AE=AE UK=GB US=US UY=UY UZ=UZ NH=VU VE=VE VM=VN WY=YE ZA=ZM ZI=ZW";

fn fips_to_iso2(code: &str) -> Option<String> {
    let key = code.trim().to_uppercase();
    if key.is_empty() {
        return None;
    }
    FIPS_SOURCE.split_whitespace().find_map(|pair| {
        let (f, iso) = pair.split_once('=')?;
        (f == key).then(|| iso.to_string())
    })
}

fn actor_to_iso2(code: &str) -> Option<String> {
    let key = code.trim().to_uppercase();
    if key.len() != 3 || key == "---" {
        return None;
    }
    COUNTRIES
        .iter()
        .find(|c| c.iso3.eq_ignore_ascii_case(&key))
        .map(|c| c.iso2.to_string())
        .or_else(|| match key.as_str() {
            "USA" => Some("US".into()),
            "GBR" => Some("GB".into()),
            "CHN" => Some("CN".into()),
            "RUS" => Some("RU".into()),
            "DEU" => Some("DE".into()),
            "FRA" => Some("FR".into()),
            "JPN" => Some("JP".into()),
            "IND" => Some("IN".into()),
            "PAK" => Some("PK".into()),
            "IRN" => Some("IR".into()),
            _ => None,
        })
}

fn cameo_type(event_code: &str) -> String {
    let padded = format!("{event_code:0>3}");
    let root = &padded[..2.min(padded.len())];
    let kind = match root {
        "01" | "02" | "03" | "04" | "05" | "08" | "10" | "11" | "12" => "diplomatic",
        "06" | "07" => "trade",
        "09" => "regulatory",
        "13" | "15" => "military",
        "14" => "protest",
        "16" | "17" => "sanction",
        "18" | "19" | "20" => "conflict",
        _ => "other",
    };
    kind.into()
}

fn severity_from_goldstein(goldstein: Option<f64>, material_conflict: bool) -> String {
    match goldstein {
        None => if material_conflict { "high" } else { "medium" }.into(),
        Some(g) if g <= -8.0 => "critical".into(),
        Some(g) if g <= -4.0 => "high".into(),
        Some(g) if g < 0.0 => "medium".into(),
        Some(_) => "low".into(),
    }
}

fn gdelt_date_ms(raw: &str, fallback: i64) -> i64 {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).take(14).collect();
    if digits.len() < 12 {
        return fallback;
    }
    let sec = if digits.len() >= 14 { &digits[12..14] } else { "00" };
    let iso = format!(
        "{}-{}-{}T{}:{}:{}Z",
        &digits[0..4],
        &digits[4..6],
        &digits[6..8],
        &digits[8..10],
        &digits[10..12],
        sec
    );
    parse_ms(&iso).unwrap_or(fallback)
}

fn gdelt_slots(latest_url: &str, count: usize) -> Vec<String> {
    let Some(pos) = latest_url.find(".export.CSV.zip") else {
        return vec![latest_url.to_string()];
    };
    let stamp = &latest_url[pos.saturating_sub(14)..pos];
    if stamp.len() != 14 || !stamp.chars().all(|c| c.is_ascii_digit()) {
        return vec![latest_url.to_string()];
    }
    let base_iso = format!(
        "{}-{}-{}T{}:{}:{}Z",
        &stamp[0..4], &stamp[4..6], &stamp[6..8], &stamp[8..10], &stamp[10..12], &stamp[12..14]
    );
    let Some(base_ms) = parse_ms(&base_iso) else {
        return vec![latest_url.to_string()];
    };
    let mut out = Vec::new();
    for i in 0..count {
        let t = base_ms - i as i64 * 15 * 60_000;
        let shifted_ms = (t.div_euclid(1000)) * 1000;
        let iso = iso_from_ms(shifted_ms);
        let stamp_i = format!(
            "{}{}{}{}{}{}",
            &iso[0..4], &iso[5..7], &iso[8..10], &iso[11..13], &iso[14..16], &iso[17..19]
        );
        out.push(latest_url.replacen(stamp, &stamp_i, 1));
    }
    out
}

fn inflate_zip_entry(buf: &[u8]) -> Result<Vec<u8>, String> {
    let eocd_sig = [0x50u8, 0x4b, 0x05, 0x06];
    let eocd = buf
        .windows(4)
        .rposition(|w| w == eocd_sig)
        .ok_or_else(|| "not a zip (no EOCD)".to_string())?;
    let read_u32 = |off: usize| -> Result<usize, String> {
        let s = buf.get(off..off + 4).ok_or_else(|| "truncated zip".to_string())?;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize)
    };
    let read_u16 = |off: usize| -> Result<usize, String> {
        let s = buf.get(off..off + 2).ok_or_else(|| "truncated zip".to_string())?;
        Ok(u16::from_le_bytes([s[0], s[1]]) as usize)
    };
    let cd = read_u32(eocd + 16)?;
    if u32::from_le_bytes(buf.get(cd..cd + 4).ok_or("truncated zip")?.try_into().unwrap())
        != 0x02014b50
    {
        return Err("bad central directory".into());
    }
    let comp_size = read_u32(cd + 20)?;
    let local_off = read_u32(cd + 42)?;
    let name_len = read_u16(local_off + 26)?;
    let extra_len = read_u16(local_off + 28)?;
    let data_start = local_off + 30 + name_len + extra_len;
    let compressed = buf
        .get(data_start..data_start + comp_size)
        .ok_or_else(|| "truncated zip entry".to_string())?;
    let mut decoder = flate2::read::DeflateDecoder::new(compressed);
    let mut out = Vec::new();
    decoder
        .read_to_end(&mut out)
        .map_err(|e| format!("inflate failed: {e}"))?;
    Ok(out)
}

async fn download_gdelt_slot(client: &reqwest::Client, url: &str) -> Vec<Vec<String>> {
    if !outbound_url_safe(url) {
        return Vec::new();
    }
    let resp = match client
        .get(url)
        .header("User-Agent", "BlackEclipse-InvestorEye/1.0")
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let bytes = match resp.bytes().await {
        Ok(b) if b.len() <= 6 * 1024 * 1024 => b,
        _ => return Vec::new(),
    };
    let csv = match inflate_zip_entry(&bytes) {
        Ok(raw) => String::from_utf8_lossy(&raw).to_string(),
        Err(_) => return Vec::new(),
    };
    csv.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|line| line.split('\t').map(str::to_string).collect::<Vec<_>>())
        .collect()
}

async fn fetch_gdelt_source(
    pool: &SqlitePool,
    client: &reqwest::Client,
    hours: f64,
    now: i64,
) -> Result<Vec<Event>, String> {
    if !is_data_source_enabled(pool, "gdelt").await {
        return Ok(Vec::new());
    }
    let index = client
        .get("https://data.gdeltproject.org/gdeltv2/lastupdate.txt")
        .header("User-Agent", "BlackEclipse-InvestorEye/1.0")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| format!("GDELT index failed: {e}"))?;
    if !index.status().is_success() {
        return Err(format!("GDELT index HTTP {}", index.status().as_u16()));
    }
    let body = index.text().await.map_err(|_| "GDELT index unreadable".to_string())?;
    let export_line = body
        .lines()
        .find(|l| l.contains(".export.CSV.zip"))
        .or_else(|| body.lines().next())
        .unwrap_or("");
    let raw_url = export_line
        .split_whitespace()
        .last()
        .ok_or_else(|| "GDELT lastupdate had no export URL".to_string())?
        .to_string();
    let latest_url = if let Some(rest) = raw_url.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        raw_url
    };
    let slots = ((hours * 4.0).ceil() as usize).clamp(1, 6);
    let urls = gdelt_slots(&latest_url, slots);
    let results = join_all(urls.iter().map(|u| download_gdelt_slot(client, u))).await;
    let rows: Vec<Vec<String>> = results.into_iter().flatten().collect();
    if rows.is_empty() {
        return Err("GDELT export contained no rows".into());
    }
    let mut by_id: HashMap<String, Event> = HashMap::new();
    for fields in rows {
        let Some(ev) = normalize_gdelt_row(&fields, now) else { continue };
        let sig = ev
            .provider_codes
            .get("clusterSignature")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let replace = match by_id.get(&sig) {
            Some(prev) => ev.confidence >= prev.confidence,
            None => true,
        };
        if replace {
            by_id.insert(sig, ev);
        }
    }
    let mut events: Vec<Event> = by_id
        .into_values()
        .filter(|e| e.relevance >= KEEP_THRESHOLD)
        .collect();
    events.sort_by(|a, b| b.relevance.partial_cmp(&a.relevance).unwrap_or(std::cmp::Ordering::Equal));
    events.truncate(400);
    Ok(events)
}

fn field(fields: &[String], idx: usize) -> String {
    fields.get(idx).cloned().unwrap_or_default()
}

fn normalize_gdelt_row(fields: &[String], now: i64) -> Option<Event> {
    let id = field(fields, 0);
    let event_code = field(fields, 26);
    if id.is_empty() || event_code.is_empty() {
        return None;
    }
    let actor1 = field(fields, 6);
    let actor1_cc = field(fields, 7);
    let actor1_type = field(fields, 12);
    let actor2 = field(fields, 16);
    let actor2_cc = field(fields, 17);
    let actor2_type = field(fields, 22);
    let root_code = field(fields, 28);
    let quad = field(fields, 29);
    let goldstein_raw = field(fields, 30);
    let goldstein = goldstein_raw.trim().parse::<f64>().ok().filter(|n| n.is_finite());
    let mentions = field(fields, 31).trim().parse::<i64>().unwrap_or(0);
    let source_count_raw = field(fields, 32).trim().parse::<i64>().unwrap_or(0);
    let action_geo = field(fields, 52);
    let action_fips = field(fields, 53);
    let lat = field(fields, 56).trim().parse::<f64>().ok();
    let lon = field(fields, 57).trim().parse::<f64>().ok();
    let has_coords = matches!((lat, lon), (Some(a), Some(b)) if (a != 0.0 || b != 0.0));
    let url = field(fields, 60);
    let date_added = field(fields, 59);
    let published_ms = gdelt_date_ms(&date_added, now);
    let text = [actor1.as_str(), actor2.as_str(), action_geo.as_str(), url.as_str()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let event_type = cameo_type(&event_code);
    let is_material = quad.trim() == "4";
    let severity = severity_from_goldstein(goldstein, is_material);
    let mut countries: Vec<String> = Vec::new();
    let mut push = |iso: Option<String>| {
        if let Some(iso) = iso {
            if !countries.contains(&iso) {
                countries.push(iso);
            }
        }
    };
    push(fips_to_iso2(&action_fips));
    push(actor_to_iso2(&actor1_cc));
    push(actor_to_iso2(&actor2_cc));
    let a1 = actor1_cc.trim();
    let a2 = actor2_cc.trim();
    let is_state_dyad = a1.len() == 3 && a2.len() == 3 && a1 != "---" && a2 != "---";
    let actor_label = [actor1.as_str(), actor2.as_str()]
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" / ");
    let title = if action_geo.trim().is_empty() {
        if actor_label.is_empty() {
            format!("GDELT event {id}")
        } else {
            actor_label.clone()
        }
    } else if actor_label.is_empty() {
        format!("Event — {}", action_geo.trim())
    } else {
        format!("{actor_label} — {}", action_geo.trim())
    };
    let channels = classify_list(&text, &CHANNEL_RULES);
    let commodities = classify_list(&text, &COMMODITY_RULES);
    let sectors = classify_list(&text, &SECTOR_RULES);
    let has_econ = !channels.is_empty() || !commodities.is_empty() || !sectors.is_empty();
    let quad_val = quad.trim().parse::<i64>().ok().filter(|n| (1..=4).contains(n));
    let (relevance, reasons) = score_relevance(
        quad_val,
        goldstein,
        mentions,
        &countries,
        is_state_dyad,
        &event_type,
        has_econ,
        &[actor1_type.as_str(), actor2_type.as_str()],
    );
    let host = reqwest::Url::parse(&url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_lowercase()));
    let source_id = host.clone().unwrap_or_else(|| "gdelt".into());
    let source_name = host.clone().unwrap_or_else(|| "GDELT".into());
    let mut actors = Vec::new();
    for (name, cc, tc) in [
        (actor1.as_str(), actor1_cc.as_str(), actor1_type.as_str()),
        (actor2.as_str(), actor2_cc.as_str(), actor2_type.as_str()),
    ] {
        if name.trim().is_empty() {
            continue;
        }
        let mut obj = serde_json::Map::new();
        obj.insert("name".into(), json!(name));
        if !cc.trim().is_empty() {
            obj.insert("countryCode".into(), json!(cc.trim()));
        }
        if !tc.trim().is_empty() {
            obj.insert("typeCode".into(), json!(tc.trim()));
        }
        actors.push(Value::Object(obj));
    }
    let mut provider_codes = serde_json::Map::new();
    if !root_code.trim().is_empty() {
        provider_codes.insert("cameoRoot".into(), json!(root_code.trim()));
    }
    if let Some(g) = goldstein {
        provider_codes.insert("goldstein".into(), json!(g));
    }
    provider_codes.insert("clusterSignature".into(), json!(format!("gdelt:{id}")));
    let mut ev = Event::new("gdelt", published_ms, now);
    ev.title = trim_chars(&title, 240);
    ev.summary = (!action_geo.trim().is_empty()).then(|| action_geo.trim().to_string());
    ev.actors = Value::Array(actors);
    ev.provider_codes = Value::Object(provider_codes);
    ev.place_name = (!action_geo.trim().is_empty()).then(|| action_geo.trim().to_string());
    if has_coords {
        ev.geo_method = Some("provider".into());
        ev.lon = lon;
        ev.lat = lat;
    }
    ev.event_type = event_type;
    ev.severity = severity;
    ev.channels = channels;
    ev.commodities = commodities;
    ev.sectors = sectors;
    ev.countries = countries;
    ev.source_count = source_count_raw.max(1);
    let mut source_obj = serde_json::Map::new();
    source_obj.insert("id".into(), json!(source_id));
    source_obj.insert("name".into(), json!(source_name));
    if !url.trim().is_empty() {
        source_obj.insert("url".into(), json!(url));
    }
    source_obj.insert("publishedAt".into(), json!(iso_from_ms(published_ms)));
    ev.sources = json!([Value::Object(source_obj)]);
    ev.relevance = relevance;
    ev.relevance_reasons = reasons;
    ev.confidence = confidence_of(&ev);
    ev.confidence = (ev.confidence + (mentions as f64 / 200.0).min(0.15)).min(1.0);
    ev.dedup_key = dedup_key_with_sig(&ev);
    Some(ev)
}

/* --------------------------------------------------------------- run + db */

#[derive(Default)]
pub(crate) struct RunSummary {
    pub(crate) events: usize,
    pub(crate) sources: Vec<Value>,
}

async fn record_run(
    pool: &SqlitePool,
    source: &str,
    started_ms: i64,
    received: i64,
    accepted: i64,
    error: Option<&str>,
) {
    let finished = now_ms();
    let status = if error.is_some() {
        "error"
    } else if accepted > 0 {
        "ok"
    } else {
        "empty"
    };
    let rejected = (received - accepted).max(0);
    let _ = sqlx::query(
        "INSERT INTO SourceRun (id, source, startedAt, finishedAt, status, recordsReceived, recordsAccepted, recordsRejected, error, latencyMs) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
    .bind(new_id("sr"))
    .bind(source)
    .bind(iso_from_ms(started_ms))
    .bind(iso_from_ms(finished))
    .bind(status)
    .bind(received)
    .bind(accepted)
    .bind(rejected)
    .bind(error.map(|e| e.chars().take(400).collect::<String>()))
    .bind((finished - started_ms).max(0))
    .execute(pool)
    .await;
}

async fn upsert_event(pool: &SqlitePool, ev: &Event) -> Result<(), String> {
    let channels = serde_json::to_string(&ev.channels).unwrap_or_else(|_| "[]".into());
    let commodities = serde_json::to_string(&ev.commodities).unwrap_or_else(|_| "[]".into());
    let sectors = serde_json::to_string(&ev.sectors).unwrap_or_else(|_| "[]".into());
    let securities = serde_json::to_string(&ev.securities).unwrap_or_else(|_| "[]".into());
    let countries = serde_json::to_string(&ev.countries).unwrap_or_else(|_| "[]".into());
    let relevance_reasons =
        serde_json::to_string(&ev.relevance_reasons).unwrap_or_else(|_| "[]".into());
    let actors = ev.actors.to_string();
    let provider_codes = ev.provider_codes.to_string();
    let sources = ev.sources.to_string();
    sqlx::query(
        "INSERT INTO GeopoliticalEvent \
         (id, dedupKey, title, summary, headline, description, actors, providerCodes, placeName, geoMethod, eventType, category, severity, channels, commodities, sectors, securities, countries, lon, lat, confidence, relevance, relevanceReasons, sourceCount, sources, primarySource, publishedAt, firstSeen, lastUpdated, status) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, 'active') \
         ON CONFLICT(dedupKey) DO UPDATE SET \
           title=excluded.title, summary=excluded.summary, headline=excluded.headline, description=excluded.description, \
           actors=excluded.actors, providerCodes=excluded.providerCodes, placeName=excluded.placeName, geoMethod=excluded.geoMethod, \
           eventType=excluded.eventType, category=excluded.category, severity=excluded.severity, channels=excluded.channels, \
           commodities=excluded.commodities, sectors=excluded.sectors, securities=excluded.securities, countries=excluded.countries, \
           lon=excluded.lon, lat=excluded.lat, confidence=excluded.confidence, relevance=excluded.relevance, \
           relevanceReasons=excluded.relevanceReasons, sourceCount=excluded.sourceCount, sources=excluded.sources, \
           primarySource=excluded.primarySource, publishedAt=excluded.publishedAt, lastUpdated=excluded.lastUpdated, status=excluded.status",
    )
    .bind(&ev.id)
    .bind(&ev.dedup_key)
    .bind(&ev.title)
    .bind(&ev.summary)
    .bind(&ev.headline)
    .bind(&ev.description)
    .bind(&actors)
    .bind(&provider_codes)
    .bind(&ev.place_name)
    .bind(&ev.geo_method)
    .bind(&ev.event_type)
    .bind(&ev.category)
    .bind(&ev.severity)
    .bind(&channels)
    .bind(&commodities)
    .bind(&sectors)
    .bind(&securities)
    .bind(&countries)
    .bind(ev.lon)
    .bind(ev.lat)
    .bind(ev.confidence)
    .bind(ev.relevance)
    .bind(&relevance_reasons)
    .bind(ev.source_count)
    .bind(&sources)
    .bind(&ev.primary_source)
    .bind(iso_from_ms(ev.published_ms))
    .bind(iso_from_ms(ev.first_seen_ms))
    .bind(iso_from_ms(ev.last_updated_ms))
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn run_source(
    pool: &SqlitePool,
    source: &str,
    result: Result<Vec<Event>, String>,
    received_hint: usize,
) -> Vec<Event> {
    let started = now_ms();
    match result {
        Ok(events) => {
            let accepted = events.len();
            let received = received_hint.max(accepted);
            record_run(
                pool,
                source,
                started,
                received as i64,
                accepted as i64,
                None,
            )
            .await;
            events
        }
        Err(err) => {
            record_run(pool, source, started, 0, 0, Some(&err)).await;
            Vec::new()
        }
    }
}

pub(crate) async fn run_ingest(db: &JddsDb, hours: f64) -> Result<RunSummary, String> {
    if INGESTING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(RunSummary::default());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            INGESTING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;
    let pool = db.pool();
    let client = shared_client();
    let now = now_ms();

    let usgs_fut = fetch_usgs_source(pool, &client, hours, now);
    let eonet_fut = fetch_eonet_source(pool, &client, hours, now);
    let gdelt_fut = fetch_gdelt_source(pool, &client, hours, now);
    let news_fut = fetch_news_source(pool, hours, now);
    let (usgs, eonet, gdelt, news) = tokio::join!(usgs_fut, eonet_fut, gdelt_fut, news_fut);

    let usgs_events = run_source(pool, "usgs", usgs, 0).await;
    let eonet_events = run_source(pool, "eonet", eonet, 0).await;
    let gdelt_events = run_source(pool, "gdelt", gdelt, 0).await;
    let news_events = run_source(pool, "news", news, 0).await;

    let mut merged: HashMap<String, Event> = HashMap::new();
    for ev in usgs_events
        .into_iter()
        .chain(eonet_events)
        .chain(gdelt_events)
        .chain(news_events)
    {
        let key = ev.dedup_key.clone();
        let replace = match merged.get(&key) {
            Some(prev) => ev.source_count > prev.source_count,
            None => true,
        };
        if replace {
            merged.insert(key, ev);
        }
    }
    let mut written = 0usize;
    for ev in merged.values() {
        if upsert_event(pool, ev).await.is_ok() {
            written += 1;
        }
    }

    // Refresh the cron bookkeeping row.
    let finish = now_ms();
    let interval_min: i64 = {
        let _ = sqlx::query(
            "INSERT INTO CronJob (id, type, intervalMinutes, enabled) VALUES (?1, ?2, ?3, 1) \
             ON CONFLICT(type) DO NOTHING",
        )
        .bind(new_id("cj"))
        .bind(REFRESH_TYPE)
        .bind(DEFAULT_INTERVAL_MIN)
        .execute(pool)
        .await;
        sqlx::query_scalar("SELECT intervalMinutes FROM CronJob WHERE type = ?1 LIMIT 1")
            .bind(REFRESH_TYPE)
            .fetch_optional(pool)
            .await
            .ok()
            .flatten()
            .unwrap_or(DEFAULT_INTERVAL_MIN)
            .max(MIN_INTERVAL_MIN)
    };
    let next = iso_from_ms(finish + interval_min * 60_000);
    let _ = sqlx::query(
        "UPDATE CronJob SET lastRunAt = ?1, nextRunAt = ?2, enabled = 1 WHERE type = ?3",
    )
    .bind(iso_from_ms(finish))
    .bind(next)
    .bind(REFRESH_TYPE)
    .execute(pool)
    .await;

    let sources = SOURCE_NAMES
        .iter()
        .map(|(id, name)| json!({"id": id, "name": name}))
        .collect();
    Ok(RunSummary {
        events: written,
        sources,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fips_and_actor_country_mapping_avoid_iso_collisions() {
        assert_eq!(fips_to_iso2("CH").as_deref(), Some("CN"));
        assert_eq!(fips_to_iso2("SZ").as_deref(), Some("CH"));
        assert_eq!(fips_to_iso2("UK").as_deref(), Some("GB"));
        assert_eq!(actor_to_iso2("USA").as_deref(), Some("US"));
    }

    #[test]
    fn gdelt_row_normalizes_to_a_conflict_event() {
        let mut fields = vec![String::new(); 61];
        fields[0] = "12345".into();
        fields[6] = "GOVERNMENT".into();
        fields[7] = "USA".into();
        fields[16] = "MILITARY".into();
        fields[17] = "IRN".into();
        fields[26] = "190".into();
        fields[28] = "19".into();
        fields[29] = "4".into();
        fields[30] = "-9.0".into();
        fields[31] = "150".into();
        fields[32] = "20".into();
        fields[52] = "Tehran, Iran".into();
        fields[53] = "IR".into();
        fields[56] = "35.7".into();
        fields[57] = "51.4".into();
        fields[59] = "20261225211500".into();
        fields[60] = "https://example.com/story".into();
        let ev = normalize_gdelt_row(&fields, now_ms()).unwrap();
        assert_eq!(ev.event_type, "conflict");
        assert_eq!(ev.severity, "critical");
        assert_eq!(ev.countries, vec!["IR".to_string(), "US".to_string()]);
        assert!(ev.dedup_key.len() == 40);
    }

    #[test]
    fn gdelt_slots_walk_back_15_minutes() {
        let urls = gdelt_slots(
            "https://data.gdeltproject.org/gdeltv2/20261225211500.export.CSV.zip",
            2,
        );
        assert_eq!(urls.len(), 2);
        assert!(urls[0].contains("20261225211500"));
        assert!(urls[1].contains("20261225210000"));
    }

    #[test]
    fn classification_matches_expected_types() {
        assert_eq!(classify_type("New tariffs on steel imports", None), "tariff");
        assert_eq!(
            classify_type("Magnitude 6.2 earthquake strikes Japan", None),
            "natural_disaster"
        );
        assert_eq!(classify_type("Stocks drift lower", None), "other");
    }
}
