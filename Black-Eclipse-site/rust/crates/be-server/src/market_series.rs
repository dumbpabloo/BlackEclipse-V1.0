//! Market series helpers for price history:
//! - Binance public klines (`src/lib/chart/providers/binance-klines.ts`)
//! - PSX index historical endpoint (`src/lib/scraper/fetchers/psx-index.ts`)

use std::collections::BTreeMap;

use futures_util::future::join_all;
use serde_json::{json, Value};

use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::safe_http::{safe_get, safe_post};

const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

const BINANCE_BASES: [&str; 55] = [
    "BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "MATIC",
    "POL", "LTC", "DOT", "BCH", "TRX", "TON", "SHIB", "PEPE", "SUI", "NEAR",
    "APT", "ARB", "OP", "ATOM", "FIL", "INJ", "SEI", "TIA", "WIF", "BONK",
    "RENDER", "FET", "TAO", "STX", "IMX", "GRT", "AAVE", "UNI", "ETC", "XLM",
    "HBAR", "VET", "ALGO", "SAND", "MANA", "AXS", "CRV", "MKR", "SNX", "COMP",
    "USD", "USDT", "USDC", "FDUSD", "BUSD",
];

const QUOTE_SUFFIXES: [&str; 9] = [
    "USDT", "FDUSD", "USDC", "BUSD", "TUSD", "USD", "BTC", "ETH", "BNB",
];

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

/* ------------------------------------------------------------ binance */

pub(crate) fn binance_symbol(symbol: &str) -> Option<String> {
    let upper: String = symbol
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if upper.is_empty() {
        return None;
    }
    if upper.ends_with("USDT") {
        return Some(upper);
    }
    for quote in QUOTE_SUFFIXES {
        if upper.ends_with(quote) && upper.len() > quote.len() {
            let base = &upper[..upper.len() - quote.len()];
            if BINANCE_BASES.contains(&base) || base.len() >= 2 {
                return Some(format!("{base}USDT"));
            }
        }
    }
    if BINANCE_BASES.contains(&upper.as_str()) {
        Some(format!("{upper}USDT"))
    } else {
        None
    }
}

pub(crate) fn binance_interval(interval: &str) -> Option<&'static str> {
    match interval.trim().to_lowercase().as_str() {
        "1s" => Some("1s"),
        "1m" => Some("1m"),
        "3m" => Some("3m"),
        "5m" => Some("5m"),
        "15m" => Some("15m"),
        "30m" => Some("30m"),
        "60m" => Some("1h"),
        "1h" => Some("1h"),
        "2h" => Some("2h"),
        "4h" => Some("4h"),
        "6h" => Some("6h"),
        "8h" => Some("8h"),
        "12h" => Some("12h"),
        "1d" => Some("1d"),
        "1w" => Some("1w"),
        "1mo" | "1month" => Some("1M"),
        _ => None,
    }
}

fn interval_ms(interval: &str) -> Option<i64> {
    match interval {
        "1s" => Some(1_000),
        "1m" => Some(60_000),
        "3m" => Some(180_000),
        "5m" => Some(300_000),
        "15m" => Some(900_000),
        "30m" => Some(1_800_000),
        "1h" => Some(3_600_000),
        "2h" => Some(7_200_000),
        "4h" => Some(14_400_000),
        "6h" => Some(21_600_000),
        "8h" => Some(28_800_000),
        "12h" => Some(43_200_000),
        "1d" => Some(86_400_000),
        "1w" => Some(604_800_000),
        "1M" => Some(2_592_000_000),
        _ => None,
    }
}

pub(crate) fn binance_limit(range: &str, interval: &str) -> i64 {
    let days: f64 = match range.trim().to_lowercase().as_str() {
        "1d" => 1.0,
        "5d" => 5.0,
        "1mo" => 30.0,
        "3mo" => 90.0,
        "6mo" => 180.0,
        "1y" => 365.0,
        "2y" => 730.0,
        "5y" => 1825.0,
        "max" => 2000.0,
        _ => 90.0,
    };
    let span = days * 86_400_000.0;
    let step = interval_ms(interval).unwrap_or(86_400_000) as f64;
    let raw = (span / step).ceil() + 2.0;
    (raw.max(60.0).min(1000.0)) as i64
}

fn js_number_from_value(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok().filter(|v| v.is_finite())
            }
        }
        Value::Bool(true) => Some(1.0),
        Value::Bool(false) | Value::Null => Some(0.0),
        _ => None,
    }
}

