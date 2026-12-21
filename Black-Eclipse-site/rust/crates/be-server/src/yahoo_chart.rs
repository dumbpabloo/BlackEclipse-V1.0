//! Yahoo v8 chart fetch mirroring `src/lib/scraper/yahoo-chart.ts` helpers.
//!
//! Direct HTTPS read (SSRF-safe client) — one cheap request for stocks, ETFs,
//! crypto, futures and indices. Keeps the same `ChartSeries` shape used by the
//! former `asset-details` and `price-history` routes.

use serde_json::{json, Value};

use crate::index_registry::resolve_index;
use crate::journal_trades::{iso_from_ms, parse_ms};
use crate::market_feeds::forex_symbol_for_query;
use crate::safe_http::safe_get;
use crate::yahoo_bridge::yahoo_symbol;

const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

#[derive(Clone, Debug, Default)]
pub(crate) struct ChartMeta {
    pub price: Option<f64>,
    pub previous_close: Option<f64>,
    pub change_pct: Option<f64>,
    pub currency: Option<String>,
    pub long_name: Option<String>,
    pub short_name: Option<String>,
    #[allow(dead_code)]
    pub exchange: Option<String>,
    pub instrument_type: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct ChartSeries {
    #[allow(dead_code)]
    pub bars: Vec<Value>,
    pub meta: ChartMeta,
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

fn is_bare_date(text: &str) -> bool {
    text.len() == 10
        && text.as_bytes()[4] == b'-'
        && text.as_bytes()[7] == b'-'
        && text.chars().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                c == '-'
            } else {
                c.is_ascii_digit()
            }
        })
}

/// Inclusive epoch-ms bounds for a requested window (bare dates pad to EOD).
pub(crate) fn window_bounds(start: Option<&str>, end: Option<&str>) -> (Option<i64>, Option<i64>) {
    let parse = |value: Option<&str>, end_of_day: bool| -> Option<i64> {
        let text = value?.trim();
        if text.is_empty() {
            return None;
        }
        let date_only = is_bare_date(text);
        let parsed = if date_only {
            parse_ms(&format!("{text}T00:00:00Z"))
        } else {
            parse_ms(text)
        }?;
        Some(if end_of_day && date_only {
            parsed + 86_399_000
        } else {
            parsed
        })
    };
    (parse(start, false), parse(end, true))
}

pub(crate) fn select_chart_price(meta_price: Option<f64>, last_close: f64) -> f64 {
    let Some(meta) = meta_price else {
        return last_close;
    };
    if !meta.is_finite() || meta <= 0.0 {
        return last_close;
    }
    if last_close > 0.0 && ((meta / last_close) - 1.0).abs() > 0.05 {
        return last_close;
    }
    meta
}

