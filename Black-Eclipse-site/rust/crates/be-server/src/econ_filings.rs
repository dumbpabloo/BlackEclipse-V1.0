//! Native economics SEC filings routes:
//! - `GET /api/economics/filings` (EDGAR current-events Atom feed + ticker enrichment + last-good)
//! - `GET /api/economics/filings/search` (EDGAR full-text search index)
//!
//! Mirrors `src/lib/economics/{sec-filings-feed,edgar-search}.ts`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};

const SEC_USER_AGENT: &str =
    "BlackEclipse/1.0 (open-source financial research; contact@blackeclipse.local)";
const FEED_BASE: &str =
    "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&company=&dateb=&owner=include&output=atom";
const SEARCH_URL: &str = "https://efts.sec.gov/LATEST/search-index";
const TICKERS_URL: &str = "https://www.sec.gov/files/company_tickers.json";
const CIK_CACHE_KEY: &str = "sec_ticker_cik_v1";
const LAST_GOOD_PREFIX: &str = "econ:last-good:";
const CACHE_TTL_MS: i64 = 3 * 60 * 1000;
const CIK_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_LIMIT: usize = 100;

#[derive(Clone)]
struct FilingsState {
    db: JddsDb,
}

pub fn build_econ_filings_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/economics/filings", get(get_filings))
        .route("/api/economics/filings/search", get(search_filings))
        .with_state(FilingsState { db })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn iso_from_ms(ms: i64) -> String {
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

fn is_plausible_form(form: &str) -> bool {
    !form.is_empty()
        && form.len() <= 16
        && form
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '/' | '-'))
}

fn decode_entities(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

fn strip_tags(text: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for ch in text.chars() {
        if ch == '<' {
            in_tag = true;
            out.push(' ');
        } else if ch == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(ch);
        }
    }
    out
}

fn extract_tag(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let start = block.find(&open)?;
    let after_open = &block[start + open.len()..];
    let gt = after_open.find('>')?;
    if after_open[..gt].ends_with('/') {
        return Some(String::new());
    }
    let content_start = start + open.len() + gt + 1;
    let close = format!("</{tag}>");
    let end = block[content_start..].find(&close)? + content_start;
    Some(block[content_start..end].to_string())
}