pub(crate) fn bars_from_klines(rows: &Value) -> Vec<Value> {
    let Some(arr) = rows.as_array() else {
        return Vec::new();
    };
    let mut bars = Vec::new();
    for row in arr {
        let Some(cells) = row.as_array() else {
            continue;
        };
        if cells.len() < 6 {
            continue;
        }
        let open_time = js_number_from_value(cells.get(0));
        let open = js_number_from_value(cells.get(1));
        let high = js_number_from_value(cells.get(2));
        let low = js_number_from_value(cells.get(3));
        let close = js_number_from_value(cells.get(4));
        let (Some(open_time), Some(open), Some(high), Some(low), Some(close)) =
            (open_time, open, high, low, close)
        else {
            continue;
        };
        let volume = js_number_from_value(cells.get(5));
        bars.push(json!({
            "date": iso_from_ms(open_time as i64),
            "time": value_from_f64(open_time),
            "open": value_from_f64(open),
            "high": value_from_f64(high),
            "low": value_from_f64(low),
            "close": value_from_f64(close),
            "volume": volume.map(value_from_f64).unwrap_or(Value::Null),
        }));
    }
    bars.sort_by(|a, b| {
        let at = a.get("time").and_then(Value::as_f64).unwrap_or(0.0);
        let bt = b.get("time").and_then(Value::as_f64).unwrap_or(0.0);
        at.partial_cmp(&bt).unwrap_or(std::cmp::Ordering::Equal)
    });
    bars
}

pub(crate) async fn fetch_binance_klines(
    symbol: &str,
    range: &str,
    interval: &str,
) -> Option<(String, Vec<Value>)> {
    let ticker = binance_symbol(symbol)?;
    let bin_interval = binance_interval(interval)?;
    let url = format!(
        "https://api.binance.com/api/v3/klines?symbol={}&interval={}&limit={}",
        ticker,
        bin_interval,
        binance_limit(range, interval)
    );
    let res = safe_get(&url, 12_000, 8 * 1024 * 1024, &[("accept", "application/json")])
        .await
        .ok()?;
    if !(200..300).contains(&res.status) {
        return None;
    }
    let json: Value = serde_json::from_str(&res.text).ok()?;
    let bars = bars_from_klines(&json);
    if bars.len() >= 2 {
        Some((ticker, bars))
    } else {
        None
    }
}

/* ------------------------------------------------------------ psx index */

const PSX_HISTORICAL: &str = "https://dps.psx.com.pk/historical";
const PSX_MONTHS: usize = 6;