fn opt_string(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn parse_chart_payload(json: &Value) -> Option<ChartSeries> {
    let result = json
        .get("chart")
        .and_then(|c| c.get("result"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())?;
    let ts = result.get("timestamp")?.as_array()?;
    let q = result
        .get("indicators")?
        .get("quote")?
        .as_array()?
        .first()?;
    if ts.is_empty() {
        return None;
    }
    let close_arr = q.get("close").and_then(Value::as_array);
    let mut bars: Vec<Value> = Vec::new();
    let mut last_close = 0.0f64;
    for (i, t) in ts.iter().enumerate() {
        let Some(secs) = t.as_f64().filter(|v| v.is_finite()) else {
            continue;
        };
        let clone_at = |key: &str| -> Value {
            q.get(key)
                .and_then(Value::as_array)
                .and_then(|arr| arr.get(i))
                .filter(|v| v.is_number())
                .cloned()
                .unwrap_or(Value::Null)
        };
        let close = close_arr
            .and_then(|arr| arr.get(i))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0);
        let Some(close) = close else {
            continue;
        };
        let ms = (secs * 1000.0) as i64;
        let date: String = iso_from_ms(ms).chars().take(10).collect();
        bars.push(json!({
            "date": date,
            "time": ms,
            "open": clone_at("open"),
            "high": clone_at("high"),
            "low": clone_at("low"),
            "close": close,
            "volume": clone_at("volume"),
        }));
        last_close = close;
    }
    if bars.len() < 2 {
        return None;
    }
    let m = result.get("meta");
    let meta_num = |key: &str| -> Option<f64> {
        m.and_then(|mv| mv.get(key))
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
    };
    let price = select_chart_price(meta_num("regularMarketPrice"), last_close);
    let previous_close = meta_num("previousClose")
        .filter(|v| *v > 0.0)
        .or_else(|| meta_num("chartPreviousClose").filter(|v| *v > 0.0));
    let change_pct = previous_close.map(|prev| ((price - prev) / prev) * 100.0);
    let m_obj = m;
    let exchange = opt_string(m_obj.and_then(|mv| mv.get("fullExchangeName")))
        .or_else(|| opt_string(m_obj.and_then(|mv| mv.get("exchangeName"))));
    Some(ChartSeries {
        bars,
        meta: ChartMeta {
            price: Some(price),
            previous_close,
            change_pct,
            currency: opt_string(m_obj.and_then(|mv| mv.get("currency"))),
            long_name: opt_string(m_obj.and_then(|mv| mv.get("longName"))),
            short_name: opt_string(m_obj.and_then(|mv| mv.get("shortName"))),
            exchange,
            instrument_type: opt_string(m_obj.and_then(|mv| mv.get("instrumentType"))),
        },
    })
}

pub(crate) async fn fetch_yahoo_chart_series(
    ticker: &str,
    range: &str,
    interval: &str,
    window: Option<(&str, &str)>,
) -> Option<ChartSeries> {
    let (start_ms, end_ms) = window_bounds(window.map(|(s, _)| s), window.map(|(_, e)| e));
    let span = if let Some(start) = start_ms {
        let mut s = format!("&period1={}", start / 1000);
        if let Some(end) = end_ms {
            s.push_str(&format!("&period2={}", end / 1000));
        }
        s
    } else {
        format!("&range={range}")
    };
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{}?interval={interval}&includePrePost=false{span}",
        uri_component(ticker)
    );
    let res = safe_get(
        &url,
        20_000,
        8 * 1024 * 1024,
        &[("User-Agent", BROWSER_UA), ("Accept", "application/json")],
    )
    .await
    .ok()?;
    if !(200..300).contains(&res.status) {
        return None;
    }
    let json: Value = serde_json::from_str(&res.text).ok()?;
    parse_chart_payload(&json)
}

/* ------------------------------------------------------------ candidates */

const EXCHANGE_SUFFIXES: [&str; 36] = [
    "PSX", "NS", "BO", "KA", "AS", "SW", "SS", "SZ", "BJ", "TW", "T", "KS", "KQ",
    "HK", "SI", "KL", "AX", "L", "DE", "PA", "TO", "SA", "MX", "ME", "IS", "JK",
    "BK", "VN", "NG", "CA", "JO", "SR", "AE", "EG", "US", "T",
];

pub(crate) fn strip_exchange_suffix(symbol: &str) -> String {
    let upper = symbol.trim().to_uppercase();
    let mut suffixes: Vec<&str> = EXCHANGE_SUFFIXES
        .iter()
        .copied()
        .filter(|s| *s != "T")
        .collect();
    suffixes.push("T");
    // Longest first (mirrors the TS regex ordering); dedupe.
    suffixes.sort_by(|a, b| b.len().cmp(&a.len()));
    suffixes.dedup();
    for suffix in suffixes {
        let needle = format!(".{}", suffix.to_uppercase());
        if upper.len() > needle.len() && upper.ends_with(&needle) {
            return upper[..upper.len() - needle.len()].to_string();
        }
    }
    upper
}