fn extract_attr(segment: &str, attr: &str) -> Option<String> {
    let needle = format!("{attr}=\"");
    let start = segment.find(&needle)? + needle.len();
    let rest = &segment[start..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn entry_link(block: &str) -> Option<String> {
    let mut cursor = 0;
    while let Some(rel) = block[cursor..].find("<link") {
        let abs = cursor + rel;
        let end = block[abs..].find('>').map(|i| abs + i + 1).unwrap_or(block.len());
        let tag = &block[abs..end];
        if tag.contains("rel=\"alternate\"") || !tag.contains("rel=") {
            if let Some(href) = extract_attr(tag, "href") {
                return Some(href);
            }
        }
        cursor = end;
    }
    None
}

fn entry_form_from_category(block: &str) -> Option<String> {
    let mut cursor = 0;
    while let Some(cat) = block[cursor..].find("<category") {
        let abs = cursor + cat;
        let end = block[abs..].find('>').map(|i| abs + i + 1).unwrap_or(block.len());
        let tag = &block[abs..end];
        if tag.contains("label=\"form type\"") {
            if let Some(term) = extract_attr(tag, "term") {
                return Some(term);
            }
        }
        cursor = end;
    }
    None
}

struct EntryTitle {
    form: String,
    company: String,
    cik: Option<String>,
}

fn parse_entry_title(title: &str) -> Option<EntryTitle> {
    let mut s = title.trim();
    if let Some(stem) = s.strip_suffix(" (Filer)") {
        s = stem.trim_end();
    }
    // Must end with " (<7-10 digits>)"
    if !s.ends_with(')') {
        return None;
    }
    let open = s.rfind('(')?;
    let inside = &s[open + 1..s.len() - 1];
    if inside.len() < 7 || inside.len() > 10 || !inside.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let before = s[..open].trim_end();
    let (form, company) = before.split_once(" - ")?;
    let form = form.trim();
    let company = company.trim();
    if form.is_empty() || company.is_empty() {
        return None;
    }
    Some(EntryTitle {
        form: form.to_string(),
        company: company.to_string(),
        cik: Some(inside.to_string()),
    })
}

fn parse_edgar_feed(xml: &str) -> Vec<Value> {
    let mut blocks = Vec::new();
    let mut cursor = 0;
    while let Some(pos) = xml[cursor..].find("<entry>") {
        let start = cursor + pos + "<entry>".len();
        let Some(end_rel) = xml[start..].find("</entry>") else {
            break;
        };
        let end = start + end_rel;
        blocks.push(&xml[start..end]);
        cursor = end + "</entry>".len();
    }
    let mut filings = Vec::new();
    for block in blocks {
        let Some(link) = entry_link(block) else {
            continue;
        };
        if link.is_empty() {
            continue;
        }
        let title_raw = extract_tag(block, "title").unwrap_or_default();
        let title = decode_entities(&title_raw)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let form_category = entry_form_from_category(block).unwrap_or_default();
        let parsed = parse_entry_title(&title);
        let form = parsed
            .as_ref()
            .map(|p| p.form.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| form_category.trim().to_string());
        if form.is_empty() {
            continue;
        }
        let company = parsed
            .as_ref()
            .map(|p| p.company.clone())
            .unwrap_or_else(|| title.clone());
        let cik = parsed.and_then(|p| p.cik);
        let summary_raw = extract_tag(block, "summary").unwrap_or_default();
        let summary = strip_tags(&decode_entities(&summary_raw)).replace('\r', "");
        let filed = summary.find("Filed:").and_then(|idx| {
            let rest = summary[idx + "Filed:".len()..].trim_start();
            let date: String = rest.chars().take(10).collect();
            if date.len() == 10
                && date.as_bytes()[4] == b'-'
                && date.as_bytes()[7] == b'-'
                && date.chars().enumerate().all(|(i, c)| {
                    if i == 4 || i == 7 {
                        c == '-'
                    } else {
                        c.is_ascii_digit()
                    }
                })
            {
                Some(date)
            } else {
                None
            }
        });
        let accession = summary.find("AccNo:").and_then(|idx| {
            let rest = summary[idx + "AccNo:".len()..].trim_start();
            let acc: String = rest
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '-')
                .collect();
            if acc.is_empty() {
                None
            } else {
                Some(acc)
            }
        });
        let mut items = Vec::new();
        let mut cursor = 0;
        while let Some(rel) = summary[cursor..].find("Item ") {
            let start = cursor + rel;
            let after = &summary[start + 5..];
            let Some(colon) = after.find(':') else {
                cursor = start + 5;
                continue;
            };
            let label = after[..colon].trim();
            let tail = &after[colon + 1..];
            let next = tail.find("Item ").unwrap_or(tail.len());
            let text = tail[..next].trim();
            if !label.is_empty()
                && label.chars().all(|c| c.is_ascii_digit() || c == '.')
                && !text.is_empty()
            {
                items.push(text.to_string());
            }
            cursor = start + 5 + colon + 1 + next.max(1);
        }
        let updated = extract_tag(block, "updated")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let urn_id = extract_tag(block, "id")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let id = accession
            .clone()
            .or(urn_id)
            .unwrap_or_else(|| link.clone());
        let mut map = serde_json::Map::new();
        map.insert("id".into(), json!(id));
        map.insert("company".into(), json!(company));
        map.insert("cik".into(), cik.map(|v| json!(v)).unwrap_or(Value::Null));
        map.insert("form".into(), json!(form));
        map.insert("filed".into(), filed.map(|v| json!(v)).unwrap_or(Value::Null));
        map.insert("updated".into(), updated.map(|v| json!(v)).unwrap_or(Value::Null));
        map.insert(
            "accession".into(),
            accession.map(|v| json!(v)).unwrap_or(Value::Null),
        );
        map.insert("items".into(), json!(items));
        map.insert("url".into(), json!(link));
        filings.push(Value::Object(map));
    }
    filings
}

/* --------------------------------------------------------------- search */

fn str_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn first_string(value: Option<&Value>) -> Option<String> {
    str_array(value).into_iter().next()
}

fn parse_display_name(display: Option<&str>) -> (String, Option<String>, Option<String>) {
    let Some(display) = display else {
        return (String::new(), None, None);
    };
    let trimmed = display.trim_end();
    if let Some(cik_marker) = trimmed.rfind("(CIK ") {
        if trimmed.ends_with(')') {
            let cik = &trimmed[cik_marker + 5..trimmed.len() - 1];
            if !cik.is_empty() && cik.chars().all(|c| c.is_ascii_digit()) {
                let before = trimmed[..cik_marker].trim_end();
                if before.ends_with(')') {
                    if let Some(ticker_marker) = before.rfind('(') {
                        let ticker = &before[ticker_marker + 1..before.len() - 1];
                        let company = before[..ticker_marker].trim();
                        if !ticker.contains('(') && !ticker.contains(')') {
                            return (
                                company.to_string(),
                                if ticker.is_empty() {
                                    None
                                } else {
                                    Some(ticker.to_string())
                                },
                                Some(cik.to_string()),
                            );
                        }
                    }
                }
            }
        }
    }
    (display.trim().to_string(), None, None)
}

fn parse_edgar_search(payload: &Value) -> (Vec<Value>, i64) {
    let hits = payload
        .get("hits")
        .and_then(|h| h.get("hits"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let total = payload
        .get("hits")
        .and_then(|h| h.get("total"))
        .and_then(|t| t.get("value"))
        .and_then(Value::as_i64)
        .unwrap_or(hits.len() as i64);
    let mut filings = Vec::new();
    let mut seen = HashSet::new();
    for hit in &hits {
        let Some(source) = hit.get("_source").and_then(Value::as_object) else {
            continue;
        };
        let Some(id) = hit.get("_id").and_then(Value::as_str) else {
            continue;
        };
        let Some((accession, filename)) = id.split_once(':') else {
            continue;
        };
        if accession.is_empty() || filename.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        let display = first_string(source.get("display_names"));
        let (company, parsed_ticker, parsed_cik) = parse_display_name(display.as_deref());
        let cik = first_string(source.get("ciks")).or(parsed_cik);
        let Some(cik) = cik else {
            continue;
        };
        let form = source
            .get("form")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| first_string(source.get("root_forms")))
            .unwrap_or_default()
            .trim()
            .to_string();
        if form.is_empty() {
            continue;
        }
        let cik_num: i64 = cik.parse().unwrap_or(0);
        let url = format!(
            "https://www.sec.gov/Archives/edgar/data/{}/{}/{}",
            cik_num,
            accession.replace('-', ""),
            filename
        );
        let company_out = if company.is_empty() {
            display
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Unknown issuer".to_string())
        } else {
            company
        };
        let filed = source
            .get("file_date")
            .and_then(Value::as_str)
            .map(str::to_string);
        filings.push(json!({
            "id": id,
            "company": company_out,
            "cik": cik,
            "ticker": parsed_ticker,
            "form": form,
            "filed": filed,
            "updated": Value::Null,
            "accession": accession,
            "items": str_array(source.get("items")),
            "url": url,
        }));
    }
    (filings, total)
}

/* ---------------------------------------------------------- HTTP + cache */

fn feed_cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn search_cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn sec_get(client: &reqwest::Client, url: &str, accept: &str, timeout_secs: u64) -> Result<String, String> {
    let resp = client
        .get(url)
        .header("user-agent", SEC_USER_AGENT)
        .header("accept", accept)
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

async fn fetch_latest_filings(
    client: &reqwest::Client,
    form: &str,
    limit: usize,
    refresh: bool,
) -> Result<Value, String> {
    let limit = limit.clamp(1, MAX_LIMIT);
    let key = format!("{}|{}", if form.is_empty() { "*" } else { form }, limit);
    let now = now_ms();
    if !refresh {
        if let Ok(guard) = feed_cache().lock() {
            if let Some((at, value)) = guard.get(&key) {
                if now - at < CACHE_TTL_MS {
                    let mut out = value.clone();
                    if let Some(map) = out.as_object_mut() {
                        map.insert("cached".into(), json!(true));
                    }
                    return Ok(out);
                }
            }
        }
    }
    let url = if form.is_empty() {
        format!("{FEED_BASE}&count={limit}")
    } else {
        format!(
            "{FEED_BASE}&type={}&count={limit}",
            url_encode(form)
        )
    };
    let xml = sec_get(
        client,
        &url,
        "application/atom+xml, application/xml;q=0.9, */*;q=0.5",
        10,
    )
    .await
    .map_err(|e| format!("EDGAR latest-filings {e}"))?;
    let mut filings = parse_edgar_feed(&xml);
    filings.truncate(limit);
    let result = json!({
        "filings": filings,
        "form": form,
        "retrievedAt": iso_from_ms(now),
        "cached": false,
    });
    if let Ok(mut guard) = feed_cache().lock() {
        if guard.len() >= 64 && !guard.contains_key(&key) {
            guard.clear();
        }
        guard.insert(key, (now, result.clone()));
    }
    Ok(result)
}

async fn fetch_search(
    client: &reqwest::Client,
    query: &str,
    forms: &str,
    start: &str,
    end: &str,
    limit: usize,
    refresh: bool,
) -> Result<Value, String> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Err("query must be at least 2 characters".into());
    }
    if query.chars().count() > 200 {
        return Err("query is too long".into());
    }
    for form in forms.split(',').map(str::trim).filter(|f| !f.is_empty()) {
        if !is_plausible_form(form) {
            return Err(format!("invalid form type: {form}"));
        }
    }
    for (label, value) in [("start", start), ("end", end)] {
        if !value.is_empty() {
            let b = value.as_bytes();
            let valid = b.len() == 10
                && b[4] == b'-'
                && b[7] == b'-'
                && value.chars().enumerate().all(|(i, c)| {
                    if i == 4 || i == 7 {
                        c == '-'
                    } else {
                        c.is_ascii_digit()
                    }
                });
            if !valid {
                return Err(format!("{label} must be YYYY-MM-DD"));
            }
        }
    }
    let limit = limit.clamp(1, MAX_LIMIT);
    let key = format!("{query}|{forms}|{start}|{end}|{limit}");
    let now = now_ms();
    if !refresh {
        if let Ok(guard) = search_cache().lock() {
            if let Some((at, value)) = guard.get(&key) {
                if now - at < CACHE_TTL_MS {
                    let mut out = value.clone();
                    if let Some(map) = out.as_object_mut() {
                        map.insert("cached".into(), json!(true));
                    }
                    return Ok(out);
                }
            }
        }
    }
    let mut url = format!("{SEARCH_URL}?q={}&from=0", url_encode(query));
    if !forms.is_empty() {
        url.push_str(&format!("&forms={}", url_encode(forms)));
    }
    if !start.is_empty() && !end.is_empty() {
        url.push_str(&format!(
            "&dateRange=custom&startdt={}&enddt={}",
            url_encode(start),
            url_encode(end)
        ));
    }
    let text = sec_get(client, &url, "application/json", 12)
        .await
        .map_err(|e| format!("EDGAR full-text search {e}"))?;
    let payload: Value = serde_json::from_str(&text)
        .map_err(|_| "EDGAR full-text search returned non-JSON".to_string())?;
    let (mut filings, total) = parse_edgar_search(&payload);
    filings.truncate(limit);
    let result = json!({
        "filings": filings,
        "total": total,
        "query": query,
        "retrievedAt": iso_from_ms(now),
        "cached": false,
    });
    if let Ok(mut guard) = search_cache().lock() {
        if guard.len() >= 64 && !guard.contains_key(&key) {
            guard.clear();
        }
        guard.insert(key, (now, result.clone()));
    }
    Ok(result)
}

fn url_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else if ch == ' ' {
            out.push('+');
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/* ------------------------------------------------------ ticker enrichment */

async fn load_cik_reverse(db: &JddsDb, client: &reqwest::Client) -> Result<HashMap<i64, String>, String> {
    let now = now_ms();
    if let Some(raw) = db.get_config(CIK_CACHE_KEY).await.ok().flatten() {
        if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
            let at = parsed.get("at").and_then(Value::as_i64).unwrap_or(0);
            if now - at < CIK_TTL_MS {
                if let Some(map) = parsed.get("map").and_then(Value::as_object) {
                    let mut reverse: HashMap<i64, String> = HashMap::new();
                    for (ticker, cik_val) in map {
                        if let Some(cik) = cik_val.as_i64() {
                            reverse.entry(cik).or_insert_with(|| ticker.to_uppercase());
                        }
                    }
                    return Ok(reverse);
                }
            }
        }
    }
    let text = sec_get(client, TICKERS_URL, "application/json", 10).await?;
    let raw: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let mut ticker_to_cik: serde_json::Map<String, Value> = serde_json::Map::new();
    let mut reverse: HashMap<i64, String> = HashMap::new();
    if let Some(entries) = raw.as_object() {
        for entry in entries.values() {
            let Some(ticker) = entry.get("ticker").and_then(Value::as_str) else {
                continue;
            };
            let Some(cik) = entry.get("cik_str").and_then(Value::as_i64) else {
                continue;
            };
            let ticker_upper = ticker.to_uppercase();
            ticker_to_cik.insert(ticker_upper.clone(), json!(cik));
            reverse.entry(cik).or_insert(ticker_upper);
        }
    }
    let at = now_ms();
    let store = json!({"at": at, "map": Value::Object(ticker_to_cik)});
    let _ = db.set_config(CIK_CACHE_KEY, &store.to_string()).await;
    Ok(reverse)
}

async fn read_last_good(db: &JddsDb, name: &str) -> Option<(String, Value)> {
    let key = format!("{LAST_GOOD_PREFIX}{name}");
    let raw = db.get_config(&key).await.ok().flatten()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let saved_at = parsed.get("savedAt").and_then(Value::as_str)?.to_string();
    let data = parsed.get("data")?.clone();
    Some((saved_at, data))
}

async fn write_last_good(db: &JddsDb, name: &str, data: &Value) {
    let key = format!("{LAST_GOOD_PREFIX}{name}");
    let value = json!({"savedAt": iso_from_ms(now_ms()), "data": data});
    let _ = db.set_config(&key, &value.to_string()).await;
}

fn js_number_lenient(params: &HashMap<String, String>, key: &str) -> Option<f64> {
    match params.get(key) {
        None => Some(0.0), // Number(null) === 0
        Some(v) => v.trim().parse::<f64>().ok().filter(|n| n.is_finite()),
    }
}

/* ---------------------------------------------------------------- routes */

async fn get_filings(
    State(state): State<FilingsState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let form = params.get("form").map(|s| s.trim().to_string()).unwrap_or_default();
    let limit = match js_number_lenient(&params, "limit") {
        Some(n) => n.trunc() as i64,
        None => 40,
    };
    let limit = limit.clamp(1, MAX_LIMIT as i64) as usize;
    let refresh = params.get("refresh").map(String::as_str) == Some("1");
    if !form.is_empty() && !is_plausible_form(&form) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"filings": [], "error": "form is not a plausible SEC form type."})),
        )
            .into_response();
    }
    let client = crate::safe_http::shared_client();
    match fetch_latest_filings(&client, &form, limit, refresh).await {
        Ok(mut result) => {
            // Best-effort ticker enrichment; failure keeps the raw feed.
            if let Ok(reverse) = load_cik_reverse(&state.db, &client).await {
                if let Some(filings) = result.get_mut("filings").and_then(Value::as_array_mut) {
                    for filing in filings {
                        let ticker = filing
                            .get("cik")
                            .and_then(Value::as_str)
                            .and_then(|cik| cik.parse::<i64>().ok())
                            .and_then(|cik| reverse.get(&cik).cloned());
                        if let Some(map) = filing.as_object_mut() {
                            map.insert(
                                "ticker".into(),
                                ticker.map(|t| json!(t)).unwrap_or(Value::Null),
                            );
                        }
                    }
                }
            }
            let cache_name = format!("filings-feed:{}", if form.is_empty() { "all" } else { &form });
            write_last_good(&state.db, &cache_name, &result).await;
            Json(result).into_response()
        }
        Err(_) => {
            let cache_name = format!("filings-feed:{}", if form.is_empty() { "all" } else { &form });
            if let Some((saved_at, data)) = read_last_good(&state.db, &cache_name).await {
                let non_empty = data
                    .get("filings")
                    .and_then(Value::as_array)
                    .map(|a| !a.is_empty())
                    .unwrap_or(false);
                if non_empty {
                    let mut out = data.as_object().cloned().unwrap_or_default();
                    out.insert("cached".into(), json!(true));
                    out.insert("stale".into(), json!(true));
                    out.insert("retrievedAt".into(), json!(saved_at));
                    return Json(Value::Object(out)).into_response();
                }
            }
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({
                    "filings": [],
                    "form": form,
                    "error": "The SEC filings feed is unavailable right now.",
                })),
            )
                .into_response()
        }
    }
}

