//! Native `GET /api/stocks/{symbol}/verification`.
//!
//! Mirrors `src/lib/stock-intelligence/verification.ts` and
//! `src/app/api/stocks/[symbol]/verification/route.ts`. Search results are
//! pointers: official hosts verify, two independent reputable results
//! corroborate, snippets can corroborate a quote but never verify it.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use futures_util::future::join_all;
use serde_json::{json, Value};

use crate::journal_trades::{iso_from_ms, now_ms};
use crate::web_search::{configured_search_providers, search_web, SearchResult};

const CACHE_TTL_MS: i64 = 30 * 60 * 1000;

#[derive(Clone)]
struct StockVerificationState {
    db: JddsDb,
}

pub fn build_stock_verification_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/stocks/{symbol}/verification", get(get_verification))
        .with_state(StockVerificationState { db })
}

/* ------------------------------------------------------------ helpers */

fn client_key(headers: &HeaderMap) -> String {
    if let Some(v) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = v.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    if let Some(v) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let t = v.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown");
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        if (8..=64).contains(&tab.len())
            && tab.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return format!("{host}:{tab}");
        }
    }
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host.to_string()
    }
}

fn rate_buckets() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate(key: &str, limit: u32, window: Duration) -> Result<(), u64> {
    let now = Instant::now();
    let mut buckets = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entry = buckets.entry(key.to_string()).or_insert((0, now));
    if now.duration_since(entry.1) >= window {
        entry.0 = 0;
        entry.1 = now;
    }
    entry.0 += 1;
    if entry.0 > limit {
        let remaining = window.saturating_sub(now.duration_since(entry.1)).as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    Ok(())
}

fn format_js_number(v: f64) -> String {
    if v.is_nan() {
        return "NaN".to_string();
    }
    if v == 0.0 {
        return "0".to_string();
    }
    if v.fract() == 0.0 && v.abs() < 1e21 {
        return format!("{v:.0}");
    }
    format!("{v}")
}

/* ------------------------------------------------------------ pure verification rules */

#[derive(Clone, Debug)]
pub(crate) struct SearchItem {
    pub title: Option<String>,
    pub url: Option<String>,
    pub snippet: Option<String>,
}

impl From<&SearchResult> for SearchItem {
    fn from(r: &SearchResult) -> Self {
        SearchItem {
            title: Some(r.title.clone()),
            url: Some(r.url.clone()),
            snippet: Some(r.snippet.clone()),
        }
    }
}

#[derive(Clone, Debug)]
struct Evidence {
    title: String,
    url: String,
    snippet: String,
    host: String,
    official: bool,
}

impl Evidence {
    fn to_json(&self) -> Value {
        json!({
            "title": self.title,
            "url": self.url,
            "snippet": self.snippet,
            "host": self.host,
            "official": self.official,
        })
    }
}

#[derive(Clone, Debug)]
struct Check {
    id: &'static str,
    label: String,
    state: &'static str,
    detail: String,
    evidence: Vec<Evidence>,
}

impl Check {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "label": self.label,
            "state": self.state,
            "detail": self.detail,
            "evidence": self.evidence.iter().map(Evidence::to_json).collect::<Vec<_>>(),
        })
    }
}