/// Candidate Yahoo tickers for a symbol+market, in try order.
pub(crate) fn yahoo_chart_candidates(symbol: &str, market: &str) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    if let Some(def) = resolve_index(symbol) {
        if def.get("provider").and_then(Value::as_str) == Some("yahoo") {
            if let Some(sym) = def.get("symbol").and_then(Value::as_str) {
                candidates.push(sym.to_string());
                if !candidates.iter().any(|c| c == symbol) {
                    candidates.push(symbol.to_string());
                }
            }
            return candidates;
        }
    }
    let upper = symbol.trim().to_uppercase();
    if let Some(fx) = forex_symbol_for_query(&upper) {
        candidates.push(fx.to_string());
        if !candidates.iter().any(|c| c == &upper) {
            candidates.push(upper);
        }
        return candidates;
    }
    candidates.push(yahoo_symbol(symbol, market));
    let fallbacks: [(&str, &[&str]); 8] = [
        ("PK", &[".KA"]),
        ("VN", &["", ".HM"]),
        ("TH", &["", ".BK"]),
        ("MX", &["", ".MX"]),
        ("NG", &["", ".LG"]),
        ("EG", &["", ".CA"]),
        ("ID", &["", ".JK"]),
        ("ZA", &["", ".JO"]),
    ];
    let bare = strip_exchange_suffix(symbol);
    if let Some((_, suffixes)) = fallbacks.iter().find(|(m, _)| *m == market) {
        for suffix in *suffixes {
            let candidate = if suffix.is_empty() {
                bare.clone()
            } else {
                format!("{bare}{suffix}")
            };
            if !candidates.iter().any(|c| c == &candidate) {
                candidates.push(candidate);
            }
        }
    }
    if bare != symbol.trim().to_uppercase() && !candidates.iter().any(|c| c == &bare) {
        candidates.push(bare);
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chart_payload_and_guards_stale_meta_price() {
        let payload = json!({
            "chart": {"result": [{
                "timestamp": [1760000000, 1760086400, 1760172800],
                "indicators": {"quote": [{
                    "open": [100.0, 101.0, null],
                    "high": [102.0, 103.0, 104.0],
                    "low": [99.0, 100.0, 102.0],
                    "close": [101.0, 0, 102.0],
                    "volume": [1000, 2000, 3000]
                }]},
                "meta": {
                    "regularMarketPrice": 102.5,
                    "previousClose": 101.0,
                    "currency": "USD",
                    "longName": "Test Corp",
                    "fullExchangeName": "NasdaqGS",
                    "instrumentType": "EQUITY"
                }
            }]}
        });
        let series = parse_chart_payload(&payload).unwrap();
        assert_eq!(series.bars.len(), 2);
        assert_eq!(series.bars[0]["close"], 101.0);
        assert_eq!(series.bars[0]["volume"], 1000);
        assert_eq!(series.bars[1]["close"], 102.0);
        let date0 = series.bars[0]["date"].as_str().unwrap();
        assert_eq!(date0.len(), 10);
        let meta = series.meta;
        assert_eq!(meta.price, Some(102.5));
        assert_eq!(meta.previous_close, Some(101.0));
        assert_eq!(meta.currency.as_deref(), Some("USD"));
        assert_eq!(meta.long_name.as_deref(), Some("Test Corp"));
        assert_eq!(meta.exchange.as_deref(), Some("NasdaqGS"));
        assert_eq!(meta.instrument_type.as_deref(), Some("EQUITY"));
        assert!(meta.change_pct.unwrap() > 1.0);

        // A bogus regularMarketPrice more than 5% from the last close is ignored.
        let mut stale = payload.clone();
        stale["chart"]["result"][0]["meta"]["regularMarketPrice"] = json!(500.0);
        let series = parse_chart_payload(&stale).unwrap();
        assert_eq!(series.meta.price, Some(102.0));

        // Fewer than two valid bars -> null.
        let mut one = payload.clone();
        one["chart"]["result"][0]["timestamp"] = json!([1760000000, 1760086400]);
        one["chart"]["result"][0]["indicators"]["quote"][0]["close"] = json!([101.0, 0]);
        assert!(parse_chart_payload(&one).is_none());
    }

    #[test]
    fn window_bounds_pad_bare_dates_and_candidates_follow_registry() {
        let (s, e) = window_bounds(Some("2026-01-02"), Some("2026-01-03"));
        assert_eq!(e.unwrap() - s.unwrap(), 86_400_000 + 86_399_000);
        let (s, e) = window_bounds(Some("2026-01-02T10:00:00Z"), Some("2026-01-02T11:00:00Z"));
        assert_eq!(e.unwrap() - s.unwrap(), 3_600_000);
        assert_eq!(window_bounds(None, None), (None, None));
        assert_eq!(window_bounds(Some(""), Some("  ")), (None, None));

        assert_eq!(yahoo_chart_candidates("SPX", "US"), vec!["^GSPC", "SPX"]);
        assert_eq!(yahoo_chart_candidates("EURUSD", "FX"), vec!["EURUSD=X", "EURUSD"]);
        assert_eq!(
            yahoo_chart_candidates("OGDC", "PK"),
            vec!["OGDC.PSX", "OGDC.KA"]
        );
        assert_eq!(
            yahoo_chart_candidates("OGDC.PSX", "PK"),
            vec!["OGDC.PSX", "OGDC.KA", "OGDC"]
        );
        assert_eq!(strip_exchange_suffix("0700.HK"), "0700");
        assert_eq!(strip_exchange_suffix("BRK.B"), "BRK.B");
    }
}
