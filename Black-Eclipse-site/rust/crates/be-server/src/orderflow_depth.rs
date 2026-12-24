//! Native `GET /api/orderflow/depth-map` — persisted depth-history segments
//! read/ingest plus the time×price grid builder (mirrors `depth-history.ts` and
//! `depth-map.ts`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

const DEFAULT_RES_MS: i64 = 10_000;

#[derive(Clone)]
struct DepthMapState {
    db: JddsDb,
}

pub fn build_orderflow_depth_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/orderflow/depth-map", get(depth_map))
        .with_state(DepthMapState { db })
}

/* --------------------------------------------------------------- time utils */

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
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

fn iso_from_ms(ms: i64, zulu: bool) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil_from_days(days);
    let suffix = if zulu { "Z" } else { "+00:00" };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}{suffix}",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn parse_iso_ms(text: &str) -> Option<i64> {
    let s = text.trim();
    if s.len() < 10 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let mut ms = (era * 146_097 + doe - 719_468) * 86_400_000;
    if s.len() > 10 {
        let time = &s[11..];
        let main = time
            .strip_suffix('Z')
            .or_else(|| time.strip_suffix('z'))
            .unwrap_or_else(|| {
                time.rsplit_once(['+', '-'])
                    .map(|(stem, _)| stem)
                    .unwrap_or(time)
            });
        let mut parts = main.split(':');
        let h: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let mi: i64 = parts.next().unwrap_or("0").parse().ok()?;
        let sec_part = parts.next().unwrap_or("0");
        let (sec, frac) = if let Some((sec, frac)) = sec_part.split_once('.') {
            let sec: i64 = sec.parse().ok()?;
            let mut digits: String = frac.chars().take(3).collect();
            while digits.len() < 3 {
                digits.push('0');
            }
            (sec, digits.parse::<i64>().ok()?)
        } else {
            (sec_part.parse().ok()?, 0)
        };
        ms += h * 3_600_000 + mi * 60_000 + sec * 1000 + frac;
    }
    Some(ms)
}

fn parse_time(value: Option<&String>, fallback: i64) -> i64 {
    let Some(raw) = value else { return fallback };
    if raw.is_empty() {
        return fallback;
    }
    if let Ok(n) = raw.parse::<f64>() {
        if n.is_finite() && n > 0.0 {
            return n as i64;
        }
    }
    parse_iso_ms(raw).unwrap_or(fallback)
}

fn js_num(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        _ => None,
    }
}

/* ------------------------------------------------------------ level parsing */

fn parse_depth_levels(raw: &Value) -> Vec<(f64, f64)> {
    let parsed = match raw {
        Value::String(s) => match serde_json::from_str::<Value>(s) {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        },
        other => other.clone(),
    };
    let Some(items) = parsed.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in items {
        let (price, qty) = if let Some(arr) = entry.as_array() {
            if arr.len() < 2 {
                continue;
            }
            (js_num(arr.get(0)), js_num(arr.get(1)))
        } else if let Some(obj) = entry.as_object() {
            (
                js_num(obj.get("price")),
                js_num(obj.get("qty").or_else(|| obj.get("size"))),
            )
        } else {
            continue;
        };
        let (Some(price), Some(qty)) = (price, qty) else {
            continue;
        };
        if price > 0.0 && qty > 0.0 {
            out.push((price, qty));
        }
    }
    out
}

/* --------------------------------------------------------- segment encoding */

fn segment_span_ms(res_ms: i64) -> i64 {
    let res = if res_ms > 0 { res_ms } else { DEFAULT_RES_MS };
    (res * 60).max(60_000)
}

fn segment_start(ts: i64, res_ms: i64) -> i64 {
    let span = segment_span_ms(res_ms);
    ts.div_euclid(span) * span
}

#[derive(Clone)]
struct Snap {
    ts: i64,
    bids: Vec<(f64, f64)>,
    asks: Vec<(f64, f64)>,
}

fn normalize_snapshots(snapshots: Vec<Snap>) -> Vec<Snap> {
    let mut by_ts: BTreeMap<i64, Snap> = BTreeMap::new();
    for snap in snapshots {
        if snap.ts <= 0 || (snap.bids.is_empty() && snap.asks.is_empty()) {
            continue;
        }
        by_ts.insert(snap.ts, snap);
    }
    by_ts.into_values().collect()
}