fn official_domains_for_market(market: &str) -> Vec<&'static str> {
    match market.trim().to_uppercase().as_str() {
        "US" => vec!["sec.gov", "nyse.com", "nasdaq.com", "otcmarkets.com"],
        "IN" => vec!["nseindia.com", "bseindia.com", "sebi.gov.in", "rbi.org.in"],
        "UK" => vec!["londonstockexchange.com", "companieshouse.gov.uk", "fca.org.uk"],
        "AE" => vec!["dfm.ae", "adx.ae", "sca.gov.ae"],
        "PK" => vec!["psx.com.pk", "secp.gov.pk", "sbp.org.pk"],
        "SA" => vec!["saudiexchange.sa", "cma.org.sa"],
        "CN" => vec!["sse.com.cn", "szse.cn", "csrc.gov.cn"],
        "HK" => vec!["hkex.com.hk", "hkexnews.hk", "sfc.hk"],
        "JP" => vec!["jpx.co.jp", "edinet-fsa.go.jp", "fsa.go.jp"],
        "KR" => vec!["krx.co.kr", "kind.krx.co.kr", "fss.or.kr"],
        "TW" => vec!["twse.com.tw", "tpex.org.tw", "fsc.gov.tw"],
        "DE" => vec!["deutsche-boerse.com", "bafin.de"],
        "FR" => vec!["euronext.com", "amf-france.org"],
        "NL" => vec!["euronext.com", "afm.nl"],
        "CA" => vec!["tmx.com", "sedar.com", "osc.ca"],
        "AU" => vec!["asx.com.au", "asic.gov.au"],
        "BR" => vec!["b3.com.br", "cvm.gov.br"],
        "MX" => vec!["bmv.com.mx", "cnbv.gob.mx"],
        "SG" => vec!["sgx.com", "mas.gov.sg"],
        "MY" => vec!["bursamalaysia.com", "sc.com.my"],
        "ID" => vec!["idx.co.id", "ojk.go.id"],
        "TH" => vec!["set.or.th", "sec.or.th"],
        "VN" => vec!["hsx.vn", "hnx.vn", "ssc.gov.vn"],
        "TR" => vec!["borsaistanbul.com", "spk.gov.tr"],
        "ZA" => vec!["jse.co.za", "fsca.co.za"],
        "NG" => vec!["ngxgroup.com", "sec.gov.ng"],
        "EG" => vec!["egx.com.eg", "fra.gov.eg"],
        "CRYPTO" => vec!["sec.gov", "cftc.gov", "coinbase.com", "binance.com"],
        "GLOBAL" => vec!["sec.gov", "worldbank.org", "imf.org"],
        _ => vec!["sec.gov"],
    }
}

fn host_of(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(parsed) => parsed
            .host_str()
            .unwrap_or("")
            .trim_start_matches("www.")
            .to_lowercase(),
        Err(_) => String::new(),
    }
}

fn is_official_host(host: &str, domains: &[&str]) -> bool {
    let clean = host.to_lowercase();
    domains
        .iter()
        .any(|d| clean == *d || clean.ends_with(&format!(".{d}")))
}

fn normalize_name(value: Option<&str>) -> String {
    let lower = value.unwrap_or("").to_lowercase().replace('&', " and ");
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    for ch in lower.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            current.push(ch);
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    let stop = [
        "inc",
        "corp",
        "corporation",
        "company",
        "co",
        "ltd",
        "limited",
        "plc",
        "llc",
        "ag",
        "sa",
        "nv",
        "bv",
        "holding",
        "holdings",
        "group",
        "the",
    ];
    tokens
        .into_iter()
        .filter(|t| !stop.contains(&t.as_str()))
        .collect::<Vec<_>>()
        .join(" ")
}

fn name_tokens(name: Option<&str>) -> Vec<String> {
    normalize_name(name)
        .split_whitespace()
        .filter(|t| t.len() >= 3)
        .map(str::to_string)
        .collect()
}

fn to_evidence(results: &[SearchItem], domains: &[&str]) -> Vec<Evidence> {
    results
        .iter()
        .filter_map(|r| {
            let url = r.url.clone().filter(|u| !u.is_empty())?;
            let host = host_of(&url);
            Some(Evidence {
                title: r
                    .title
                    .clone()
                    .filter(|t| !t.is_empty())
                    .unwrap_or_else(|| url.clone()),
                url,
                snippet: r.snippet.clone().unwrap_or_default(),
                official: is_official_host(&host, domains),
                host,
            })
        })
        .collect()
}

fn mentions_symbol(evidence: &Evidence, symbol: &str) -> bool {
    let needle = symbol.trim().to_lowercase();
    if needle.is_empty() {
        return false;
    }
    let text = format!("{} {}", evidence.title, evidence.snippet).to_lowercase();
    let bytes = text.as_bytes();
    let nbytes = needle.as_bytes();
    let mut i = 0usize;
    while i + nbytes.len() <= bytes.len() {
        if &bytes[i..i + nbytes.len()] == nbytes {
            let left_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let right_idx = i + nbytes.len();
            let right_ok = right_idx == bytes.len() || !bytes[right_idx].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
        }
        i += 1;
    }
    false
}

fn mentions_name(evidence: &Evidence, tokens: &[String]) -> bool {
    if tokens.is_empty() {
        return false;
    }
    let text = format!("{} {}", evidence.title, evidence.snippet).to_lowercase();
    let hits = tokens.iter().filter(|t| text.contains(t.as_str())).count();
    hits >= tokens.len().min(2)
}

