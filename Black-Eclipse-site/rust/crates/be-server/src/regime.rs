//! Native `GET /api/regime` — explainable market regime from JDDS.
//!
//! Mirrors `src/lib/regime/scoring.ts`, `src/lib/regime/types.ts` and
//! `src/app/api/regime/route.ts`. Components are gathered from IndexQuote,
//! Asset/Price sectors, MacroSeries (VIX fallback), NewsItem and the economics
//! calendar; all arithmetic is pure and deterministic. Missing inputs lower
//! confidence, and a missing core price/breadth component makes the whole
//! reading UNAVAILABLE — never a fabricated neutral.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::econ_calendar::fetch_economic_calendar;
use crate::global_overview::to_market_id;
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};

const CORE_COMPONENT: &str = "price_breadth";
const W_PRICE_BREADTH: f64 = 0.4;
const W_VOLATILITY: f64 = 0.2;
const W_MACRO_RISK: f64 = 0.15;
const W_NEWS_NARRATIVE: f64 = 0.2;
const W_POSITIONING: f64 = 0.05;
const REGIME_BULLISH_THRESHOLD: f64 = 0.35;
const REGIME_BEARISH_THRESHOLD: f64 = -0.35;

const MAX_AGE_PRICE_BREADTH: i64 = 10 * 60 * 1000;
const MAX_AGE_VOLATILITY: i64 = 24 * 60 * 60 * 1000;
const MAX_AGE_MACRO_RISK: i64 = 30 * 24 * 60 * 60 * 1000;
const MAX_AGE_NEWS_NARRATIVE: i64 = 24 * 60 * 60 * 1000;
const MAX_AGE_POSITIONING: i64 = 14 * 24 * 60 * 60 * 1000;

const VIX_SOURCE: &str = "fred-analytics";
const VIX_SERIES: &str = "VIXCLS";
const COMPONENT_TTL_MS: u128 = 60_000;

const HEDGES: [&str; 10] = [
    "BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "DOGE-USD", "BNB-USD", "GC=F", "SI=F",
    "CL=F", "BZ=F",
];

#[derive(Clone)]
struct RegimeState {
    db: JddsDb,
    root: PathBuf,
}

pub fn build_regime_router(db: JddsDb, root: PathBuf) -> Router {
    Router::new()
        .route("/api/regime", get(get_regime))
        .with_state(RegimeState { db, root })
}

/* ------------------------------------------------------------ pure scoring */

fn clamp(x: f64) -> f64 {
    if x < -1.0 {
        -1.0
    } else if x > 1.0 {
        1.0
    } else {
        x
    }
}

fn js_round3(x: f64) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    (x * 1000.0 + 0.5).floor() / 1000.0
}

fn tanh_score(value: f64, scale: f64) -> f64 {
    if !value.is_finite() || scale <= 0.0 {
        return 0.0;
    }
    clamp((value / scale).tanh())
}

fn resolve_regime_market(scope: &str, selected: Option<&str>) -> String {
    match scope {
        "us" => "US".to_string(),
        "global" => "GLOBAL".to_string(),
        _ => match selected.map(str::trim).filter(|s| !s.is_empty()) {
            Some(m) => m.to_uppercase(),
            None => "US".to_string(),
        },
    }
}

fn format_age(age_ms: Option<i64>) -> String {
    let Some(age) = age_ms.filter(|a| *a >= 0) else {
        return "unknown".to_string();
    };
    let mins = age / 60_000;
    if mins < 1 {
        return "just now".to_string();
    }
    if mins < 60 {
        return format!("{mins}m ago");
    }
    let hours = mins / 60;
    if hours < 24 {
        return format!("{hours}h ago");
    }
    format!("{}d ago", hours / 24)
}

fn score_price_breadth(avg_change_pct: f64, breadth_up: Option<f64>, sector_up: Option<f64>) -> f64 {
    if !avg_change_pct.is_finite() {
        return 0.0;
    }
    let b = breadth_up
        .filter(|v| v.is_finite())
        .map(|v| (clamp(v) - 0.5) * 0.6)
        .unwrap_or(0.0);
    let s = sector_up
        .filter(|v| v.is_finite())
        .map(|v| (clamp(v) - 0.5) * 0.3)
        .unwrap_or(0.0);
    tanh_score(avg_change_pct + b + s, 1.5)
}

fn score_volatility(vix: Option<f64>) -> Option<f64> {
    let vix = vix?;
    if !vix.is_finite() || vix <= 0.0 {
        return None;
    }
    Some(clamp((20.0 - vix) / 16.0))
}

#[derive(Clone, Copy)]
struct MacroSurprise {
    actual: f64,
    forecast: f64,
    importance: &'static str,
    polarity: f64,
}

fn score_macro_surprises(surprises: &[MacroSurprise]) -> Option<f64> {
    if surprises.is_empty() {
        return None;
    }
    let mut net = 0.0;
    let mut total = 0.0;
    for s in surprises {
        if !s.actual.is_finite() || !s.forecast.is_finite() {
            continue;
        }
        let denom = (s.forecast.abs() * 0.1).max(0.05);
        let surprise = ((s.actual - s.forecast) / denom).clamp(-1.0, 1.0);
        let weight = match s.importance {
            "high" => 1.0,
            "medium" => 0.6,
            "low" => 0.3,
            _ => 0.6,
        };
        net += surprise * s.polarity * weight;
        total += weight;
    }
    if total <= 0.0 {
        return None;
    }
    Some(clamp(((net / total) * 1.2).tanh()))
}

fn score_news(items: &[(String, Option<i64>, i64, f64)], now: i64, half_life_hours: f64) -> Option<f64> {
    if items.is_empty() {
        return None;
    }
    let mut net = 0.0;
    let mut total = 0.0;
    for (sentiment, tier, at, relevance) in items {
        let tier_weight = match *tier {
            Some(1) => 4.0,
            Some(2) => 2.5,
            Some(3) => 1.5,
            Some(4) => 1.0,
            _ => 1.5,
        };
        let age_h = ((now - *at) as f64 / 3_600_000.0).max(0.0);
        let decay = 0.5_f64.powf(age_h / half_life_hours);
        let weight = tier_weight * decay * relevance.max(0.0);
        let signed = match sentiment.as_str() {
            "bullish" => 1.0,
            "bearish" => -1.0,
            _ => 0.0,
        };
        net += signed * weight;
        total += weight;
    }
    if total <= 0.0 {
        return None;
    }
    Some(clamp(((net / total) * 1.6).tanh()))
}