fn encode_segment(snapshots: &[Snap], res_ms: i64) -> String {
    let normalized = normalize_snapshots(snapshots.to_vec());
    let mut rows = Vec::new();
    for snap in normalized {
        rows.push(json!([
            snap.ts,
            snap.bids.iter().map(|(p, q)| json!([p, q])).collect::<Vec<_>>(),
            snap.asks.iter().map(|(p, q)| json!([p, q])).collect::<Vec<_>>(),
        ]));
    }
    json!({
        "v": 1,
        "res": res_ms.max(1),
        "s": rows,
    })
    .to_string()
}

fn decode_segment(payload: &str) -> Result<Vec<Snap>, String> {
    if payload.trim().is_empty() {
        return Err("empty depth segment payload".into());
    }
    let parsed: Value = serde_json::from_str(payload).map_err(|_| "not JSON".to_string())?;
    let obj = parsed.as_object().ok_or("segment must be object")?;
    if obj.get("v").and_then(Value::as_i64) != Some(1) {
        return Err("unsupported version".into());
    }
    let res = js_num(obj.get("res")).unwrap_or(0.0);
    if res <= 0.0 || !res.is_finite() {
        return Err("invalid res".into());
    }
    let rows = obj
        .get("s")
        .and_then(Value::as_array)
        .ok_or("no snapshot list")?;
    let mut snapshots = Vec::new();
    for row in rows {
        let arr = row.as_array().ok_or("malformed row")?;
        if arr.len() < 3 {
            return Err("malformed row".into());
        }
        let ts = js_num(arr.get(0)).unwrap_or(0.0) as i64;
        if ts <= 0 {
            return Err("bad timestamp".into());
        }
        snapshots.push(Snap {
            ts,
            bids: parse_depth_levels(arr.get(1).unwrap_or(&Value::Null)),
            asks: parse_depth_levels(arr.get(2).unwrap_or(&Value::Null)),
        });
    }
    snapshots.sort_by_key(|s| s.ts);
    Ok(snapshots)
}

/* --------------------------------------------------------------- repository */

async fn read_depth_history(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    venue: Option<&str>,
    from: i64,
    to: i64,
    res_ms: i64,
) -> Result<(Vec<Snap>, usize, Option<i64>, Vec<String>), sqlx::Error> {
    let span = segment_span_ms(res_ms);
    let first_start = from.div_euclid(span) * span;
    let last_start = to.div_euclid(span) * span;
    let sql = if venue.is_some() {
        r#"SELECT venue, payload, knownUntil FROM DepthHistorySegment
           WHERE symbol = ?1 AND resMs = ?2 AND ts >= ?3 AND ts <= ?4 AND venue = ?5
           ORDER BY ts ASC"#
    } else {
        r#"SELECT venue, payload, knownUntil FROM DepthHistorySegment
           WHERE symbol = ?1 AND resMs = ?2 AND ts >= ?3 AND ts <= ?4
           ORDER BY ts ASC"#
    };
    let mut q = sqlx::query(sql)
        .bind(symbol)
        .bind(res_ms)
        .bind(iso_from_ms(first_start, false))
        .bind(iso_from_ms(last_start, false));
    if let Some(venue) = venue {
        q = q.bind(venue);
    }
    let rows = q.fetch_all(pool).await?;
    let mut snapshots: Vec<Snap> = Vec::new();
    let mut segments = 0usize;
    let mut latest_known: Option<i64> = None;
    let mut venues: BTreeSet<String> = BTreeSet::new();
    for row in rows {
        let payload: String = row.get("payload");
        let Ok(decoded) = decode_segment(&payload) else {
            continue;
        };
        // Check the envelope's res as well.
        if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&payload) {
            let res = js_num(obj.get("res")).unwrap_or(0.0);
            if res.floor() as i64 != res_ms {
                continue;
            }
        }
        segments += 1;
        let row_venue: String = row.get("venue");
        venues.insert(row_venue);
        if let Some(known_text) = row.get::<Option<String>, _>("knownUntil") {
            if let Some(known) = parse_iso_ms(&known_text) {
                latest_known = Some(latest_known.map_or(known, |v| v.max(known)));
            }
        }
        for snap in decoded {
            if snap.ts < from || snap.ts > to {
                continue;
            }
            snapshots.push(snap);
        }
    }
    snapshots.sort_by_key(|s| s.ts);
    Ok((snapshots, segments, latest_known, venues.into_iter().collect()))
}