fn strip_tags(raw: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '<' {
            while i < chars.len() && chars[i] != '>' {
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

fn parse_cell_num(raw: &str) -> Option<f64> {
    let cleaned: String = strip_tags(raw)
        .chars()
        .filter(|c| *c != ',' && !c.is_whitespace())
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    cleaned.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn month_number(token: &str) -> Option<i64> {
    let t = token.trim().trim_end_matches('.').to_lowercase();
    match t.as_str() {
        "jan" | "january" => Some(1),
        "feb" | "february" => Some(2),
        "mar" | "march" => Some(3),
        "apr" | "april" => Some(4),
        "may" => Some(5),
        "jun" | "june" => Some(6),
        "jul" | "july" => Some(7),
        "aug" | "august" => Some(8),
        "sep" | "sept" | "september" => Some(9),
        "oct" | "october" => Some(10),
        "nov" | "november" => Some(11),
        "dec" | "december" => Some(12),
        _ => None,
    }
}

/// "Sep 16, 2026" (or ISO-like strings) -> "YYYY-MM-DD".
pub(crate) fn parse_psx_date(raw: &str) -> Option<String> {
    let cleaned = strip_tags(raw).trim().to_string();
    if cleaned.is_empty() {
        return None;
    }
    if let Some(ms) = parse_ms(&cleaned) {
        return Some(iso_from_ms(ms).chars().take(10).collect());
    }
    let parts: Vec<&str> = cleaned.split_whitespace().collect();
    if parts.len() >= 3 {
        let month = month_number(parts[0])?;
        let day: i64 = parts[1].trim_end_matches(',').parse().ok()?;
        let year: i64 = parts[2].trim_end_matches(',').parse().ok()?;
        if (1..=31).contains(&day) && (1..=12).contains(&month) {
            return Some(format!("{year:04}-{month:02}-{day:02}"));
        }
    }
    None
}

pub(crate) fn parse_psx_historical(html: &str) -> Vec<Value> {
    let mut bars = Vec::new();
    let mut pos = 0usize;
    while let Some(rel_start) = html[pos..].find("<tr>") {
        let start = pos + rel_start + 4;
        let Some(rel_end) = html[start..].find("</tr>") else {
            break;
        };
        let row = &html[start..start + rel_end];
        pos = start + rel_end + 5;
        let mut cells: Vec<String> = Vec::new();
        let mut cpos = 0usize;
        while let Some(rel_td) = row[cpos..].find("<td") {
            let td_start = cpos + rel_td;
            let Some(gt) = row[td_start..].find('>') else {
                break;
            };
            let content_start = td_start + gt + 1;
            let Some(rel_close) = row[content_start..].find("</td>") else {
                break;
            };
            cells.push(row[content_start..content_start + rel_close].to_string());
            cpos = content_start + rel_close + 5;
        }
        if cells.len() < 6 {
            continue;
        }
        let Some(date) = parse_psx_date(&cells[0]) else {
            continue;
        };
        let open = parse_cell_num(&cells[1]);
        let high = parse_cell_num(&cells[2]);
        let low = parse_cell_num(&cells[3]);
        let close = parse_cell_num(&cells[4]);
        let volume = parse_cell_num(&cells[5]);
        let Some(close) = close.filter(|c| *c > 0.0) else {
            continue;
        };
        let time = parse_ms(&format!("{date}T00:00:00Z"));
        bars.push(json!({
            "date": date,
            "time": time.map(|t| json!(t)).unwrap_or(Value::Null),
            "open": value_from_f64(open.unwrap_or(close)),
            "high": value_from_f64(high.unwrap_or(close)),
            "low": value_from_f64(low.unwrap_or(close)),
            "close": value_from_f64(close),
            "volume": volume.map(value_from_f64).unwrap_or(Value::Null),
        }));
    }
    bars
}

pub(crate) fn psx_ticker(symbol: &str) -> String {
    symbol
        .trim()
        .to_uppercase()
        .trim_start_matches('^')
        .to_string()
}

async fn fetch_psx_month(symbol: &str, month: i64, year: i64) -> Vec<Value> {
    let body = format!(
        "symbol={}&month={}&year={}",
        uri_component(symbol),
        month,
        year
    );
    let res = safe_post(
        PSX_HISTORICAL,
        20_000,
        5 * 1024 * 1024,
        &[
            ("User-Agent", BROWSER_UA),
            ("Accept", "text/html,application/xhtml+xml"),
            ("X-Requested-With", "XMLHttpRequest"),
            ("Content-Type", "application/x-www-form-urlencoded"),
        ],
        &body,
    )
    .await;
    match res {
        Ok(r) if (200..300).contains(&r.status) => parse_psx_historical(&r.text),
        _ => Vec::new(),
    }
}

fn uri_component(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        let c = *b;
        if c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

fn civil_from_days(z_raw: i64) -> (i64, i64, i64) {
    let z = z_raw + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

pub(crate) async fn fetch_psx_index_chart(symbol: &str) -> Vec<Value> {
    let ticker = psx_ticker(symbol);
    if ticker.is_empty() {
        return Vec::new();
    }
    let now = now_ms();
    let days = now.div_euclid(86_400_000);
    let (year, month, _day) = civil_from_days(days);
    let tasks = (0..PSX_MONTHS).map(|i| {
        let total = year * 12 + (month - 1) - i as i64;
        let y = total.div_euclid(12);
        let m = total.rem_euclid(12) + 1;
        let ticker = ticker.clone();
        async move { fetch_psx_month(&ticker, m, y).await }
    });
    let months = join_all(tasks).await;
    let mut by_date: BTreeMap<String, Value> = BTreeMap::new();
    for bars in months {
        for bar in bars {
            if let Some(date) = bar.get("date").and_then(Value::as_str) {
                by_date.insert(date.to_string(), bar);
            }
        }
    }
    by_date.into_values().collect()
}

/* ------------------------------------------------------------ psx latest quote */

const PSX_EOD: &str = "https://dps.psx.com.pk/timeseries/eod";
const PSX_QUOTE_TTL_MS: i64 = 5 * 60 * 1000;

fn psx_quote_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, (i64, Option<(f64, f64)>)>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, (i64, Option<(f64, f64)>)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn js_num_opt(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>().ok().filter(|v| v.is_finite())
            }
        }
        Value::Bool(true) => Some(1.0),
        Value::Bool(false) | Value::Null => Some(0.0),
        _ => None,
    }
}

/// Latest PSX index quote `(price, changePct)`, cached 5 minutes.
pub(crate) async fn fetch_psx_index_quote(symbol: &str) -> Option<(f64, f64)> {
    let ticker = psx_ticker(symbol);
    if ticker.is_empty() {
        return None;
    }
    {
        let guard = psx_quote_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some((at, cached)) = guard.get(&ticker) {
            if now_ms() - *at < PSX_QUOTE_TTL_MS {
                return *cached;
            }
        }
    }
    let url = format!("{PSX_EOD}/{}", uri_component(&ticker));
    let quote = match safe_get(
        &url,
        15_000,
        2 * 1024 * 1024,
        &[
            ("User-Agent", BROWSER_UA),
            ("Accept", "text/html,application/xhtml+xml"),
            ("X-Requested-With", "XMLHttpRequest"),
        ],
    )
    .await
    {
        Ok(res) if (200..300).contains(&res.status) => {
            serde_json::from_str::<Value>(&res.text)
                .ok()
                .and_then(|json| {
                    let rows = json.get("data")?.as_array()?;
                    let latest = rows.first()?.as_array()?;
                    let price = js_num_opt(latest.get(1)).filter(|p| *p > 0.0)?;
                    let prev = rows
                        .get(1)
                        .and_then(Value::as_array)
                        .and_then(|r| js_num_opt(r.get(1)));
                    let change_pct = match prev {
                        Some(pc) if pc > 0.0 => ((price - pc) / pc) * 100.0,
                        _ => 0.0,
                    };
                    Some((price, change_pct))
                })
        }
        _ => None,
    };
    {
        let mut guard = psx_quote_cache().lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= 256 && !guard.contains_key(&ticker) {
            guard.clear();
        }
        guard.insert(ticker, (now_ms(), quote));
    }
    quote
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binance_symbols_intervals_limits_and_klines() {
        assert_eq!(binance_symbol("BTC").as_deref(), Some("BTCUSDT"));
        assert_eq!(binance_symbol("btcusdt").as_deref(), Some("BTCUSDT"));
        assert_eq!(binance_symbol("ETHUSD").as_deref(), Some("ETHUSDT"));
        assert_eq!(binance_symbol("BTC-USDT").as_deref(), Some("BTCUSDT"));
        assert_eq!(binance_symbol("AAPL"), None);
        assert_eq!(binance_interval("60m"), Some("1h"));
        assert_eq!(binance_interval("1mo"), Some("1M"));
        assert_eq!(binance_interval("3mo"), None);
        assert_eq!(binance_limit("3mo", "5m"), 1000);
        assert_eq!(binance_limit("1d", "1d"), 60);
        assert_eq!(binance_limit("6mo", "1d"), 182);
        assert_eq!(binance_limit("unknown", "60m"), 92);
        assert_eq!(binance_limit("unknown", "1h"), 1000);

        let rows = json!([
            [1760000000000i64, "100.5", "102", "99", "101", "1234.5", 1760000060000i64],
            [1760000060000i64, "101", "103", "100", "102", "2000", 1760000120000i64],
            [1760000120000i64, "102", "103", "100", "102", "2000", 1760000180000i64]
        ]);
        let bars = bars_from_klines(&rows);
        assert_eq!(bars.len(), 3);
        assert_eq!(bars[0]["open"], 100.5);
        assert_eq!(bars[0]["close"], 101);
        assert_eq!(bars[0]["volume"], 1234.5);
        assert_eq!(bars[0]["time"], 1760000000000i64);
        assert!(bars[0]["date"].as_str().unwrap().ends_with('Z'));
        // Rows with bad numbers are dropped.
        let bad = json!([[1, "x", 2, 3, 4, 5]]);
        assert!(bars_from_klines(&bad).is_empty());
    }

    #[test]
    fn parses_psx_historical_html_and_dates() {
        let html = r#"
        <table>
          <tr><td>Date</td><td>Open</td><td>High</td><td>Low</td><td>Close</td><td>Volume</td></tr>
          <tr>
            <td>Sep 16, 2026</td>
            <td>169,151.90</td>
            <td>169,382.01</td>
            <td>167,849.70</td>
            <td>168,021.80</td>
            <td>127,596,823</td>
          </tr>
          <tr>
            <td><span>Sep 17, 2026</span></td>
            <td></td>
            <td></td>
            <td></td>
            <td>168,500.00</td>
            <td></td>
          </tr>
        </table>"#;
        let bars = parse_psx_historical(html);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0]["date"], "2026-09-16");
        assert_eq!(bars[0]["open"], 169151.9);
        assert_eq!(bars[0]["high"], 169382.01);
        assert_eq!(bars[0]["low"], 167849.7);
        assert_eq!(bars[0]["close"], 168021.8);
        assert_eq!(bars[0]["volume"], 127596823);
        assert_eq!(bars[1]["date"], "2026-09-17");
        assert_eq!(bars[1]["open"], 168500.0);
        assert_eq!(bars[1]["volume"], Value::Null);
        assert_eq!(parse_psx_date("Sep 16, 2026").as_deref(), Some("2026-09-16"));
        assert_eq!(parse_psx_date("September 1, 2026").as_deref(), Some("2026-09-01"));
        assert_eq!(parse_psx_date("2026-09-16T10:00:00Z").as_deref(), Some("2026-09-16"));
        assert!(parse_psx_date("not a date").is_none());
        assert_eq!(psx_ticker(" ^kse100 "), "KSE100");
    }
}