fn market_news_regions(market: &str) -> Vec<&'static str> {
    let m = if market.trim().is_empty() {
        "US"
    } else {
        market
    }
    .to_uppercase();
    match m.as_str() {
        "GLOBAL" => vec!["GLOBAL", "US", "EU", "UK", "ASIA", "INDIA", "MENA"],
        "US" => vec!["US", "GLOBAL"],
        "UK" => vec!["UK", "EU", "GLOBAL"],
        "DE" | "FR" | "NL" | "EU" => vec!["EU", "UK", "GLOBAL"],
        "IN" => vec!["INDIA", "ASIA", "GLOBAL"],
        "PK" | "CN" | "TW" | "HK" | "JP" | "KR" | "SG" | "MY" | "AU" | "ID" | "TH" | "VN" => {
            vec!["ASIA", "INDIA", "GLOBAL"]
        }
        "SA" | "AE" | "EG" | "ZA" | "NG" | "TR" => vec!["MENA", "GLOBAL"],
        _ => vec!["GLOBAL"],
    }
}

struct RawComponent {
    id: String,
    score: Option<f64>,
    as_of: Option<i64>,
    max_age_ms: i64,
    source: String,
    detail: String,
    confidence: Option<f64>,
    metrics: Option<Map<String, Value>>,
}

fn weight_for(id: &str) -> f64 {
    match id {
        "price_breadth" => W_PRICE_BREADTH,
        "volatility" => W_VOLATILITY,
        "macro_risk" => W_MACRO_RISK,
        "news_narrative" => W_NEWS_NARRATIVE,
        "positioning" => W_POSITIONING,
        _ => 0.0,
    }
}

fn component_label(id: &str) -> &'static str {
    match id {
        "price_breadth" => "Price & breadth",
        "volatility" => "Volatility / options",
        "macro_risk" => "Macro / risk",
        "news_narrative" => "News / narrative",
        "positioning" => "Positioning",
        _ => "Unknown",
    }
}

fn regime_label(id: &str) -> &'static str {
    match id {
        "risk_on_broadening" => "Risk-on broadening",
        "fragile_rally" => "Fragile rally",
        "mixed" => "Mixed / uncertain",
        "risk_off" => "Risk-off",
        "narrative_shock" => "Narrative shock",
        _ => "Unavailable",
    }
}

struct ComponentOut {
    id: String,
    score: Option<f64>,
    weight: f64,
    used_weight: f64,
    available: bool,
    as_of: Option<i64>,
    max_age_ms: i64,
    stale: bool,
    source: String,
    detail: String,
    confidence: f64,
    metrics: Option<Map<String, Value>>,
}

fn classify(score: f64, components: &[ComponentOut]) -> &'static str {
    let price = components.iter().find(|c| c.id == "price_breadth");
    let vol = components
        .iter()
        .find(|c| c.id == "volatility")
        .filter(|c| c.available && c.score.map(|s| s.is_finite()).unwrap_or(false));
    let news = components
        .iter()
        .find(|c| c.id == "news_narrative")
        .filter(|c| c.available && c.score.map(|s| s.is_finite()).unwrap_or(false));

    if let Some(news) = news {
        if news.score.unwrap_or(0.0) <= -0.6 {
            let price_weak = match price {
                None => true,
                Some(p) => !p.available || p.score.map(|s| !s.is_finite()).unwrap_or(true) || p.score.unwrap_or(0.0) > -0.2,
            };
            if price_weak {
                return "narrative_shock";
            }
        }
    }
    if score <= REGIME_BEARISH_THRESHOLD {
        return "risk_off";
    }
    if let Some(vol) = vol {
        if vol.score.unwrap_or(0.0) <= -0.5 {
            return "risk_off";
        }
    }
    if score >= REGIME_BULLISH_THRESHOLD {
        let breadth = price
            .and_then(|p| p.metrics.as_ref())
            .and_then(|m| m.get("breadthUp"))
            .and_then(Value::as_f64);
        let vol_comfortable = match vol {
            None => true,
            Some(v) => v.score.unwrap_or(0.0) > -0.35,
        };
        if let Some(b) = breadth {
            if b.is_finite() && b >= 0.6 && vol_comfortable {
                return "risk_on_broadening";
            }
        }
        return "fragile_rally";
    }
    "mixed"
}

