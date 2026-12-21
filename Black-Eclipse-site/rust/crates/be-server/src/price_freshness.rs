//! Pure freshness/TTL helpers for price-history payloads, mirroring
//! `src/lib/chart/price-history-ttl.ts` and `observation-freshness.ts`.

use serde_json::{json, Value};

use crate::journal_trades::{iso_from_ms, parse_ms};

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

pub(crate) fn ttl_for_interval(interval: &str) -> i64 {
    match interval {
        "1s" => 5 * 1000,
        "1m" => 30 * 1000,
        "5m" => 60 * 1000,
        "15m" | "30m" => 2 * 60 * 1000,
        "60m" => 5 * 60 * 1000,
        _ => 10 * 60 * 1000,
    }
}

fn rule_for_interval(interval: &str) -> (i64, i64) {
    match interval.to_lowercase().as_str() {
        "1m" => (2 * MINUTE, 15 * MINUTE),
        "5m" => (10 * MINUTE, 60 * MINUTE),
        "15m" => (30 * MINUTE, 4 * HOUR),
        "30m" => (60 * MINUTE, 8 * HOUR),
        "60m" | "1h" => (2 * HOUR, 2 * DAY),
        "1d" => (30 * HOUR, 5 * DAY),
        "1wk" => (8 * DAY, 21 * DAY),
        "1mo" => (35 * DAY, 95 * DAY),
        _ => (30 * HOUR, 5 * DAY),
    }
}

/// Latest bar time from a series, as epoch ms (time wins over date).
pub(crate) fn last_bar_time_ms(bars: &[Value]) -> Option<i64> {
    for bar in bars.iter().rev() {
        if let Some(t) = bar.get("time").and_then(Value::as_f64) {
            if t.is_finite() {
                return Some(t as i64);
            }
        }
        if let Some(date) = bar.get("date").and_then(Value::as_str) {
            if !date.is_empty() {
                if let Some(ms) = parse_ms(&format!("{date}T00:00:00Z")) {
                    return Some(ms);
                }
            }
        }
    }
    None
}

/// (freshness, ageMs, stale) for one observation time.
pub(crate) fn assess_freshness(
    observation_ms: Option<i64>,
    interval: &str,
    now: i64,
) -> (&'static str, Option<i64>, bool) {
    let Some(obs) = observation_ms else {
        return ("unknown", None, true);
    };
    let age = (now - obs).max(0);
    let (live, delayed) = rule_for_interval(interval);
    if age <= live {
        ("live", Some(age), false)
    } else if age <= delayed {
        ("delayed", Some(age), true)
    } else {
        ("stale", Some(age), true)
    }
}

pub(crate) fn observation_meta(bars: &[Value], interval: &str, now: i64) -> Value {
    let time_ms = last_bar_time_ms(bars);
    let (freshness, age_ms, stale) = assess_freshness(time_ms, interval, now);
    json!({
        "observationTime": time_ms.map(iso_from_ms),
        "retrievedAt": iso_from_ms(now),
        "freshness": freshness,
        "stale": stale,
        "ageMs": age_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ttl_freshness_rules_and_last_bar_time() {
        assert_eq!(ttl_for_interval("1s"), 5_000);
        assert_eq!(ttl_for_interval("1m"), 30_000);
        assert_eq!(ttl_for_interval("5m"), 60_000);
        assert_eq!(ttl_for_interval("15m"), 120_000);
        assert_eq!(ttl_for_interval("30m"), 120_000);
        assert_eq!(ttl_for_interval("60m"), 300_000);
        assert_eq!(ttl_for_interval("1d"), 600_000);
        assert_eq!(ttl_for_interval("unknown"), 600_000);

        let now = parse_ms("2026-12-21T12:00:00Z").unwrap();
        let bars = vec![
            json!({"date": "2026-12-19", "time": 1000}),
            json!({"date": "2026-12-21", "time": now - 60_000}),
        ];
        assert_eq!(last_bar_time_ms(&bars), Some(now - 60_000));
        let meta = observation_meta(&bars, "1m", now);
        assert_eq!(meta["freshness"], "live");
        assert_eq!(meta["stale"], false);
        assert_eq!(meta["ageMs"], 60_000);
        assert_eq!(meta["observationTime"], "2026-12-21T11:59:00.000Z");
        assert_eq!(meta["retrievedAt"], "2026-12-21T12:00:00.000Z");

        // Date-only bars use midnight UTC.
        let date_only = vec![json!({"date": "2026-12-21"})];
        let meta = observation_meta(&date_only, "1d", now);
        assert_eq!(meta["observationTime"], "2026-12-21T00:00:00.000Z");
        assert_eq!(meta["freshness"], "live");

        // Very old bar is stale; empty/unknown stays unknown.
        let old = vec![json!({"time": now - 30 * 24 * 3_600_000i64})];
        let meta = observation_meta(&old, "1d", now);
        assert_eq!(meta["freshness"], "stale");
        assert_eq!(meta["stale"], true);
        let meta = observation_meta(&[], "1d", now);
        assert_eq!(meta["freshness"], "unknown");
        assert_eq!(meta["observationTime"], Value::Null);
        assert_eq!(meta["ageMs"], Value::Null);

        // Future timestamps clamp to zero age.
        let future = vec![json!({"time": now + 5_000})];
        let meta = observation_meta(&future, "1m", now);
        assert_eq!(meta["freshness"], "live");
        assert_eq!(meta["ageMs"], 0);
    }
}