fn extract_prices(text: &str) -> Vec<f64> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < chars.len() {
        if !chars[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        let mut digits = 0usize;
        while i < chars.len() && chars[i].is_ascii_digit() && digits < 7 {
            i += 1;
            digits += 1;
        }
        // If more than 7 digits follow, the regex would instead start later;
        // advance and continue scanning from the next character.
        if i < chars.len() && chars[i].is_ascii_digit() {
            i = start + 1;
            continue;
        }
        let mut end = i;
        if end < chars.len() && (chars[end] == '.' || chars[end] == ',') {
            let mut j = end + 1;
            let mut frac = 0usize;
            while j < chars.len() && chars[j].is_ascii_digit() && frac < 4 {
                j += 1;
                frac += 1;
            }
            if frac > 0 {
                end = j;
            }
        }
        let raw: String = chars[start..end].iter().collect();
        let cleaned = raw.replace(',', "");
        if let Ok(v) = cleaned.parse::<f64>() {
            if v.is_finite() && v > 0.0 {
                out.push(v);
            }
        }
        i = end.max(start + 1);
    }
    out
}

fn quote_corroborated(evidence: &[Evidence], price: Option<f64>) -> (&'static str, String) {
    let Some(price) = price.filter(|p| p.is_finite() && *p > 0.0) else {
        return (
            "UNVERIFIED",
            "No provider price was supplied for a cross-check.".to_string(),
        );
    };
    for item in evidence {
        let numbers = extract_prices(&format!("{} {}", item.title, item.snippet));
        if numbers.iter().any(|v| (v / price - 1.0).abs() <= 0.02) {
            let p = format_js_number(price);
            return if item.official {
                (
                    "VERIFIED",
                    format!("Official source reports a price within 2% of the provider quote ({p})."),
                )
            } else {
                (
                    "CORROBORATED",
                    format!("Search snippets report a price within 2% of the provider quote ({p}); snippets are not authoritative."),
                )
            };
        }
    }
    (
        "UNVERIFIED",
        "No retrieved result independently reports the provider quote.".to_string(),
    )
}

fn identity_check(
    results: &[SearchItem],
    symbol: &str,
    company_name: Option<&str>,
    domains: &[&str],
) -> Check {
    let evidence = to_evidence(results, domains);
    let tokens = name_tokens(company_name);
    let matches: Vec<Evidence> = evidence
        .iter()
        .filter(|e| mentions_symbol(e, symbol) || mentions_name(e, &tokens))
        .cloned()
        .collect();
    let official: Vec<Evidence> = matches.iter().filter(|e| e.official).cloned().collect();
    if !official.is_empty() {
        let detail = match company_name {
            Some(name) => format!("Official source confirms {symbol} / {name}."),
            None => format!("Official source confirms {symbol}."),
        };
        return Check {
            id: "identity",
            label: "Company identity".into(),
            state: "VERIFIED",
            detail,
            evidence: official.into_iter().take(3).collect(),
        };
    }
    if matches.len() >= 2 {
        return Check {
            id: "identity",
            label: "Company identity".into(),
            state: "CORROBORATED",
            detail: "Two or more independent results reference this symbol/company; no official host was retrieved.".into(),
            evidence: matches.into_iter().take(3).collect(),
        };
    }
    if matches.len() == 1 {
        return Check {
            id: "identity",
            label: "Company identity".into(),
            state: "UNVERIFIED",
            detail: "Only one retrieved result references this symbol/company.".into(),
            evidence: matches,
        };
    }
    Check {
        id: "identity",
        label: "Company identity".into(),
        state: "UNAVAILABLE",
        detail: "No retrieved result confirmed this symbol/company identity.".into(),
        evidence: evidence.into_iter().take(2).collect(),
    }
}

fn listing_check(
    results: &[SearchItem],
    domain_results: &[SearchItem],
    symbol: &str,
    market: &str,
    domains: &[&str],
) -> Check {
    let combined: Vec<SearchItem> = domain_results
        .iter()
        .chain(results.iter())
        .cloned()
        .collect();
    let evidence = to_evidence(&combined, domains);
    let official: Vec<Evidence> = evidence
        .iter()
        .filter(|e| e.official && mentions_symbol(e, symbol))
        .cloned()
        .collect();
    let label = format!("Listing / {market}");
    if !official.is_empty() {
        return Check {
            id: "listing",
            label,
            state: "VERIFIED",
            detail: format!("Official exchange or regulator source references {symbol}."),
            evidence: official.into_iter().take(3).collect(),
        };
    }
    let symbol_results: Vec<Evidence> = evidence
        .iter()
        .filter(|e| mentions_symbol(e, symbol))
        .cloned()
        .collect();
    if !symbol_results.is_empty() {
        return Check {
            id: "listing",
            label,
            state: "CORROBORATED",
            detail: "Search results reference the ticker, but no official exchange/regulator page was retrieved.".into(),
            evidence: symbol_results.into_iter().take(3).collect(),
        };
    }
    Check {
        id: "listing",
        label,
        state: "UNVERIFIED",
        detail: "Could not confirm the listing from retrieved results.".into(),
        evidence: evidence.into_iter().take(2).collect(),
    }
}