fn assemble_regime(
    scope: &str,
    market: &str,
    benchmark_symbol: Option<&str>,
    raw: Vec<RawComponent>,
    drivers: Vec<Value>,
    now: i64,
) -> Value {
    let mut components: Vec<ComponentOut> = Vec::new();
    let mut usable_weight = 0.0;
    let mut total_weight = 0.0;

    for r in raw {
        let weight = weight_for(&r.id);
        total_weight += weight;
        let has_score = r.score.map(|s| s.is_finite()).unwrap_or(false);
        let age = r.as_of.map(|ts| now - ts);
        let stale = has_score && (r.as_of.is_none() || age.map(|a| a > r.max_age_ms).unwrap_or(false));
        let available = has_score && !stale;
        if available {
            usable_weight += weight;
        }
        let detail = if !has_score {
            r.detail.clone()
        } else if stale {
            format!("{} — stale ({} old), excluded", r.detail, format_age(age))
        } else {
            r.detail.clone()
        };
        components.push(ComponentOut {
            id: r.id.clone(),
            score: if has_score { r.score.map(clamp) } else { None },
            weight,
            used_weight: 0.0,
            available,
            as_of: r.as_of,
            max_age_ms: r.max_age_ms,
            stale,
            source: r.source,
            detail,
            confidence: if available { r.confidence.unwrap_or(1.0) } else { 0.0 },
            metrics: r.metrics,
        });
    }

    for c in &mut components {
        if c.available && usable_weight > 0.0 {
            c.used_weight = c.weight / usable_weight;
        }
    }

    let coverage = if total_weight > 0.0 {
        usable_weight / total_weight
    } else {
        0.0
    };
    let mut freshness = 0.0;
    if usable_weight > 0.0 {
        let mut acc = 0.0;
        for c in &components {
            if !c.available {
                continue;
            }
            let Some(as_of) = c.as_of else { continue };
            let f = clamp(1.0 - (now - as_of) as f64 / c.max_age_ms as f64);
            acc += f * c.weight;
        }
        freshness = acc / usable_weight;
    }
    let confidence = js_round3(coverage * freshness.max(0.0));

    let core_available = components
        .iter()
        .find(|c| c.id == CORE_COMPONENT)
        .map(|c| c.available)
        .unwrap_or(false);

    let score = if core_available && usable_weight > 0.0 {
        let mut acc = 0.0;
        for c in &components {
            if c.available {
                if let Some(s) = c.score.filter(|s| s.is_finite()) {
                    acc += s * c.weight;
                }
            }
        }
        Some(js_round3(acc / usable_weight))
    } else {
        None
    };

    let regime = if core_available && score.is_some() {
        classify(score.unwrap_or(0.0), &components)
    } else {
        "unavailable"
    };

    let as_of = components
        .iter()
        .filter(|c| c.available)
        .filter_map(|c| c.as_of)
        .max();

    let components_json: Vec<Value> = components
        .iter()
        .map(|c| {
            let mut obj = Map::new();
            obj.insert("id".into(), json!(c.id));
            obj.insert("label".into(), json!(component_label(&c.id)));
            obj.insert(
                "score".into(),
                c.score.map(value_from_f64).unwrap_or(Value::Null),
            );
            obj.insert("weight".into(), value_from_f64(c.weight));
            obj.insert("usedWeight".into(), value_from_f64(c.used_weight));
            obj.insert("available".into(), json!(c.available));
            obj.insert(
                "asOf".into(),
                c.as_of
                    .map(|v| value_from_f64(v as f64))
                    .unwrap_or(Value::Null),
            );
            obj.insert("maxAgeMs".into(), json!(c.max_age_ms));
            obj.insert("stale".into(), json!(c.stale));
            obj.insert("source".into(), json!(c.source));
            obj.insert("detail".into(), json!(c.detail));
            obj.insert("confidence".into(), value_from_f64(c.confidence));
            if let Some(metrics) = &c.metrics {
                obj.insert("metrics".into(), Value::Object(metrics.clone()));
            }
            Value::Object(obj)
        })
        .collect();

    json!({
        "scope": scope,
        "market": market,
        "regime": regime,
        "label": regime_label(regime),
        "score": if regime == "unavailable" { Value::Null } else { score.map(value_from_f64).unwrap_or(Value::Null) },
        "confidence": if regime == "unavailable" { json!(0) } else { value_from_f64(confidence) },
        "coverage": value_from_f64(js_round3(coverage)),
        "components": components_json,
        "drivers": drivers,
        "benchmarkSymbol": benchmark_symbol.map(|s| json!(s)).unwrap_or(Value::Null),
        "asOf": as_of.map(|v| value_from_f64(v as f64)).unwrap_or(Value::Null),
        "builtAt": value_from_f64(now as f64),
        "source": "jdds",
        "coreAvailable": core_available,
    })
}

fn value_from_f64(v: f64) -> Value {
    if !v.is_finite() {
        return Value::Null;
    }
    if v == 0.0 {
        return json!(0);
    }
    if v.fract() == 0.0 && v.abs() <= i64::MAX as f64 {
        return json!(v as i64);
    }
    serde_json::Number::from_f64(v)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn benchmark_for(market: &str) -> Option<&'static str> {
    match market {
        "US" => Some("^GSPC"),
        "IN" => Some("^NSEI"),
        "UK" => Some("^FTSE"),
        "DE" => Some("^GDAXI"),
        "FR" => Some("^FCHI"),
        "NL" => Some("^AEX"),
        "JP" => Some("^N225"),
        "HK" => Some("^HSI"),
        "CN" => Some("000001.SS"),
        "KR" => Some("^KS11"),
        "TW" => Some("^TWII"),
        "AU" => Some("^AXJO"),
        "CA" => Some("^GSPTSE"),
        "BR" => Some("^BVSP"),
        "MX" => Some("^MXX"),
        "SA" => Some("^TASI.SR"),
        "SG" => Some("^STI"),
        "MY" => Some("^KLSE"),
        "ID" => Some("^JKSE"),
        "TH" => Some("^SET.BK"),
        "CRYPTO" => Some("BTC-USD"),
        _ => None,
    }
}

/* ------------------------------------------------------------ component inputs */

fn opt_ms(raw: Option<String>) -> Option<i64> {
    raw.and_then(|s| parse_ms(&s))
}

