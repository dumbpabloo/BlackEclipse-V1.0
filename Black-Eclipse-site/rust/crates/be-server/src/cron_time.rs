//! Timezone-aware 5-field cron support for workflow schedules.
//!
//! Cron syntax validation is pure Rust (mirroring `cron.ts`). Next-run
//! resolution delegates zone/calendar conversion to `scripts/cron_helper.py`
//! (Python stdlib `zoneinfo`, the same runtime already required by the app).

use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;

use crate::journal_trades::now_ms;
use crate::yahoo_bridge::{app_root, python_candidates};

fn parse_cron_field(raw: &str, lo: i64, hi: i64) -> bool {
    let text = raw.trim();
    if text.is_empty() {
        return false;
    }
    let mut count = 0usize;
    for part in text.split(',') {
        let mut pieces = part.split('/');
        let range_part = pieces.next().unwrap_or("");
        let step_part = pieces.next();
        if pieces.next().is_some() {
            return false;
        }
        let step = match step_part {
            None => 1,
            Some(s) => {
                let Ok(n) = s.trim().parse::<f64>() else {
                    return false;
                };
                if !n.is_finite() || n.fract() != 0.0 || n < 1.0 {
                    return false;
                }
                n as i64
            }
        };
        let (start, end) = if range_part == "*" {
            (lo, hi)
        } else {
            let bounds: Vec<&str> = range_part.split('-').collect();
            if bounds.len() > 2 {
                return false;
            }
            let parse_num = |s: &str| -> Option<i64> {
                if s.trim().is_empty() {
                    return None;
                }
                let n = s.trim().parse::<f64>().ok()?;
                if !n.is_finite() || n.fract() != 0.0 {
                    return None;
                }
                Some(n as i64)
            };
            let Some(a) = parse_num(bounds[0]) else {
                return false;
            };
            let b = if bounds.len() > 1 {
                let Some(b) = parse_num(bounds[1]) else {
                    return false;
                };
                b
            } else {
                a
            };
            if a < lo || b > hi || a > b {
                return false;
            }
            (a, b)
        };
        let mut value = start;
        while value <= end {
            count += 1;
            value += step;
        }
    }
    count > 0
}

pub(crate) fn is_valid_cron(expression: &str) -> bool {
    let fields: Vec<&str> = expression.split_whitespace().collect();
    if fields.len() != 5 {
        return false;
    }
    parse_cron_field(fields[0], 0, 59)
        && parse_cron_field(fields[1], 0, 23)
        && parse_cron_field(fields[2], 1, 31)
        && parse_cron_field(fields[3], 1, 12)
        && parse_cron_field(fields[4], 0, 6)
}

async fn run_helper(expression: &str, timezone: &str, from_ms: i64) -> Result<Value, String> {
    let mut root = app_root();
    if !root.join("scripts").join("cron_helper.py").exists() {
        // `BE_APP_ROOT` may be overridden by tests/embedders; fall back to the
        // real checkout that compiled this crate so cron still resolves.
        root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("..");
    }
    let script = root.join("scripts").join("cron_helper.py");
    if !script.exists() {
        return Err("cron helper missing".to_string());
    }
    let mut last_err = "Python not found".to_string();
    for candidate in python_candidates(&root) {
        let mut cmd = tokio::process::Command::new(&candidate);
        cmd.arg(&script)
            .arg(expression)
            .arg(timezone)
            .arg(from_ms.to_string())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let output = match tokio::time::timeout(Duration::from_secs(8), cmd.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => {
                last_err = err.to_string();
                continue;
            }
            Err(_) => {
                last_err = "cron helper timed out".to_string();
                continue;
            }
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            last_err = if stderr.trim().is_empty() {
                "cron helper failed".to_string()
            } else {
                stderr.trim().chars().take(200).collect()
            };
            continue;
        }
        let value: Value = serde_json::from_slice(&output.stdout)
            .map_err(|_| "cron helper returned invalid JSON".to_string())?;
        if let Some(err) = value.get("error").and_then(Value::as_str) {
            return Err(err.to_string());
        }
        return Ok(value);
    }
    Err(last_err)
}

pub(crate) async fn next_run_ms(
    expression: &str,
    timezone: &str,
    from_ms: i64,
) -> Result<Option<i64>, String> {
    let value = run_helper(expression, timezone, from_ms).await?;
    Ok(value.get("next").and_then(Value::as_i64))
}

pub(crate) async fn validate_timezone(timezone: &str) -> bool {
    match next_run_ms("* * * * *", timezone, now_ms()).await {
        Ok(_) => true,
        Err(_) => false,
    }
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_five_field_cron_syntax() {
        assert!(is_valid_cron("* * * * *"));
        assert!(is_valid_cron("*/5 9-17 * * 1-5"));
        assert!(is_valid_cron("0,30 8,12 1-15 */3 0"));
        assert!(!is_valid_cron("* * * *"));
        assert!(!is_valid_cron("60 * * * *"));
        assert!(!is_valid_cron("* 24 * * *"));
        assert!(!is_valid_cron("* * 0 * *"));
        assert!(!is_valid_cron("* * * 13 *"));
        assert!(!is_valid_cron("* * * * 7"));
        assert!(!is_valid_cron("*/0 * * * *"));
        assert!(!is_valid_cron("5-3 * * * *"));
    }

    #[tokio::test]
    async fn computes_next_run_in_timezone_and_rejects_unknown() {
        // 2026-01-01T00:00:00Z, 09:30 America/New_York = 14:30 UTC (EST).
        let from = 1_767_225_600_000i64;
        let next = next_run_ms("30 9 * * *", "America/New_York", from)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(next, from + 14 * 3_600_000 + 30 * 60_000);
        // Every minute in UTC: strictly after `from` -> next minute.
        let next_utc = next_run_ms("* * * * *", "UTC", from).await.unwrap().unwrap();
        assert_eq!(next_utc, from + 60_000);
        // Impossible date (Feb 31) returns null within 40-day search.
        let never = next_run_ms("0 0 31 2 *", "UTC", from).await;
        if let Ok(v) = never {
            assert!(v.is_none());
        }
        assert!(!validate_timezone("Not/AZone").await);
        assert!(validate_timezone("UTC").await);
    }
}