fn filing_like(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("filing")
        || lower.contains("annual report")
        || lower.contains("10k")
        || lower.contains("10-k")
        || lower.contains("20f")
        || lower.contains("20-f")
        || lower.contains("results")
}

fn filing_like_strict(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("filing")
        || lower.contains("annual report")
        || lower.contains("10k")
        || lower.contains("10-k")
        || lower.contains("20f")
        || lower.contains("20-f")
        || lower.contains("earnings")
        || lower.contains("results")
}

fn filings_check(
    results: &[SearchItem],
    domain_results: &[SearchItem],
    symbol: &str,
    domains: &[&str],
) -> Check {
    let combined: Vec<SearchItem> = domain_results
        .iter()
        .chain(results.iter())
        .cloned()
        .collect();
    let evidence = to_evidence(&combined, domains);
    let official: Vec<Evidence> = evidence
        .iter()
        .filter(|e| {
            e.official
                && (mentions_symbol(e, symbol)
                    || filing_like(&format!("{} {}", e.title, e.snippet)))
        })
        .cloned()
        .collect();
    if !official.is_empty() {
        return Check {
            id: "filings",
            label: "Filings & reports".into(),
            state: "VERIFIED",
            detail: "An official filing/regulator source was retrieved.".into(),
            evidence: official.into_iter().take(3).collect(),
        };
    }
    let filing_like_items: Vec<Evidence> = evidence
        .iter()
        .filter(|e| filing_like_strict(&format!("{} {}", e.title, e.snippet)))
        .cloned()
        .collect();
    if !filing_like_items.is_empty() {
        return Check {
            id: "filings",
            label: "Filings & reports".into(),
            state: "CORROBORATED",
            detail: "Filing-like results were retrieved, but not from an official host.".into(),
            evidence: filing_like_items.into_iter().take(3).collect(),
        };
    }
    Check {
        id: "filings",
        label: "Filings & reports".into(),
        state: "UNVERIFIED",
        detail: "No filing source was retrieved for this symbol.".into(),
        evidence: evidence.into_iter().take(2).collect(),
    }
}

fn quote_check(
    results: &[SearchItem],
    symbol: &str,
    price: Option<f64>,
    domains: &[&str],
) -> Check {
    let evidence: Vec<Evidence> = to_evidence(results, domains)
        .into_iter()
        .filter(|e| mentions_symbol(e, symbol) || !extract_prices(&e.snippet).is_empty())
        .collect();
    let (state, detail) = quote_corroborated(&evidence, price);
    Check {
        id: "quote",
        label: "Quote cross-check".into(),
        state,
        detail,
        evidence: evidence.into_iter().take(3).collect(),
    }
}

fn build_verification_queries(
    symbol: &str,
    company_name: Option<&str>,
    market: &str,
) -> [(&'static str, String); 4] {
    let subject = match company_name {
        Some(name) => format!("\"{name}\""),
        None => symbol.to_string(),
    };
    let domains = official_domains_for_market(market);
    let site = domains.first().copied().unwrap_or("sec.gov");
    let name = company_name.unwrap_or("");
    let listing = format!("site:{site} {symbol} {name}").trim().to_string();
    let identity = format!("{subject} {symbol} official investor relations");
    let filings = format!("{subject} {symbol} annual report filing {site}");
    let quote = format!("{symbol} {name} stock price").trim().to_string();
    [
        ("identity", identity),
        ("listing", listing),
        ("filings", filings),
        ("quote", quote),
    ]
}

fn overall_state(checks: &[Check]) -> &'static str {
    if checks.iter().any(|c| c.state == "CONFLICTED") {
        return "CONFLICTED";
    }
    if !checks.is_empty() && checks.iter().all(|c| c.state == "VERIFIED") {
        return "VERIFIED";
    }
    if checks
        .iter()
        .any(|c| c.state == "VERIFIED" || c.state == "CORROBORATED")
    {
        return "CORROBORATED";
    }
    if !checks.is_empty() && checks.iter().all(|c| c.state == "UNAVAILABLE") {
        return "UNAVAILABLE";
    }
    "UNVERIFIED"
}