async fn build_price_breadth(pool: &SqlitePool, market: &str) -> Result<RawComponent, sqlx::Error> {
    let quote_market = if market == "GLOBAL" { "US" } else { market };
    let rows = sqlx::query(
        "SELECT symbol, price, changePct, updatedAt FROM IndexQuote \
         WHERE marketId = ?1 AND price > 0",
    )
    .bind(quote_market)
    .fetch_all(pool)
    .await?;

    let mut priced: Vec<(f64, f64)> = Vec::new();
    let mut newest: Option<i64> = None;
    for row in &rows {
        let symbol: String = row.try_get("symbol").unwrap_or_default();
        let change: f64 = row.try_get("changePct").unwrap_or(f64::NAN);
        let updated_at: Option<String> = row.try_get("updatedAt").ok().flatten();
        if let Some(ts) = opt_ms(updated_at) {
            if newest.map(|n| ts > n).unwrap_or(true) {
                newest = Some(ts);
            }
        }
        if !change.is_finite() || HEDGES.contains(&symbol.as_str()) {
            continue;
        }
        priced.push((change, 0.0));
    }

    if priced.is_empty() {
        let mut metrics = Map::new();
        metrics.insert("breadthUp".into(), Value::Null);
        metrics.insert("avgChangePct".into(), Value::Null);
        metrics.insert("count".into(), json!(0));
        return Ok(RawComponent {
            id: "price_breadth".into(),
            score: None,
            as_of: None,
            max_age_ms: MAX_AGE_PRICE_BREADTH,
            source: "JDDS IndexQuote".into(),
            detail: "No priced index quotes for this market.".into(),
            confidence: Some(0.0),
            metrics: Some(metrics),
        });
    }

    let count = priced.len() as f64;
    let avg = priced.iter().map(|(c, _)| *c).sum::<f64>() / count;
    let breadth_up = priced.iter().filter(|(c, _)| *c > 0.0).count() as f64 / count;

    let mut sector_up: Option<f64> = None;
    if quote_market != "CRYPTO" {
        let sector_rows = sqlx::query(
            "SELECT a.sector AS sector, p.changePct AS changePct \
             FROM Asset a JOIN Price p ON p.assetId = a.id \
             WHERE a.marketId = ?1 AND a.isActive = 1 AND a.sector IS NOT NULL LIMIT 2000",
        )
        .bind(quote_market)
        .fetch_all(pool)
        .await?;
        let mut by_sector: HashMap<String, (f64, i64)> = HashMap::new();
        for row in &sector_rows {
            let sector: Option<String> = row.try_get("sector").ok().flatten();
            let change: Option<f64> = row.try_get("changePct").ok().flatten();
            let (Some(sector), Some(change)) = (sector, change) else {
                continue;
            };
            if sector.is_empty() {
                continue;
            }
            let entry = by_sector.entry(sector).or_insert((0.0, 0));
            entry.0 += change;
            entry.1 += 1;
        }
        let sectors: Vec<(f64, i64)> = by_sector
            .into_values()
            .filter(|(_, count)| *count >= 5)
            .collect();
        if !sectors.is_empty() {
            let up = sectors
                .iter()
                .filter(|(sum, count)| *count > 0 && sum / *count as f64 > 0.0)
                .count() as f64;
            sector_up = Some(up / sectors.len() as f64);
        }
    }

    let score = score_price_breadth(avg, Some(breadth_up), sector_up);
    let sign = if avg >= 0.0 { "+" } else { "" };
    let sector_text = match sector_up {
        Some(s) => format!(", {:.0}% of sectors up", s * 100.0),
        None => String::new(),
    };
    let detail = format!(
        "Index avg {sign}{avg:.2}%, {:.0}% of indices up{}.",
        breadth_up * 100.0,
        sector_text
    );
    let mut metrics = Map::new();
    metrics.insert("breadthUp".into(), value_from_f64(breadth_up));
    metrics.insert("avgChangePct".into(), value_from_f64(avg));
    metrics.insert("count".into(), json!(priced.len()));
    Ok(RawComponent {
        id: "price_breadth".into(),
        score: Some(score),
        as_of: newest,
        max_age_ms: MAX_AGE_PRICE_BREADTH,
        source: "JDDS IndexQuote + Asset sectors".into(),
        detail,
        confidence: Some(1.0),
        metrics: Some(metrics),
    })
}

async fn build_volatility(pool: &SqlitePool, market: &str) -> Result<RawComponent, sqlx::Error> {
    if market == "GLOBAL" || market == "US" {
        let row = sqlx::query(
            "SELECT price, updatedAt FROM IndexQuote WHERE symbol = ?1 AND price > 0 LIMIT 1",
        )
        .bind("^VIX")
        .fetch_optional(pool)
        .await?;
        if let Some(row) = row {
            let price: f64 = row.try_get("price").unwrap_or(0.0);
            let updated_at: Option<String> = row.try_get("updatedAt").ok().flatten();
            return Ok(RawComponent {
                id: "volatility".into(),
                score: score_volatility(Some(price)),
                as_of: opt_ms(updated_at),
                max_age_ms: MAX_AGE_VOLATILITY,
                source: "JDDS IndexQuote ^VIX".into(),
                detail: format!("^VIX at {price:.2}."),
                confidence: Some(1.0),
                metrics: None,
            });
        }
    }
    if let Ok(Some(row)) = sqlx::query(
        "SELECT payload, updatedAt FROM MacroSeries \
         WHERE source = ?1 AND seriesKey LIKE ?2 ORDER BY updatedAt DESC LIMIT 1",
    )
    .bind(VIX_SOURCE)
    .bind("%VIXCLS%")
    .fetch_optional(pool)
    .await
    {
        let payload: String = row.try_get("payload").unwrap_or_default();
        if let Ok(Value::Array(rows)) = serde_json::from_str::<Value>(&payload) {
            let last = rows.iter().rev().find(|r| {
                r.get("value")
                    .and_then(Value::as_f64)
                    .map(|v| v.is_finite())
                    .unwrap_or(false)
            });
            if let Some(last) = last {
                let vix = last.get("value").and_then(Value::as_f64).unwrap_or(0.0);
                let date = last.get("date").and_then(Value::as_str).unwrap_or("").to_string();
                let ts = parse_ms(&date)
                    .or_else(|| opt_ms(row.try_get("updatedAt").ok().flatten()));
                return Ok(RawComponent {
                    id: "volatility".into(),
                    score: score_volatility(Some(vix)),
                    as_of: ts,
                    max_age_ms: MAX_AGE_VOLATILITY,
                    source: format!("JDDS MacroSeries {VIX_SERIES}"),
                    detail: format!("VIX {vix:.2} as of {date}."),
                    confidence: Some(0.7),
                    metrics: None,
                });
            }
        }
    }
    Ok(RawComponent {
        id: "volatility".into(),
        score: None,
        as_of: None,
        max_age_ms: MAX_AGE_VOLATILITY,
        source: "JDDS".into(),
        detail: "No volatility index available for this scope.".into(),
        confidence: Some(0.0),
        metrics: None,
    })
}

fn parse_calendar_number(raw: &str) -> Option<f64> {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '%' | ',' | '$'))
        .collect();
    let t = cleaned.trim();
    let normalized = if t.starts_with('(') && t.ends_with(')') && t.len() >= 2 {
        format!("-{}", &t[1..t.len() - 1])
    } else {
        t.to_string()
    };
    let trimmed = normalized.trim();
    let n = if trimmed.is_empty() {
        0.0
    } else {
        trimmed.parse::<f64>().ok()?
    };
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

fn event_str(event: &Value, key: &str) -> Option<String> {
    event.get(key).and_then(|v| match v {
        Value::String(s) => Some(s.clone()),
        _ => None,
    })
}

async fn build_macro(root: &Path) -> (RawComponent, Vec<Value>) {
    let calendar = fetch_economic_calendar(root).await;
    build_macro_from_calendar(&calendar)
}