async fn search_filings(
    State(_state): State<FilingsState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let query = params.get("q").map(|s| s.trim().to_string()).unwrap_or_default();
    let forms = params.get("forms").map(|s| s.trim().to_string()).unwrap_or_default();
    let start = params.get("start").map(|s| s.trim().to_string()).unwrap_or_default();
    let end = params.get("end").map(|s| s.trim().to_string()).unwrap_or_default();
    let limit = match js_number_lenient(&params, "limit") {
        Some(n) => n.trunc() as i64,
        None => 40,
    };
    let limit = limit.clamp(1, MAX_LIMIT as i64) as usize;
    let refresh = params.get("refresh").map(String::as_str) == Some("1");
    let q_len = query.chars().count();
    if q_len < 2 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"filings": [], "total": 0, "error": "Enter at least two characters to search."})),
        )
            .into_response();
    }
    if q_len > 200 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"filings": [], "total": 0, "error": "Search query is too long."})),
        )
            .into_response();
    }
    if (!start.is_empty() && end.is_empty()) || (start.is_empty() && !end.is_empty()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"filings": [], "total": 0, "error": "Provide both start and end dates, or neither."})),
        )
            .into_response();
    }
    let client = crate::safe_http::shared_client();
    match fetch_search(&client, &query, &forms, &start, &end, limit, refresh).await {
        Ok(result) => Json(result).into_response(),
        Err(message) => {
            let client_error = message.contains("query must")
                || message.contains("too long")
                || message.contains("invalid form")
                || message.contains("must be YYYY-MM-DD");
            (
                if client_error {
                    StatusCode::BAD_REQUEST
                } else {
                    StatusCode::BAD_GATEWAY
                },
                Json(json!({
                    "filings": [],
                    "total": 0,
                    "error": if client_error {
                        message
                    } else {
                        "EDGAR full-text search is unavailable right now.".to_string()
                    },
                })),
            )
                .into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_atom_feed_and_search_payloads() {
        let xml = r#"<feed><entry>
          <id>urn:tag:sec.gov:1</id>
          <title>8-K - Ribbon Acquisition Corp. (0002035016) (Filer)</title>
          <link rel="alternate" href="https://www.sec.gov/Archives/edgar/data/2035016/0001/x.htm"/>
          <summary>&lt;b&gt;Filed:&lt;/b&gt; 2026-09-01 AccNo: 0001-26-000001&lt;br/&gt;Item 2.02: Results of Operations</summary>
          <updated>2026-09-01T10:00:00Z</updated>
        </entry></feed>"#;
        let filings = parse_edgar_feed(xml);
        assert_eq!(filings.len(), 1);
        assert_eq!(filings[0]["form"], "8-K");
        assert_eq!(filings[0]["company"], "Ribbon Acquisition Corp.");
        assert_eq!(filings[0]["cik"], "0002035016");
        assert_eq!(filings[0]["filed"], "2026-09-01");
        assert_eq!(filings[0]["accession"], "0001-26-000001");
        assert_eq!(filings[0]["items"], json!(["Results of Operations"]));
        assert_eq!(filings[0]["url"], "https://www.sec.gov/Archives/edgar/data/2035016/0001/x.htm");

        let payload = json!({"hits": {"total": {"value": 2}, "hits": [{
            "_id": "0000320193-26-000010:aapl-20260926.htm",
            "_source": {
                "display_names": ["Apple Inc.  (AAPL)  (CIK 0000320193)"],
                "ciks": ["0000320193"],
                "form": "10-K",
                "file_date": "2026-10-30",
                "items": ["1A"]
            }
        }]}});
        let (rows, total) = parse_edgar_search(&payload);
        assert_eq!(total, 2);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["company"], "Apple Inc.");
        assert_eq!(rows[0]["ticker"], "AAPL");
        assert_eq!(rows[0]["form"], "10-K");
        assert_eq!(
            rows[0]["url"],
            "https://www.sec.gov/Archives/edgar/data/320193/000032019326000010/aapl-20260926.htm"
        );
    }

    #[test]
    fn validates_form_and_dates() {
        assert!(is_plausible_form("8-K"));
        assert!(is_plausible_form("10-K/A"));
        assert!(!is_plausible_form("BAD$FORM"));
        let (c, t, cik) = parse_display_name(Some("Apple Inc.  (AAPL)  (CIK 0000320193)"));
        assert_eq!(c, "Apple Inc.");
        assert_eq!(t.as_deref(), Some("AAPL"));
        assert_eq!(cik.as_deref(), Some("0000320193"));
    }
}