/* ------------------------------------------------------------ verify */

async fn search_items(providers: &[crate::web_search::Provider], query: &str) -> Vec<SearchItem> {
    let outcome = search_web(providers, query, 6).await;
    outcome.results.iter().map(SearchItem::from).collect()
}

async fn verify(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    market: &str,
    company_name: Option<String>,
    price: Option<f64>,
) -> Value {
    let domains = official_domains_for_market(market);
    let queries = build_verification_queries(symbol, company_name.as_deref(), market);
    let (providers, _) = configured_search_providers(pool).await;
    let results = join_all(
        queries
            .iter()
            .map(|(_, q)| search_items(&providers, q.as_str())),
    )
    .await;
    let identity = results[0].clone();
    let listing = results[1].clone();
    let filings = results[2].clone();
    let quote = results[3].clone();

    let mut warnings: Vec<&'static str> = Vec::new();
    if identity.is_empty() {
        warnings.push("Identity search returned no results.");
    }
    if listing.is_empty() {
        warnings.push("Official listing search returned no results.");
    }
    if filings.is_empty() {
        warnings.push("Filing search returned no results.");
    }
    if quote.is_empty() {
        warnings.push("Quote cross-check search returned no results.");
    }

    let checks = vec![
        identity_check(&identity, symbol, company_name.as_deref(), &domains),
        listing_check(&identity, &listing, symbol, market, &domains),
        filings_check(&identity, &filings, symbol, &domains),
        quote_check(&quote, symbol, price, &domains),
    ];
    let available = checks.iter().any(|c| !c.evidence.is_empty());
    let overall = overall_state(&checks);
    json!({
        "available": available,
        "symbol": symbol,
        "market": market,
        "companyName": company_name,
        "generatedAt": iso_from_ms(now_ms()),
        "overall": overall,
        "checks": checks.iter().map(Check::to_json).collect::<Vec<_>>(),
        "warnings": warnings,
    })
}

/* ------------------------------------------------------------ route */