fn build_macro_from_calendar(calendar: &Value) -> (RawComponent, Vec<Value>) {
    let events = calendar
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let now = now_ms();
    let recent: Vec<(i64, &Value)> = events
        .iter()
        .filter_map(|e| {
            let ts = parse_ms(e.get("date").and_then(Value::as_str).unwrap_or(""))?;
            if ts <= now && now - ts <= MAX_AGE_MACRO_RISK {
                Some((ts, e))
            } else {
                None
            }
        })
        .collect();

    let mut surprises: Vec<MacroSurprise> = Vec::new();
    let mut drivers: Vec<Value> = Vec::new();
    for (ts, event) in &recent {
        let actual_raw = event_str(event, "actual");
        let forecast_raw = event_str(event, "forecast");
        let (Some(actual_raw), Some(forecast_raw)) = (actual_raw, forecast_raw) else {
            continue;
        };
        let (Some(actual), Some(forecast)) = (
            parse_calendar_number(&actual_raw),
            parse_calendar_number(&forecast_raw),
        ) else {
            continue;
        };
        let title = event_str(event, "title").unwrap_or_default();
        let lower = title.to_lowercase();
        let inflation = lower.contains("cpi")
            || lower.contains("inflation")
            || lower.contains("ppi")
            || lower.contains("hicp")
            || lower.contains("price");
        let polarity: f64 = if inflation { -1.0 } else { 1.0 };
        let importance = match event.get("importance").and_then(Value::as_str) {
            Some("high") => "high",
            Some("medium") => "medium",
            Some("low") => "low",
            _ => "medium",
        };
        surprises.push(MacroSurprise {
            actual,
            forecast,
            importance,
            polarity,
        });
        let country = event_str(event, "country").unwrap_or_default();
        let delta = (actual - forecast) * polarity;
        let sentiment = if delta > 0.0 {
            "bullish"
        } else if delta < 0.0 {
            "bearish"
        } else {
            "neutral"
        };
        drivers.push(json!({
            "headline": format!("{country} {title}: actual {actual_raw} vs forecast {forecast_raw}"),
            "source": "Economic calendar",
            "sentiment": sentiment,
            "at": value_from_f64(*ts as f64),
        }));
    }
    let score = score_macro_surprises(&surprises);
    let as_of = recent.iter().map(|(ts, _)| *ts).max();
    let detail = if !surprises.is_empty() {
        format!(
            "{} recent release{} scored vs forecast.",
            surprises.len(),
            if surprises.len() == 1 { "" } else { "s" }
        )
    } else {
        "No recent numeric releases with forecast/actual to score.".to_string()
    };
    let component = RawComponent {
        id: "macro_risk".into(),
        score,
        as_of,
        max_age_ms: MAX_AGE_MACRO_RISK,
        source: "JDDS economics calendar".into(),
        detail,
        confidence: Some(if surprises.is_empty() { 0.0 } else { 0.6 }),
        metrics: None,
    };
    (component, drivers)
}

fn normalize_headline(headline: &str) -> String {
    let lower = headline.to_lowercase();
    let cleaned: String = lower
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c.is_whitespace() {
                c
            } else {
                ' '
            }
        })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn build_news(
    pool: &SqlitePool,
    market: &str,
    now: i64,
) -> Result<(RawComponent, Vec<Value>), sqlx::Error> {
    let since = iso_from_ms(now - 48 * 3600 * 1000);
    let rows = sqlx::query(
        "SELECT source, headline, url, sentiment, tier, region, ticker, timestamp, category, dedupKey \
         FROM NewsItem WHERE timestamp >= ?1 ORDER BY timestamp DESC LIMIT 400",
    )
    .bind(&since)
    .fetch_all(pool)
    .await?;

    if rows.is_empty() {
        return Ok((
            RawComponent {
                id: "news_narrative".into(),
                score: None,
                as_of: None,
                max_age_ms: MAX_AGE_NEWS_NARRATIVE,
                source: "JDDS NewsItem".into(),
                detail: "No ingested news in the last 48h.".into(),
                confidence: Some(0.0),
                metrics: None,
            },
            Vec::new(),
        ));
    }

    let regions: HashSet<String> = market_news_regions(market)
        .into_iter()
        .map(str::to_string)
        .collect();
    let mut market_relevant: Vec<&sqlx::sqlite::SqliteRow> = Vec::new();
    for row in &rows {
        let region: Option<String> = row.try_get("region").ok().flatten();
        let include = match region.as_deref() {
            None | Some("") => true,
            Some(r) => regions.contains(&r.to_uppercase()),
        };
        if include {
            market_relevant.push(row);
        }
    }

    let mut seen_key: HashSet<String> = HashSet::new();
    let mut seen_headline: HashSet<String> = HashSet::new();
    let mut items: Vec<(String, Option<i64>, i64, f64)> = Vec::new();
    let mut drivers: Vec<Value> = Vec::new();
    for (idx, row) in market_relevant.iter().enumerate() {
        let dedup_key: String = row.try_get("dedupKey").unwrap_or_default();
        let headline: String = row.try_get("headline").unwrap_or_default();
        let norm = normalize_headline(&headline);
        if seen_key.contains(&dedup_key) || seen_headline.contains(&norm) {
            continue;
        }
        seen_key.insert(dedup_key);
        seen_headline.insert(norm);
        let timestamp_raw: String = row.try_get("timestamp").unwrap_or_default();
        let at = parse_ms(&timestamp_raw).unwrap_or(0);
        let category: String = row
            .try_get::<Option<String>, _>("category")
            .ok()
            .flatten()
            .unwrap_or_default()
            .to_uppercase();
        let on_market = matches!(
            category.as_str(),
            "MARKETS" | "ECONOMIC" | "CENTRAL BANKS" | "INFLATION"
        );
        let ticker: Option<String> = row.try_get("ticker").ok().flatten();
        let has_ticker = ticker.map(|t| !t.is_empty()).unwrap_or(false);
        let relevance = (if on_market { 1.0 } else { 0.7 }) * if has_ticker { 1.0 } else { 0.9 };
        let sentiment: String = row
            .try_get::<Option<String>, _>("sentiment")
            .ok()
            .flatten()
            .unwrap_or_else(|| "neutral".to_string());
        let tier: Option<i64> = row.try_get("tier").ok().flatten();
        items.push((sentiment.clone(), tier, at, relevance));
        if idx < 5 {
            let source: String = row.try_get("source").unwrap_or_default();
            let url: Option<String> = row.try_get("url").ok().flatten();
            drivers.push(json!({
                "headline": headline,
                "source": source,
                "url": url,
                "sentiment": sentiment,
                "at": value_from_f64(at as f64),
            }));
        }
    }

    let score = score_news(&items, now, 12.0);
    let first_ts = rows
        .first()
        .and_then(|r| r.try_get::<String, _>("timestamp").ok())
        .and_then(|s| parse_ms(&s));
    let mut tiers: HashSet<i64> = HashSet::new();
    for row in &rows {
        let tier: Option<i64> = row.try_get("tier").ok().flatten();
        tiers.insert(tier.unwrap_or(3));
    }
    let tier_count = tiers.len();
    let detail = format!(
        "{} deduped market headlines across {} source tier{}.",
        items.len(),
        tier_count,
        if tier_count == 1 { "" } else { "s" }
    );
    let confidence = (items.len() as f64 / 20.0).min(1.0);
    Ok((
        RawComponent {
            id: "news_narrative".into(),
            score,
            as_of: first_ts,
            max_age_ms: MAX_AGE_NEWS_NARRATIVE,
            source: "JDDS NewsItem (tier-weighted, recency-decayed)".into(),
            detail,
            confidence: Some(confidence),
            metrics: None,
        },
        drivers,
    ))
}