struct IngestStats {
    snapshots: usize,
    written: usize,
}

async fn ingest_depth_snapshots(
    pool: &sqlx::SqlitePool,
    symbol: &str,
    venue: Option<&str>,
    from: Option<i64>,
    to: Option<i64>,
    res_ms: i64,
) -> Result<IngestStats, sqlx::Error> {
    let sql = match (venue.is_some(), from.is_some() || to.is_some()) {
        (false, false) => "SELECT symbol, venue, ts, bids, asks FROM DepthSnapshot WHERE symbol = ?1 ORDER BY ts ASC LIMIT 20000",
        (true, false) => "SELECT symbol, venue, ts, bids, asks FROM DepthSnapshot WHERE symbol = ?1 AND venue = ?2 ORDER BY ts ASC LIMIT 20000",
        (false, true) => "SELECT symbol, venue, ts, bids, asks FROM DepthSnapshot WHERE symbol = ?1 AND ts >= ?2 AND ts <= ?3 ORDER BY ts ASC LIMIT 20000",
        (true, true) => "SELECT symbol, venue, ts, bids, asks FROM DepthSnapshot WHERE symbol = ?1 AND venue = ?2 AND ts >= ?3 AND ts <= ?4 ORDER BY ts ASC LIMIT 20000",
    };
    let from_ms = from.unwrap_or(0);
    let to_ms = to.unwrap_or(i64::MAX / 2);
    let mut q = sqlx::query(sql).bind(symbol);
    if let Some(venue) = venue {
        q = q.bind(venue);
    }
    if from.is_some() || to.is_some() {
        q = q.bind(iso_from_ms(from_ms, false)).bind(iso_from_ms(to_ms, false));
    }
    let rows = q.fetch_all(pool).await?;
    let mut groups: HashMap<(String, String, i64), Vec<Snap>> = HashMap::new();
    let mut stats = IngestStats {
        snapshots: 0,
        written: 0,
    };
    for row in rows {
        let ts_text: String = row.get("ts");
        let Some(ts) = parse_iso_ms(&ts_text) else {
            continue;
        };
        let row_symbol: String = row.get("symbol");
        let row_venue: String = row.get("venue");
        let symbol = row_symbol.trim().to_uppercase();
        if symbol.is_empty() || row_venue.is_empty() {
            continue;
        }
        let bids = parse_depth_levels(&Value::String(row.get("bids")));
        let asks = parse_depth_levels(&Value::String(row.get("asks")));
        if bids.is_empty() && asks.is_empty() {
            continue;
        }
        let start = segment_start(ts, res_ms);
        groups
            .entry((symbol, row_venue, start))
            .or_default()
            .push(Snap { ts, bids, asks });
        stats.snapshots += 1;
    }
    for ((symbol, venue, start), snapshots) in groups {
        let existing = sqlx::query(
            "SELECT id, payload, priceStep FROM DepthHistorySegment
             WHERE symbol = ?1 AND venue = ?2 AND resMs = ?3 AND ts = ?4",
        )
        .bind(&symbol)
        .bind(&venue)
        .bind(res_ms)
        .bind(iso_from_ms(start, false))
        .fetch_optional(pool)
        .await?;
        let mut merged = snapshots;
        if let Some(row) = &existing {
            if let Ok(decoded) = decode_segment(&row.get::<String, _>("payload")) {
                let mut all = decoded;
                all.extend(merged);
                merged = all;
            }
        }
        let merged = normalize_snapshots(merged);
        if merged.is_empty() {
            continue;
        }
        let payload = encode_segment(&merged, res_ms);
        let latest = merged.last().map(|s| s.ts).unwrap_or(start);
        if let Some(row) = existing {
            let price_step: f64 = row.get("priceStep");
            let price_step = if price_step > 0.0 { price_step } else { 0.0 };
            sqlx::query(
                r#"UPDATE DepthHistorySegment
                   SET priceStep = ?2, knownUntil = ?3, format = 'lsdm-json-v1',
                       payload = ?4,
                       updatedAt = strftime('%Y-%m-%dT%H:%M:%f+00:00','now')
                   WHERE id = ?1"#,
            )
            .bind(row.get::<i64, _>("id"))
            .bind(price_step)
            .bind(iso_from_ms(latest, false))
            .bind(payload)
            .execute(pool)
            .await?;
        } else {
            sqlx::query(
                r#"INSERT INTO DepthHistorySegment
                     (symbol, venue, ts, resMs, priceStep, knownUntil, format, payload, createdAt, updatedAt)
                   VALUES (?1, ?2, ?3, ?4, 0, ?5, 'lsdm-json-v1', ?6,
                           strftime('%Y-%m-%dT%H:%M:%f+00:00','now'),
                           strftime('%Y-%m-%dT%H:%M:%f+00:00','now'))"#,
            )
            .bind(&symbol)
            .bind(&venue)
            .bind(iso_from_ms(start, false))
            .bind(res_ms)
            .bind(iso_from_ms(latest, false))
            .bind(payload)
            .execute(pool)
            .await?;
        }
        stats.written += 1;
    }
    Ok(stats)
}