fn cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key_locks() -> &'static Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn get_verification(
    State(state): State<StockVerificationState>,
    Path(raw_symbol): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let symbol = raw_symbol.trim().to_uppercase();
    let market = query
        .get("market")
        .cloned()
        .unwrap_or_else(|| "US".to_string())
        .trim()
        .to_uppercase();
    let company_name = query
        .get("name")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let price = query
        .get("price")
        .and_then(|s| {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok()
            }
        })
        .filter(|v| v.is_finite() && *v > 0.0);
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "available": false, "reason": "A symbol is required." })),
        )
            .into_response();
    }
    let rate_key = format!("stock-verification:{}", client_key(&headers));
    if let Err(retry_after) = check_rate(&rate_key, 20, Duration::from_secs(60)) {
        let mut resp = (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "available": false,
                "symbol": symbol,
                "market": market,
                "reason": "Too many verification requests \u{2014} slow down."
            })),
        )
            .into_response();
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, value);
        }
        return resp;
    }
    let key = format!(
        "{symbol}|{market}|{}|{}",
        company_name.as_deref().unwrap_or(""),
        price.map(format_js_number).unwrap_or_default()
    );
    if let Some((at, payload)) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        if now_ms() - at < CACHE_TTL_MS {
            return Json(payload).into_response();
        }
    }
    let lock = {
        let mut locks = key_locks().lock().unwrap_or_else(|e| e.into_inner());
        if locks.len() >= 512 {
            locks.clear();
        }
        locks
            .entry(key.clone())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = lock.lock().await;
    if let Some((at, payload)) = cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        if now_ms() - at < CACHE_TTL_MS {
            return Json(payload).into_response();
        }
    }
    let payload = verify(
        state.db.pool(),
        &symbol,
        &market,
        company_name.clone(),
        price,
    )
    .await;
    {
        let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= 256 && !guard.contains_key(&key) {
            guard.clear();
        }
        guard.insert(key, (now_ms(), payload.clone()));
    }
    Json(payload).into_response()
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    fn item(title: &str, url: &str, snippet: &str) -> SearchItem {
        SearchItem {
            title: Some(title.into()),
            url: Some(url.into()),
            snippet: Some(snippet.into()),
        }
    }

    #[test]
    fn normalize_name_and_domains_match_contract() {
        assert_eq!(normalize_name(Some("Apple Inc.")), "apple");
        assert_eq!(
            normalize_name(Some("Emaar Properties PJSC")),
            "emaar properties pjsc"
        );
        let us = official_domains_for_market("us");
        assert!(us.contains(&"sec.gov"));
        assert_eq!(official_domains_for_market("ZZ"), vec!["sec.gov"]);
        assert_eq!(host_of("https://www.sec.gov/edgar"), "sec.gov");
        assert!(is_official_host("www.nasdaq.com", &us));
        assert!(!is_official_host("example.com", &us));
    }

    #[test]
    fn identity_listing_filings_quote_and_overall() {
        let us = official_domains_for_market("US");
        let c = identity_check(
            &[item(
                "Apple Inc. (AAPL)",
                "https://www.sec.gov/edgar/browse/?CIK=320193",
                "Apple Inc. AAPL",
            )],
            "AAPL",
            Some("Apple Inc."),
            &us,
        );
        assert_eq!(c.state, "VERIFIED");
        assert!(c.evidence[0].official);

        let c = identity_check(
            &[
                item("AAPL quote", "https://example.com/aapl", "Apple AAPL price"),
                item("Apple overview", "https://example.org/apple", "Apple Inc AAPL"),
            ],
            "AAPL",
            Some("Apple Inc."),
            &us,
        );
        assert_eq!(c.state, "CORROBORATED");
        let c = identity_check(&[], "AAPL", Some("Apple Inc."), &us);
        assert_eq!(c.state, "UNAVAILABLE");

        let listing = listing_check(
            &[],
            &[item(
                "AAPL on Nasdaq",
                "https://www.nasdaq.com/market-activity/stocks/aapl",
                "AAPL",
            )],
            "AAPL",
            "US",
            &us,
        );
        assert_eq!(listing.state, "VERIFIED");
        let filings = filings_check(
            &[],
            &[item(
                "AAPL 10-K",
                "https://www.sec.gov/Archives/aapl-10k",
                "Apple AAPL annual report 10-K",
            )],
            "AAPL",
            &us,
        );
        assert_eq!(filings.state, "VERIFIED");

        let quote = quote_check(
            &[item(
                "AAPL stock price",
                "https://example.com/aapl",
                "AAPL is trading at $195.12 today",
            )],
            "AAPL",
            Some(195.0),
            &us,
        );
        assert_eq!(quote.state, "CORROBORATED");
        let quote = quote_check(
            &[item(
                "AAPL stock price",
                "https://example.com/aapl",
                "AAPL is trading at $150.00 today",
            )],
            "AAPL",
            Some(195.0),
            &us,
        );
        assert_eq!(quote.state, "UNVERIFIED");

        let make = |state: &'static str| Check {
            id: "identity",
            label: "i".into(),
            state,
            detail: String::new(),
            evidence: vec![],
        };
        assert_eq!(overall_state(&[make("VERIFIED"), make("VERIFIED")]), "VERIFIED");
        assert_eq!(
            overall_state(&[make("VERIFIED"), make("UNVERIFIED")]),
            "CORROBORATED"
        );
        assert_eq!(
            overall_state(&[make("UNAVAILABLE"), make("UNAVAILABLE")]),
            "UNAVAILABLE"
        );
        assert_eq!(overall_state(&[make("UNVERIFIED")]), "UNVERIFIED");
    }

    #[test]
    fn queries_and_price_extraction() {
        let q = build_verification_queries("AAPL", Some("Apple Inc."), "US");
        assert_eq!(q[0].0, "identity");
        assert_eq!(q[0].1, "\"Apple Inc.\" AAPL official investor relations");
        assert_eq!(q[1].1, "site:sec.gov AAPL Apple Inc.");
        assert_eq!(q[2].1, "\"Apple Inc.\" AAPL annual report filing sec.gov");
        assert_eq!(q[3].1, "AAPL Apple Inc. stock price");
        let q2 = build_verification_queries("AAPL", None, "US");
        assert_eq!(q2[1].1, "site:sec.gov AAPL");
        assert_eq!(q2[3].1, "AAPL  stock price");
        let prices = extract_prices("trading at $195.12, up 1.5% from 190");
        assert!(prices.contains(&195.12));
        assert!(prices.contains(&1.5));
    }

    #[tokio::test]
    async fn route_requires_symbol() {
        let path = std::env::temp_dir().join(format!(
            "be-stock-verify-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            crate::journal_trades::new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        let state = StockVerificationState { db: db.clone() };
        let resp = get_verification(
            State(state),
            Path(" ".into()),
            Query(HashMap::new()),
            HeaderMap::new(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["available"], false);
        assert_eq!(body["reason"], "A symbol is required.");
        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