fn build_positioning() -> RawComponent {
    RawComponent {
        id: "positioning".into(),
        score: None,
        as_of: None,
        max_age_ms: MAX_AGE_POSITIONING,
        source: "JDDS (AAII not ingested)".into(),
        detail: "No positioning survey (e.g. AAII) ingested. Positioned as a slow, potentially contrarian input when available.".into(),
        confidence: Some(0.0),
        metrics: None,
    }
}

struct Components {
    raw: Vec<RawComponent>,
    drivers: Vec<Value>,
}

async fn build_components(pool: &SqlitePool, root: &Path, market: &str) -> Result<Components, String> {
    let price = build_price_breadth(pool, market)
        .await
        .map_err(|e| e.to_string())?;
    let volatility = build_volatility(pool, market)
        .await
        .map_err(|e| e.to_string())?;
    let (macro_component, macro_drivers) = build_macro(root).await;
    let (news_component, news_drivers) = build_news(pool, market, now_ms())
        .await
        .map_err(|e| e.to_string())?;
    let positioning = build_positioning();
    let mut drivers = news_drivers;
    drivers.extend(macro_drivers);
    drivers.truncate(6);
    Ok(Components {
        raw: vec![
            price,
            volatility,
            macro_component,
            news_component,
            positioning,
        ],
        drivers,
    })
}

/* ------------------------------------------------------------ component cache */

struct CacheEntry {
    at: Instant,
    components: Components,
}

fn component_cache() -> &'static Mutex<HashMap<String, CacheEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn rebuilding() -> &'static Mutex<HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

fn start_background_rebuild(db: JddsDb, root: PathBuf, market: String) {
    {
        let mut set = rebuilding().lock().unwrap_or_else(|e| e.into_inner());
        if !set.insert(market.clone()) {
            return;
        }
    }
    tokio::spawn(async move {
        let pool = db.pool().clone();
        if let Ok(data) = build_components(&pool, &root, &market).await {
            let mut cache = component_cache().lock().unwrap_or_else(|e| e.into_inner());
            if cache.len() >= 64 && !cache.contains_key(&market) {
                cache.clear();
            }
            cache.insert(
                market.clone(),
                CacheEntry {
                    at: Instant::now(),
                    components: data,
                },
            );
        }
        let mut set = rebuilding().lock().unwrap_or_else(|e| e.into_inner());
        set.remove(&market);
    });
}

async fn get_components(
    db: &JddsDb,
    root: &Path,
    market: &str,
) -> Result<Components, String> {
    let hit = {
        let cache = component_cache().lock().unwrap_or_else(|e| e.into_inner());
        cache.get(market).map(|entry| {
            let fresh = entry.at.elapsed().as_millis() < COMPONENT_TTL_MS;
            let raw = entry
                .components
                .raw
                .iter()
                .map(|r| RawComponent {
                    id: r.id.clone(),
                    score: r.score,
                    as_of: r.as_of,
                    max_age_ms: r.max_age_ms,
                    source: r.source.clone(),
                    detail: r.detail.clone(),
                    confidence: r.confidence,
                    metrics: r.metrics.clone(),
                })
                .collect();
            (
                fresh,
                Components {
                    raw,
                    drivers: entry.components.drivers.clone(),
                },
            )
        })
    };
    if let Some((fresh, data)) = hit {
        if fresh {
            return Ok(data);
        }
        start_background_rebuild(db.clone(), root.to_path_buf(), market.to_string());
        return Ok(data);
    }
    let pool = db.pool();
    let data = build_components(pool, root, market).await?;
    {
        let mut cache = component_cache().lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() >= 64 && !cache.contains_key(market) {
            cache.clear();
        }
        cache.insert(
            market.to_string(),
            CacheEntry {
                at: Instant::now(),
                components: Components {
                    raw: data
                        .raw
                        .iter()
                        .map(|r| RawComponent {
                            id: r.id.clone(),
                            score: r.score,
                            as_of: r.as_of,
                            max_age_ms: r.max_age_ms,
                            source: r.source.clone(),
                            detail: r.detail.clone(),
                            confidence: r.confidence,
                            metrics: r.metrics.clone(),
                        })
                        .collect(),
                    drivers: data.drivers.clone(),
                },
            },
        );
    }
    Ok(data)
}

/* ------------------------------------------------------------ route */