/* --------------------------------------------------------------- grid math */

fn nice_step(raw: f64) -> f64 {
    if !raw.is_finite() || raw <= 0.0 {
        return 0.01;
    }
    let exponent = raw.log10().floor();
    let fraction = raw / 10f64.powf(exponent);
    let nice = if fraction <= 1.0 {
        1.0
    } else if fraction <= 2.0 {
        2.0
    } else if fraction <= 5.0 {
        5.0
    } else {
        10.0
    };
    nice * 10f64.powf(exponent)
}

fn derive_step(prices: &[f64]) -> f64 {
    let mut ordered: Vec<f64> = prices
        .iter()
        .filter(|p| p.is_finite())
        .map(|p| (p * 1e12).round() / 1e12)
        .collect();
    ordered.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    ordered.dedup();
    let mut gaps = Vec::new();
    for pair in ordered.windows(2) {
        if pair[1] > pair[0] {
            gaps.push(pair[1] - pair[0]);
        }
    }
    if !gaps.is_empty() {
        return gaps
            .into_iter()
            .fold(f64::INFINITY, f64::min);
    }
    if ordered.len() >= 2 {
        return nice_step(((ordered[ordered.len() - 1] - ordered[0]) / 60.0).max(1e-8));
    }
    0.01
}

fn build_depth_grid(
    snapshots: &[Snap],
    from: i64,
    to: i64,
    res_opt: i64,
    price_step_opt: f64,
) -> (Value, bool) {
    // returns grid JSON + whether a reason is present
    let max_rows = 120usize;
    let max_cells = 120_000usize;
    let mut res = if res_opt > 0 { res_opt } else { DEFAULT_RES_MS };
    let mut columns_raw = ((to - from) / res) + 1;
    if columns_raw < 1 {
        columns_raw = 1;
    }
    let mut columns = columns_raw as usize;
    if columns > 2000 {
        res = ((to - from) as f64 / 1999.0).ceil() as i64;
        let cols = (to - from) / res + 1;
        columns = cols.max(1) as usize;
    }
    let mut parsed: Vec<Snap> = snapshots
        .iter()
        .filter(|s| s.ts > 0)
        .cloned()
        .collect();
    parsed.sort_by_key(|s| s.ts);

    let base = |rows: usize,
                lo: f64,
                hi: f64,
                steps_per_row: usize,
                price_scale: f64,
                known_until: Option<i64>,
                reference: f64,
                known: Vec<bool>,
                shares: Vec<Vec<Value>>,
                extra_reason: Option<&str>|
     -> Value {
        let mut obj = Map::new();
        obj.insert("from".into(), json!(from));
        obj.insert("to".into(), json!(to));
        obj.insert("res".into(), json!(res));
        obj.insert("columns".into(), json!(columns));
        obj.insert("rows".into(), json!(rows));
        obj.insert("lo".into(), json!(lo));
        obj.insert("hi".into(), json!(hi));
        obj.insert("stepsPerRow".into(), json!(steps_per_row));
        obj.insert("tickSteps".into(), json!(1));
        obj.insert("priceScale".into(), json!(price_scale));
        obj.insert(
            "knownUntil".into(),
            known_until.map(|v| json!(v)).unwrap_or(Value::Null),
        );
        obj.insert("reference".into(), json!(reference));
        obj.insert(
            "known".into(),
            Value::Array(known.into_iter().map(Value::Bool).collect()),
        );
        obj.insert(
            "shares".into(),
            Value::Array(shares.into_iter().map(Value::Array).collect()),
        );
        if let Some(reason) = extra_reason {
            obj.insert("reason".into(), json!(reason));
        }
        Value::Object(obj)
    };

    if parsed.is_empty() {
        return (
            base(
                0, 0.0, 0.0, 1, 1.0, None, 1.0,
                vec![false; columns],
                Vec::new(),
                Some("no depth snapshots in this window"),
            ),
            true,
        );
    }
    let mut prices: Vec<f64> = Vec::new();
    for snap in &parsed {
        for (p, _) in &snap.bids {
            prices.push(*p);
        }
        for (p, _) in &snap.asks {
            prices.push(*p);
        }
    }
    if prices.is_empty() {
        return (
            base(
                0, 0.0, 0.0, 1, 1.0,
                Some(parsed.last().map(|s| s.ts).unwrap_or(0)),
                1.0,
                vec![false; columns],
                Vec::new(),
                Some("depth snapshots have no levels"),
            ),
            true,
        );
    }
    let step = if price_step_opt > 0.0 {
        price_step_opt
    } else {
        derive_step(&prices)
    };
    let lo_raw = prices.iter().fold(f64::INFINITY, |a, b| a.min(*b));
    let hi_raw = prices.iter().fold(f64::NEG_INFINITY, |a, b| a.max(*b));
    let span_steps = (((hi_raw - lo_raw) / step).ceil() as i64 + 1).max(1) as f64;
    let mut steps_per_row = ((span_steps / max_rows as f64).ceil() as i64).max(1) as f64;
    let mut rows = ((span_steps / steps_per_row).ceil() as i64).max(1) as usize;
    while rows * columns > max_cells && (steps_per_row as i64) < (span_steps as i64) {
        steps_per_row *= 2.0;
        rows = ((span_steps / steps_per_row).ceil() as i64).max(1) as usize;
    }
    let row_step = step * steps_per_row;
    let lo = (lo_raw / row_step).floor() * row_step;

    let mut shares: Vec<Vec<Value>> = vec![vec![Value::Null; columns]; rows];
    let mut known = vec![false; columns];
    let mut cursor = 0usize;
    let mut latest: Option<&Snap> = None;
    for col in 0..columns {
        let col_end = from + (col as i64 + 1) * res;
        while cursor < parsed.len() && parsed[cursor].ts < col_end {
            if parsed[cursor].ts >= from {
                latest = Some(&parsed[cursor]);
            }
            cursor += 1;
        }
        let Some(latest) = latest else { continue };
        known[col] = true;
        let mut acc = vec![0.0f64; rows];
        for (price, qty) in latest.bids.iter().chain(latest.asks.iter()) {
            let idx = ((price - lo) / row_step).floor() as i64;
            if idx >= 0 && (idx as usize) < rows {
                acc[idx as usize] += *qty;
            }
        }
        for (r, value) in acc.into_iter().enumerate() {
            shares[r][col] = json!(value);
        }
    }
    let mut positives: Vec<f64> = shares
        .iter()
        .flatten()
        .filter_map(|v| v.as_f64())
        .filter(|v| *v > 0.0)
        .collect();
    positives.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let reference = if !positives.is_empty() {
        let idx = ((positives.len() as f64 * 0.995).floor() as usize)
            .min(positives.len() - 1);
        positives[idx]
    } else {
        1.0
    };
    let known_until = parsed.last().map(|s| s.ts);
    let hi = lo + rows as f64 * steps_per_row * step;
    (
        base(
            rows,
            lo,
            hi,
            steps_per_row as usize,
            step,
            known_until,
            reference.max(1.0),
            known,
            shares,
            None,
        ),
        false,
    )
}