async fn get_regime(
    State(state): State<RegimeState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let scope = match params.get("scope").map(String::as_str) {
        Some("us") => "us",
        Some("global") => "global",
        Some("selected") => "selected",
        _ => "selected",
    };
    let selected_raw = params
        .get("market")
        .cloned()
        .unwrap_or_else(|| "US".to_string())
        .to_uppercase();
    let selected_market = to_market_id(&selected_raw);
    let market = if scope == "global" {
        "GLOBAL".to_string()
    } else {
        resolve_regime_market(scope, Some(&selected_market))
    };
    let benchmark_target = if market == "GLOBAL" { "US" } else { &market };
    let benchmark = benchmark_for(benchmark_target);
    let now = now_ms();

    match get_components(&state.db, &state.root, &market).await {
        Ok(components) => {
            let result = assemble_regime(
                scope,
                &market,
                benchmark,
                components.raw,
                components.drivers,
                now,
            );
            Json(result).into_response()
        }
        Err(_) => {
            let result = assemble_regime(
                scope,
                &market,
                benchmark,
                vec![RawComponent {
                    id: "price_breadth".into(),
                    score: None,
                    as_of: None,
                    max_age_ms: MAX_AGE_PRICE_BREADTH,
                    source: "JDDS".into(),
                    detail: "Regime read failed.".into(),
                    confidence: Some(0.0),
                    metrics: None,
                }],
                Vec::new(),
                now,
            );
            (axum::http::StatusCode::INTERNAL_SERVER_ERROR, Json(result)).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal_trades::new_id;

    const NOW: i64 = 1_767_614_400_000; // 2026-01-05T12:00:00Z
    const MIN: i64 = 60_000;

    fn raw(id: &str, score: Option<f64>, as_of: Option<i64>, max_age: i64, metrics: Option<Map<String, Value>>) -> RawComponent {
        RawComponent {
            id: id.into(),
            score,
            as_of,
            max_age_ms: max_age,
            source: "test".into(),
            detail: "test".into(),
            confidence: None,
            metrics,
        }
    }

    fn comp<'a>(result: &'a Value, id: &str) -> &'a Value {
        result["components"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap()
    }

    #[test]
    fn pure_scorers_match_typescript() {
        assert_eq!(resolve_regime_market("selected", Some("pk")), "PK");
        assert_eq!(resolve_regime_market("selected", None), "US");
        assert_eq!(resolve_regime_market("us", Some("PK")), "US");
        assert_eq!(resolve_regime_market("global", Some("PK")), "GLOBAL");
        assert_eq!(tanh_score(0.0, 1.5), 0.0);
        assert!(tanh_score(1.5, 1.5) > 0.7);
        assert!(tanh_score(-1.5, 1.5) < -0.7);
        assert!(tanh_score(100.0, 1.5) <= 1.0);
        assert_eq!(tanh_score(f64::NAN, 1.5), 0.0);
        assert!(score_price_breadth(1.2, Some(0.9), Some(0.8)) > 0.35);
        assert!(score_price_breadth(-1.2, Some(0.1), Some(0.2)) < -0.35);
        assert!(score_price_breadth(0.8, None, None).is_finite());
        assert_eq!(score_volatility(None), None);
        assert_eq!(score_volatility(Some(0.0)), None);
        assert!(score_volatility(Some(12.0)).unwrap() > 0.0);
        assert_eq!(score_volatility(Some(20.0)), Some(0.0));
        assert!(score_volatility(Some(32.0)).unwrap() < -0.5);
        assert_eq!(score_macro_surprises(&[]), None);
        assert!(score_macro_surprises(&[MacroSurprise {
            actual: 2.5,
            forecast: 2.0,
            importance: "high",
            polarity: 1.0
        }])
        .unwrap()
            > 0.0);
        assert!(score_macro_surprises(&[MacroSurprise {
            actual: 4.0,
            forecast: 3.0,
            importance: "high",
            polarity: -1.0
        }])
        .unwrap()
            < 0.0);
        assert_eq!(
            market_news_regions("US"),
            vec!["US", "GLOBAL"]
        );
        assert!(market_news_regions("IN").contains(&"INDIA"));
        assert!(market_news_regions("GLOBAL").contains(&"US"));
        assert_eq!(format_age(Some(0)), "just now");
        assert_eq!(format_age(Some(5 * MIN)), "5m ago");
        assert_eq!(format_age(Some(3 * 3_600_000)), "3h ago");
        assert_eq!(format_age(Some(2 * 86_400_000)), "2d ago");
    }

    #[test]
    fn score_news_weights_tier_recency_and_neutral() {
        assert_eq!(score_news(&[], NOW, 12.0), None);
        let fresh_wire = score_news(
            &[
                ("bullish".into(), Some(1), NOW, 1.0),
                ("bearish".into(), Some(4), NOW - 36 * 3_600_000, 1.0),
            ],
            NOW,
            12.0,
        )
        .unwrap();
        assert!(fresh_wire > 0.0);
        let fresh_vs_same = score_news(
            &[
                ("bullish".into(), Some(2), NOW, 1.0),
                ("bearish".into(), Some(2), NOW - 36 * 3_600_000, 1.0),
            ],
            NOW,
            12.0,
        )
        .unwrap();
        assert!(fresh_vs_same > 0.0);
        assert_eq!(
            score_news(
                &[
                    ("bullish".into(), Some(2), NOW, 1.0),
                    ("bearish".into(), Some(2), NOW, 1.0)
                ],
                NOW,
                12.0
            ),
            Some(0.0)
        );
        let neutral = score_news(&[("neutral".into(), Some(1), NOW, 1.0)], NOW, 12.0).unwrap();
        assert_eq!(neutral, 0.0);
    }

    #[test]
    fn assemble_re_normalizes_excludes_stale_and_classifies() {
        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.5), Some(NOW), 10 * MIN, None),
                raw("volatility", None, None, 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(comp(&r, "price_breadth")["usedWeight"], 1);
        assert_eq!(comp(&r, "volatility")["available"], false);

        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.5), Some(NOW), 10 * MIN, None),
                raw("news_narrative", Some(0.9), Some(NOW - 10 * MIN), 5 * MIN, None),
            ],
            vec![],
            NOW,
        );
        let news = comp(&r, "news_narrative");
        assert_eq!(news["stale"], true);
        assert_eq!(news["available"], false);
        assert_eq!(news["usedWeight"], 0);

        let full = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.5), Some(NOW), 10 * MIN, None),
                raw("volatility", Some(0.2), Some(NOW), 10 * MIN, None),
                raw("news_narrative", Some(0.1), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        let partial = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.5), Some(NOW), 10 * MIN, None),
                raw("volatility", None, None, 10 * MIN, None),
                raw("news_narrative", None, None, 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert!(partial["coverage"].as_f64().unwrap() < full["coverage"].as_f64().unwrap());
        assert!(partial["confidence"].as_f64().unwrap() < full["confidence"].as_f64().unwrap());

        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", None, None, 10 * MIN, None),
                raw("news_narrative", Some(0.8), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "unavailable");
        assert_eq!(r["score"], Value::Null);
        assert_eq!(r["confidence"], 0);
        assert_eq!(r["coreAvailable"], false);
    }

    #[test]
    fn assemble_classifies_taxonomy() {
        let mut wide = Map::new();
        wide.insert("breadthUp".into(), json!(0.75));
        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.8), Some(NOW), 10 * MIN, Some(wide)),
                raw("volatility", Some(0.4), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "risk_on_broadening");

        let mut narrow = Map::new();
        narrow.insert("breadthUp".into(), json!(0.3));
        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.6), Some(NOW), 10 * MIN, Some(narrow)),
                raw("volatility", Some(0.2), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "fragile_rally");

        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![raw("price_breadth", Some(-0.7), Some(NOW), 10 * MIN, None)],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "risk_off");

        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.1), Some(NOW), 10 * MIN, None),
                raw("volatility", Some(-0.8), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "risk_off");

        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.05), Some(NOW), 10 * MIN, None),
                raw("news_narrative", Some(-0.8), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "narrative_shock");

        let r = assemble_regime(
            "us",
            "US",
            None,
            vec![
                raw("price_breadth", Some(0.1), Some(NOW), 10 * MIN, None),
                raw("volatility", Some(0.0), Some(NOW), 10 * MIN, None),
                raw("news_narrative", Some(-0.1), Some(NOW), 10 * MIN, None),
            ],
            vec![],
            NOW,
        );
        assert_eq!(r["regime"], "mixed");
    }

    async fn setup_regime_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-regime-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE IndexQuote (id TEXT PRIMARY KEY, marketId TEXT, symbol TEXT, name TEXT, price REAL, change REAL, changePct REAL, updatedAt TEXT)",
            "CREATE TABLE Asset (id TEXT PRIMARY KEY, marketId TEXT, symbol TEXT, sector TEXT, isActive INTEGER, name TEXT, createdAt TEXT)",
            "CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL, changePct REAL)",
            "CREATE TABLE MacroSeries (id TEXT PRIMARY KEY, cacheKey TEXT, source TEXT, seriesKey TEXT, payload TEXT, fetchedAt TEXT, updatedAt TEXT)",
            "CREATE TABLE NewsItem (id TEXT PRIMARY KEY, source TEXT, headline TEXT, summary TEXT, sentiment TEXT, timestamp TEXT, url TEXT, category TEXT, region TEXT, tier INTEGER, ticker TEXT, dedupKey TEXT)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    #[tokio::test]
    async fn components_build_from_jdds_and_calendar() {
        let (db, path) = setup_regime_db().await;
        let now_iso = iso_from_ms(now_ms());
        for (id, market, symbol, price, pct) in [
            ("q1", "US", "^GSPC", 5000.0, 1.2),
            ("q2", "US", "^DJI", 40000.0, 0.8),
            ("q3", "US", "BTC-USD", 90000.0, 5.0),
            ("q4", "VIX", "^VIX", 15.0, -5.0),
        ] {
            sqlx::query(
                "INSERT INTO IndexQuote (id, marketId, symbol, name, price, change, changePct, updatedAt) \
                 VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7)",
            )
            .bind(id)
            .bind(market)
            .bind(symbol)
            .bind(price)
            .bind(pct)
            .bind(pct)
            .bind(&now_iso)
            .execute(db.pool())
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO NewsItem (id, source, headline, sentiment, timestamp, url, category, region, tier, dedupKey) \
             VALUES ('n1','Wire','Markets rally on earnings','bullish',?1,'https://example.com/1','MARKETS','US',1,'k1'), \
                    ('n2','Wire','Duplicate rally story!','bullish',?1,'https://example.com/2','MARKETS','US',1,'k2'), \
                    ('n3','Wire','World news','neutral',?1,NULL,'GEOPOLITICS','EU',2,'k3')",
        )
        .bind(&now_iso)
        .execute(db.pool())
        .await
        .unwrap();

        let pool = db.pool();
        let price = build_price_breadth(pool, "US").await.unwrap();
        assert_eq!(price.score.is_some(), true);
        let metrics = price.metrics.as_ref().unwrap();
        assert_eq!(metrics["count"], 2);
        assert!((metrics["breadthUp"].as_f64().unwrap() - 1.0).abs() < 1e-9);
        // HEDGES (BTC-USD) excluded from priced set; all rows still contribute to asOf.
        assert!(price.as_of.is_some());

        let vol = build_volatility(pool, "US").await.unwrap();
        assert!(vol.score.unwrap() > 0.0);
        assert_eq!(vol.source, "JDDS IndexQuote ^VIX");

        let (news, drivers) = build_news(pool, "US", now_ms()).await.unwrap();
        assert!(news.score.is_some());
        // US-relevant rows: n1/n2 (US) kept, n3 (EU) filtered out.
        assert!(news
            .detail
            .contains("2 deduped market headlines across 2 source tiers."));
        assert_eq!(drivers.len(), 2);

        let calendar = json!({"events": [{
            "date": now_iso,
            "country": "US",
            "title": "US CPI",
            "importance": "high",
            "actual": "3.4%",
            "forecast": "3.0%"
        }]});
        let (macro_component, macro_drivers) = build_macro_from_calendar(&calendar);
        assert!(macro_component.score.unwrap() < 0.0);
        assert_eq!(macro_drivers[0]["sentiment"], "bearish");
        assert_eq!(macro_drivers[0]["source"], "Economic calendar");

        let result = assemble_regime(
            "us",
            "US",
            Some("^GSPC"),
            vec![price, vol, macro_component, news, build_positioning()],
            vec![],
            now_ms(),
        );
        assert_eq!(result["scope"], "us");
        assert_eq!(result["market"], "US");
        assert_eq!(result["source"], "jdds");
        assert_eq!(result["benchmarkSymbol"], "^GSPC");
        assert_eq!(result["coreAvailable"], true);
        assert_eq!(result["components"].as_array().unwrap().len(), 5);
        assert_eq!(result["regime"], "risk_on_broadening");

        // Non-US market with no IndexQuote data yields an honest UNAVAILABLE.
        let pk_price = build_price_breadth(pool, "PK").await.unwrap();
        assert!(pk_price.score.is_none());
        let result = assemble_regime(
            "selected",
            "PK",
            None,
            vec![pk_price, build_positioning()],
            vec![],
            now_ms(),
        );
        assert_eq!(result["regime"], "unavailable");
        assert_eq!(result["score"], Value::Null);
        assert_eq!(result["coreAvailable"], false);

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