/* ------------------------------------------------------------------- route */

fn opt_iso_z(ms: Option<i64>) -> Value {
    ms.map(|v| json!(iso_from_ms(v, true))).unwrap_or(Value::Null)
}

async fn depth_map(
    State(state): State<DepthMapState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let symbol = params
        .get("symbol")
        .map(|s| s.trim().to_uppercase())
        .unwrap_or_default();
    if symbol.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"available": false, "reason": "symbol required"})),
        )
            .into_response();
    }
    let now = now_ms();
    let from = parse_time(params.get("from"), now - 3_600_000);
    let to = parse_time(params.get("to"), now + 60_000);
    let venue = params.get("venue").map(|s| s.trim()).unwrap_or("").to_string();
    let res_seconds = params
        .get("res")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0);
    let res_ms = match res_seconds {
        Some(v) => (v.floor().clamp(1.0, 60.0) as i64) * 1000,
        None => DEFAULT_RES_MS,
    };
    let requested_step = params
        .get("priceStep")
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0);
    let source = params
        .get("source")
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_default();
    let pool = state.db.pool();

    let mut snapshots: Vec<Snap> = Vec::new();
    let mut segment_count = 0usize;
    let mut latest_known: Option<i64> = None;
    let mut venues: Vec<String> = Vec::new();
    let mut ingested = 0usize;
    let mut ingested_segments = 0usize;

    if source != "snapshots" {
        match read_depth_history(
            pool,
            &symbol,
            if venue.is_empty() { None } else { Some(&venue) },
            from,
            to,
            res_ms,
        )
        .await
        {
            Ok((snaps, segs, latest, v)) => {
                snapshots = snaps;
                segment_count = segs;
                latest_known = latest;
                venues = v;
            }
            Err(_) => {
                snapshots = Vec::new();
            }
        }
        if snapshots.is_empty() {
            if let Ok(stats) = ingest_depth_snapshots(
                pool,
                &symbol,
                if venue.is_empty() { None } else { Some(&venue) },
                Some(from),
                Some(to),
                res_ms,
            )
            .await
            {
                ingested = stats.snapshots;
                ingested_segments = stats.written;
                if stats.written > 0 {
                    if let Ok((snaps, segs, latest, v)) = read_depth_history(
                        pool,
                        &symbol,
                        if venue.is_empty() { None } else { Some(&venue) },
                        from,
                        to,
                        res_ms,
                    )
                    .await
                    {
                        snapshots = snaps;
                        segment_count = segs;
                        latest_known = latest;
                        venues = v;
                    }
                }
            }
        }
    }

    if snapshots.is_empty() {
        let venue_out = if venue.is_empty() {
            venues.first().cloned().map(Value::String).unwrap_or(Value::Null)
        } else {
            Value::String(venue)
        };
        let reason = if source == "snapshots" || ingested == 0 {
            "no stored depth history in this window — enable the orderflow collector"
        } else {
            "stored depth snapshots produced no persisted depth-history segments"
        };
        return Json(json!({
            "available": false,
            "symbol": symbol,
            "venue": venue_out,
            "from": from,
            "to": to,
            "res": res_ms,
            "reason": reason,
            "source": "jdds",
            "derived": false,
            "freshness": "unavailable",
            "segments": segment_count,
            "ingested": ingested,
            "ingestedSegments": ingested_segments,
        }))
        .into_response();
    }

    let (grid, _has_reason) = build_depth_grid(
        &snapshots,
        from,
        to,
        res_ms,
        requested_step.unwrap_or(0.0),
    );
    let grid_obj = grid.as_object().cloned().unwrap_or_default();
    let available = grid_obj.get("rows").and_then(Value::as_i64).unwrap_or(0) > 0;
    let venue_out = if !venue.is_empty() {
        json!(venue)
    } else if let Some(first) = venues.first() {
        json!(first)
    } else {
        Value::Null
    };
    let mut out = Map::new();
    out.insert("available".into(), json!(available));
    out.insert("symbol".into(), json!(symbol));
    out.insert("venue".into(), venue_out);
    if !venues.is_empty() {
        out.insert("venues".into(), json!(venues));
    }
    out.insert(
        "source".into(),
        json!(if segment_count > 0 { "depth-history" } else { "snapshots" }),
    );
    out.insert("derived".into(), json!(false));
    out.insert("freshness".into(), json!("historical"));
    out.insert("retrievedAt".into(), json!(iso_from_ms(now_ms(), true)));
    out.insert("snapshots".into(), json!(snapshots.len()));
    out.insert("segments".into(), json!(segment_count));
    out.insert("ingested".into(), json!(ingested));
    out.insert("ingestedSegments".into(), json!(ingested_segments));
    if ingested > 0 {
        out.insert("ingestedAt".into(), json!(iso_from_ms(now_ms(), true)));
    }
    let grid_known = grid_obj.get("knownUntil").cloned().unwrap_or(Value::Null);
    for (k, v) in grid_obj {
        if k == "knownUntil" && v.is_null() && latest_known.is_some() {
            out.insert("knownUntil".into(), opt_iso_z(latest_known));
        } else {
            out.insert(k, v);
        }
    }
    if !out.contains_key("knownUntil") {
        out.insert("knownUntil".into(), grid_known);
    }
    Json(Value::Object(out)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn depth_grid_and_paths_match_rules() {
        let snaps = vec![
            Snap { ts: 10_000, bids: vec![(100.0, 2.0)], asks: vec![(101.0, 1.0)] },
            Snap { ts: 20_000, bids: vec![(100.0, 4.0)], asks: vec![(101.0, 3.0)] },
        ];
        let (grid, has_reason) = build_depth_grid(&snaps, 0, 30_000, 10_000, 0.0);
        assert!(!has_reason);
        assert_eq!(grid["columns"], 4);
        assert!(grid["rows"].as_i64().unwrap() >= 1);
        assert_eq!(grid["known"], json!([false, true, true, true]));
        assert_eq!(grid["knownUntil"], 20_000);

        let (empty, has_reason) = build_depth_grid(&[], 0, 30_000, 10_000, 0.0);
        assert!(has_reason);
        assert_eq!(empty["reason"], "no depth snapshots in this window");
    }

    #[tokio::test]
    async fn depth_map_ingests_raw_snapshots_lazily() {
        let path = std::env::temp_dir().join(format!(
            "be-depth-map-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE DepthSnapshot (id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL, venue TEXT NOT NULL, ts DATETIME NOT NULL,
                bids TEXT NOT NULL, asks TEXT NOT NULL)"#,
            r#"CREATE TABLE DepthHistorySegment (id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL, venue TEXT NOT NULL, ts DATETIME NOT NULL,
                resMs INTEGER NOT NULL, priceStep REAL NOT NULL DEFAULT 0,
                knownUntil DATETIME NOT NULL, format TEXT NOT NULL DEFAULT 'lsdm-json-v1',
                payload TEXT NOT NULL, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL,
                UNIQUE(symbol, venue, resMs, ts))"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        let now = now_ms();
        // Align both snapshots inside one 10-minute segment so the test cannot
        // straddle a segment boundary (which depends on wall-clock time).
        let segment_base = ((now - 120_000) / 600_000) * 600_000;
        let t1 = segment_base + 10_000;
        let t2 = t1 + 10_000;
        for (ts, bid, ask) in [(t1, 100.0, 101.0), (t2, 100.0, 101.0)] {
            sqlx::query("INSERT INTO DepthSnapshot (symbol, venue, ts, bids, asks) VALUES ('BTCUSDT','binance',?1,?2,?3)")
                .bind(iso_from_ms(ts, false))
                .bind(format!("[[{},2]]", bid))
                .bind(format!("[[{},1]]", ask))
                .execute(db.pool()).await.unwrap();
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_orderflow_depth_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let body: Value = crate::safe_http::shared_client()
            .get(format!("{base}/api/orderflow/depth-map?symbol=BTCUSDT&from={}&to={}", t1 - 1000, t2 + 1000))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(body["available"], true);
        assert_eq!(body["ingested"], 2);
        assert_eq!(body["ingestedSegments"], 1);
        assert_eq!(body["source"], "depth-history");
        assert_eq!(body["snapshots"], 2);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
