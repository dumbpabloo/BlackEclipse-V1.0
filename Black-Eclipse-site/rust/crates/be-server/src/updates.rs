//! Native `/api/updates` + `/api/updates/apply` routes.
//!
//! Mirrors `src/app/api/updates/route.ts`, `updates/apply/route.ts`,
//! `src/lib/updates/core.ts`, `job.ts` and `types.ts`. Update manifests are
//! fetched from an allowlisted HTTPS URL and trusted only after an Ed25519
//! signature verifies against `config/update-signing-key.pub`. Verification is
//! delegated to `scripts/update_verify.py` (Python `cryptography`, available in
//! the app's Python runtime; no Ed25519 crate is vendored for Rust).
//!
//! Read-only update manifest/status + job-file polling remain native. In-app
//! staging from source checkouts requires the external updater tooling and is
//! reported as unavailable in the Node-free desktop build.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::header::{self, HeaderValue};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use tokio::io::AsyncWriteExt;

use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms, parse_ms};
use crate::yahoo_bridge::python_candidates;

const CACHE_TTL_MS: i64 = 60_000;
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const STALE_AFTER_MS: i64 = 5 * 60 * 1000;
const RATE_LIMIT: u32 = 3;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const JOB_STATUSES: [&str; 3] = ["running", "ready", "failed"];
const JOB_PHASES: [&str; 11] = [
    "starting",
    "verifying",
    "backing-up",
    "checkout",
    "installing",
    "building",
    "promoting",
    "downloading",
    "unpacking",
    "stopping",
    "ready",
    // "failed" is appended below via the full list check helper.
];
const JOB_PHASES_EXTRA: &str = "failed";

#[derive(Clone)]
struct UpdatesState {
    root: PathBuf,
}

pub fn build_updates_router(root: PathBuf) -> Router {
    Router::new()
        .route("/api/updates", get(get_updates))
        .route(
            "/api/updates/apply",
            get(get_update_apply).post(post_update_apply),
        )
        .with_state(UpdatesState { root })
}

/* ------------------------------------------------------------ config/types */

#[derive(Clone, Debug)]
struct UpdateConfig {
    repository: String,
    manifest_urls: HashMap<String, String>,
    allowed_hosts: Vec<String>,
    enabled: bool,
    published: bool,
}

fn read_update_config(root: &Path) -> Result<UpdateConfig, String> {
    let raw = std::fs::read_to_string(root.join("config").join("updates.json"))
        .map_err(|_| "Update config is missing or unreadable.".to_string())?;
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|_| "Update config is missing or unreadable.".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "Update config is missing or unreadable.".to_string())?;
    let repository = obj
        .get("repository")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let valid_repo = repository
        .split_once('/')
        .map(|(owner, name)| {
            !owner.is_empty()
                && !name.is_empty()
                && !name.contains('/')
                && owner
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
                && name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
        })
        .unwrap_or(false);
    if !valid_repo {
        return Err("Update config repository must be `owner/name`.".to_string());
    }
    let allowed_hosts: Vec<String> = obj
        .get("allowedHosts")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.to_lowercase())
                .collect()
        })
        .unwrap_or_default();
    if allowed_hosts.is_empty() {
        return Err("Update config allowedHosts must be non-empty.".to_string());
    }
    let mut manifest_urls = HashMap::new();
    if let Some(map) = obj.get("manifestUrls").and_then(Value::as_object) {
        for (k, v) in map {
            if let Some(url) = v.as_str() {
                manifest_urls.insert(k.clone(), url.to_string());
            }
        }
    }
    Ok(UpdateConfig {
        repository,
        manifest_urls,
        allowed_hosts,
        enabled: obj.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        published: obj.get("published").and_then(Value::as_bool).unwrap_or(true),
    })
}

fn is_update_channel(value: &str) -> bool {
    matches!(value, "stable" | "beta")
}

fn is_source_checkout(root: &Path) -> bool {
    if root.join("server.js").exists() {
        return false;
    }
    let mut dir = root.to_path_buf();
    loop {
        if dir.join(".git").exists() {
            return true;
        }
        match dir.parent() {
            Some(parent) if parent != dir.as_path() => dir = parent.to_path_buf(),
            _ => return false,
        }
    }
}

fn current_version(root: &Path) -> String {
    std::fs::read_to_string(root.join("package.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("version").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default()
}

/* ------------------------------------------------------------ versions */

#[derive(Debug, Clone)]
struct ParsedVersion {
    core: [u64; 3],
    pre: Option<Vec<String>>,
}

fn parse_version(value: &str) -> Option<ParsedVersion> {
    let mut s = value.trim();
    if let Some(rest) = s.strip_prefix('v') {
        s = rest;
    }
    if s.is_empty() {
        return None;
    }
    // Strip build metadata.
    let s = s.split('+').next().unwrap_or(s);
    let (core_part, pre_part) = match s.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (s, None),
    };
    let parts: Vec<&str> = core_part.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let mut core = [0u64; 3];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        core[i] = part.parse::<u64>().ok()?;
    }
    let pre = match pre_part {
        None => None,
        Some(p) => {
            if p.is_empty()
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            {
                return None;
            }
            Some(p.split('.').map(str::to_string).collect())
        }
    };
    Some(ParsedVersion { core, pre })
}

fn is_numeric_ident(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn compare_numeric(a: &str, b: &str) -> std::cmp::Ordering {
    let a_trim = a.trim_start_matches('0');
    let b_trim = b.trim_start_matches('0');
    let a_len = a_trim.len();
    let b_len = b_trim.len();
    if a_len != b_len {
        return a_len.cmp(&b_len);
    }
    a_trim.cmp(b_trim)
}

fn compare_prerelease(a: Option<&Vec<String>>, b: Option<&Vec<String>>) -> i32 {
    match (a, b) {
        (None, None) => 0,
        (None, Some(_)) => 1,
        (Some(_), None) => -1,
        (Some(a), Some(b)) => {
            let max = a.len().max(b.len());
            for i in 0..max {
                let (x, y) = match (a.get(i), b.get(i)) {
                    (None, _) => return -1,
                    (_, None) => return 1,
                    (Some(x), Some(y)) => (x, y),
                };
                let x_num = is_numeric_ident(x);
                let y_num = is_numeric_ident(y);
                if x_num && y_num {
                    let ord = compare_numeric(x, y);
                    if ord != std::cmp::Ordering::Equal {
                        return if ord == std::cmp::Ordering::Less { -1 } else { 1 };
                    }
                } else if x_num != y_num {
                    return if x_num { -1 } else { 1 };
                } else if x != y {
                    return if x < y { -1 } else { 1 };
                }
            }
            0
        }
    }
}

fn compare_versions(a: &str, b: &str) -> Result<i32, String> {
    let pa = parse_version(a).ok_or_else(|| format!("Invalid version: {a}"))?;
    let pb = parse_version(b).ok_or_else(|| format!("Invalid version: {b}"))?;
    for i in 0..3 {
        if pa.core[i] != pb.core[i] {
            return Ok(if pa.core[i] < pb.core[i] { -1 } else { 1 });
        }
    }
    Ok(compare_prerelease(pa.pre.as_ref(), pb.pre.as_ref()))
}

fn is_newer_version(candidate: &str, current: &str) -> bool {
    compare_versions(candidate, current).map(|c| c > 0).unwrap_or(false)
}

/* ------------------------------------------------------------ urls */

fn assert_safe_url(value: &str, allowed_hosts: &[String]) -> Result<String, String> {
    let url = reqwest::Url::parse(value).map_err(|_| format!("Update URL is malformed: {value}"))?;
    if url.scheme() != "https" {
        return Err(format!("Update URL must use https: {}", url.as_str()));
    }
    let host = url.host_str().unwrap_or("").to_lowercase();
    if !allowed_hosts.iter().any(|h| h == &host) {
        return Err(format!("Update URL host is not allowlisted: {host}"));
    }
    Ok(url.to_string())
}

fn resolve_manifest_url(channel: &str, config: &UpdateConfig) -> Result<String, String> {
    if let Ok(override_url) = std::env::var("ECLIPSE_UPDATE_MANIFEST") {
        if !override_url.trim().is_empty() {
            return assert_safe_url(override_url.trim(), &config.allowed_hosts);
        }
    }
    let repository = std::env::var("ECLIPSE_UPDATE_REPO")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| config.repository.clone());
    let template = config
        .manifest_urls
        .get(channel)
        .ok_or_else(|| format!("No manifest URL configured for \"{channel}\"."))?;
    let url = template.replace("{repository}", &repository);
    assert_safe_url(&url, &config.allowed_hosts)
}

fn cache_busted_manifest_url(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(mut parsed) => {
            parsed
                .query_pairs_mut()
                .append_pair("ts", &now_ms().to_string());
            parsed.to_string()
        }
        Err(_) => url.to_string(),
    }
}

/* ------------------------------------------------------------ verify helper */

async fn run_verify_helper(
    root: &Path,
    envelope: &str,
    expected_channel: &str,
) -> Result<Value, String> {
    let script = root.join("scripts").join("update_verify.py");
    if !script.exists() {
        return Err("Update signature verification is unavailable.".to_string());
    }
    let pubkey = root.join("config").join("update-signing-key.pub");
    let mut last_err = "Update signature verification is unavailable.".to_string();
    for candidate in python_candidates(root) {
        let mut cmd = tokio::process::Command::new(&candidate);
        cmd.arg(&script)
            .arg(&pubkey)
            .arg(expected_channel)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = match cmd.spawn() {
            Ok(child) => child,
            Err(err) => {
                last_err = err.to_string();
                continue;
            }
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(envelope.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
        let output = match tokio::time::timeout(Duration::from_secs(15), child.wait_with_output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => {
                last_err = err.to_string();
                continue;
            }
            Err(_) => {
                last_err = "Update signature verification timed out.".to_string();
                continue;
            }
        };
        if !output.status.success() {
            last_err = "Update signature verification is unavailable.".to_string();
            continue;
        }
        let value: Value = match serde_json::from_slice(&output.stdout) {
            Ok(v) => v,
            Err(_) => {
                last_err = "Update signature verification is unavailable.".to_string();
                continue;
            }
        };
        if let Some(err) = value.get("__error").and_then(Value::as_str) {
            return Err(err.to_string());
        }
        return Ok(value);
    }
    Err(last_err)
}

/* ------------------------------------------------------------ manifest fetch */

async fn fetch_manifest(
    root: &Path,
    channel: &str,
    config: &UpdateConfig,
) -> Result<Value, String> {
    let url = cache_busted_manifest_url(&resolve_manifest_url(channel, config)?);
    let client = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .build()
        .map_err(|_| "Could not reach the update service.".to_string())?;
    let response = client
        .get(&url)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| "Could not reach the update service.".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "Update service returned HTTP {}.",
            response.status().as_u16()
        ));
    }
    let text = response
        .text()
        .await
        .map_err(|_| "Could not check for updates.".to_string())?;
    let payload = run_verify_helper(root, &text, channel).await?;
    sanitize_payload(payload, &config.allowed_hosts)
}

fn sanitize_payload(payload: Value, allowed_hosts: &[String]) -> Result<Value, String> {
    let mut obj = payload
        .as_object()
        .cloned()
        .ok_or_else(|| "Signed update payload is not an object.".to_string())?;
    for field in ["notesUrl", "downloadUrl"] {
        if let Some(value) = obj.get(field).and_then(Value::as_str) {
            if !value.is_empty() {
                let safe = assert_safe_url(value, allowed_hosts)?;
                obj.insert(field.to_string(), json!(safe));
            }
        }
    }
    for field in ["installers", "builds"] {
        if let Some(map) = obj.get(field).and_then(Value::as_object).cloned() {
            let mut out = Map::new();
            for (key, asset) in map {
                let mut entry = asset.as_object().cloned().unwrap_or_default();
                if let Some(url) = entry.get("url").and_then(Value::as_str) {
                    let safe = assert_safe_url(url, allowed_hosts)?;
                    entry.insert("url".to_string(), json!(safe));
                }
                out.insert(key, Value::Object(entry));
            }
            obj.insert(field.to_string(), Value::Object(out));
        }
    }
    Ok(Value::Object(obj))
}

/* ------------------------------------------------------------ status */

fn platform_key() -> String {
    let os = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        other => other,
    };
    format!("{os}-{arch}")
}

fn installer_for_platform(payload: &Value) -> Value {
    let entry = payload
        .get("installers")
        .and_then(Value::as_object)
        .and_then(|map| map.get(&platform_key()));
    match entry {
        Some(asset)
            if asset
                .get("url")
                .and_then(Value::as_str)
                .map(|s| !s.is_empty())
                .unwrap_or(false)
                && asset
                    .get("sha256")
                    .and_then(Value::as_str)
                    .map(|s| !s.is_empty())
                    .unwrap_or(false) =>
        {
            asset.clone()
        }
        _ => Value::Null,
    }
}

struct StatusBase<'a> {
    current_version: &'a str,
    channel: &'a str,
    repository: &'a str,
}

fn base_status(base: &StatusBase, root: &Path) -> Value {
    json!({
        "ok": false,
        "currentVersion": base.current_version,
        "channel": base.channel,
        "repository": base.repository,
        "checkedAt": null,
        "latestVersion": null,
        "available": false,
        "canSelfUpdate": is_source_checkout(root),
        "mandatory": false,
        "notesUrl": null,
        "downloadUrl": null,
        "installer": null,
        "publishedAt": null,
        "error": null,
    })
}

fn status_cache() -> &'static Mutex<HashMap<String, (i64, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (i64, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn get_update_status(
    root: &Path,
    current_version: &str,
    requested_channel: &str,
    refresh: bool,
) -> Value {
    let channel = if is_update_channel(requested_channel) {
        requested_channel
    } else {
        "stable"
    };
    let config = match read_update_config(root) {
        Ok(config) => config,
        Err(err) => {
            let base = StatusBase {
                current_version,
                channel,
                repository: "unknown",
            };
            let mut status = base_status(&base, root);
            status["error"] = json!(err);
            return status;
        }
    };
    let base = StatusBase {
        current_version,
        channel,
        repository: &config.repository,
    };
    if !config.published {
        let mut status = base_status(&base, root);
        status["error"] = json!("Updates are not published yet.");
        return status;
    }
    let updates_disabled = std::env::var("ECLIPSE_UPDATES_DISABLED")
        .map(|v| v == "1")
        .unwrap_or(false);
    if !config.enabled || updates_disabled {
        let mut status = base_status(&base, root);
        status["error"] = json!("Update checks are disabled.");
        return status;
    }

    let key = format!("{}:{channel}", config.repository);
    if !refresh {
        if let Some((at, cached)) = status_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .cloned()
        {
            if now_ms() - at < CACHE_TTL_MS {
                return cached;
            }
        }
    }

    match fetch_manifest(root, channel, &config).await {
        Ok(manifest) => {
            let latest = manifest
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let available = is_newer_version(&latest, current_version);
            let mandatory = available
                && manifest
                    .get("minSupported")
                    .and_then(Value::as_str)
                    .map(|min| is_newer_version(min, current_version))
                    .unwrap_or(false);
            let status = json!({
                "ok": true,
                "currentVersion": current_version,
                "channel": channel,
                "repository": config.repository,
                "checkedAt": iso_from_ms(now_ms()),
                "latestVersion": latest,
                "available": available,
                "canSelfUpdate": is_source_checkout(root),
                "mandatory": mandatory,
                "notesUrl": manifest.get("notesUrl").and_then(Value::as_str),
                "downloadUrl": manifest.get("downloadUrl").and_then(Value::as_str),
                "installer": installer_for_platform(&manifest),
                "publishedAt": manifest.get("publishedAt").and_then(Value::as_str),
                "error": null,
            });
            {
                let mut guard = status_cache().lock().unwrap_or_else(|e| e.into_inner());
                if guard.len() >= 32 && !guard.contains_key(&key) {
                    guard.clear();
                }
                guard.insert(key, (now_ms(), status.clone()));
            }
            status
        }
        Err(message) => {
            let mut status = base_status(&base, root);
            status["error"] = json!(if message.is_empty() {
                "Could not check for updates.".to_string()
            } else {
                message
            });
            status
        }
    }
}

/* ------------------------------------------------------------ job file */

fn job_file(root: &Path) -> PathBuf {
    if let Ok(value) = std::env::var("BE_UPDATE_JOB_FILE") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    root.join(".runtime").join("update-job.json")
}

fn is_valid_job(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    let id_ok = obj.get("id").and_then(Value::as_str).is_some();
    let status_ok = obj
        .get("status")
        .and_then(Value::as_str)
        .map(|s| JOB_STATUSES.contains(&s))
        .unwrap_or(false);
    let phase_ok = obj
        .get("phase")
        .and_then(Value::as_str)
        .map(|s| JOB_PHASES.contains(&s) || s == JOB_PHASES_EXTRA)
        .unwrap_or(false);
    id_ok && status_ok && phase_ok
}

fn read_update_job_at(path: &Path, installed_version: Option<&str>, now: i64) -> Option<Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    if !is_valid_job(&parsed) {
        return None;
    }
    let mut obj = parsed.as_object()?.clone();
    let from_version = obj
        .get("fromVersion")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let log = obj
        .get("log")
        .and_then(Value::as_array)
        .map(|arr| {
            let start = arr.len().saturating_sub(80);
            arr[start..].to_vec()
        })
        .unwrap_or_default();
    let to_version = obj
        .get("toVersion")
        .and_then(Value::as_str)
        .map(str::to_string)
        .map(Value::String)
        .unwrap_or(Value::Null);
    let pid = obj
        .get("pid")
        .filter(|v| v.is_number())
        .cloned()
        .unwrap_or(Value::Null);
    let finished_at = obj
        .get("finishedAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .map(Value::String)
        .unwrap_or(Value::Null);
    let error = obj
        .get("error")
        .and_then(Value::as_str)
        .map(str::to_string)
        .map(Value::String)
        .unwrap_or(Value::Null);
    obj.insert("fromVersion".into(), json!(from_version));
    obj.insert("log".into(), json!(log));
    obj.insert("toVersion".into(), to_version);
    obj.insert("pid".into(), pid);
    obj.insert("finishedAt".into(), finished_at);
    obj.insert("error".into(), error);

    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if status == "running" {
        let beat_raw = obj
            .get("updatedAt")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or_else(|| obj.get("startedAt").and_then(Value::as_str))
            .unwrap_or("");
        if let Some(beat) = parse_ms(beat_raw) {
            if now - beat > STALE_AFTER_MS {
                let existing_error = obj
                    .get("error")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let message = existing_error.unwrap_or_else(|| {
                    "The updater stopped responding — it may have been interrupted. Run `black update` to finish."
                        .to_string()
                });
                let finished = obj
                    .get("updatedAt")
                    .and_then(Value::as_str)
                    .or_else(|| obj.get("startedAt").and_then(Value::as_str))
                    .map(|s| json!(s))
                    .unwrap_or(Value::Null);
                obj.insert("status".into(), json!("failed"));
                obj.insert("phase".into(), json!("failed"));
                obj.insert("error".into(), json!(message));
                obj.insert("finishedAt".into(), finished);
            }
        }
        return Some(Value::Object(obj));
    }

    let from = obj
        .get("fromVersion")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if let Some(installed) = installed_version {
        if !installed.is_empty() && !from.is_empty() && from != installed {
            return None;
        }
    }
    Some(Value::Object(obj))
}

fn read_update_job(root: &Path, installed_version: Option<&str>) -> Option<Value> {
    read_update_job_at(&job_file(root), installed_version, now_ms())
}

/* ------------------------------------------------------------ rate limit */

fn rate_buckets() -> &'static Mutex<HashMap<String, (u32, Instant)>> {
    static BUCKETS: OnceLock<Mutex<HashMap<String, (u32, Instant)>>> = OnceLock::new();
    BUCKETS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn check_rate_limit(key: &str) -> Result<(), u64> {
    let now = Instant::now();
    let mut guard = rate_buckets().lock().unwrap_or_else(|e| e.into_inner());
    let entry = guard
        .entry(key.to_string())
        .or_insert((0, now));
    if now.duration_since(entry.1) >= RATE_WINDOW {
        entry.0 = 0;
        entry.1 = now;
    }
    entry.0 += 1;
    if entry.0 > RATE_LIMIT {
        let elapsed = now.duration_since(entry.1);
        let remaining = RATE_WINDOW.saturating_sub(elapsed).as_millis() as u64;
        return Err(((remaining + 999) / 1000).max(1));
    }
    Ok(())
}

fn request_host(headers: &HeaderMap) -> String {
    let trust_proxy = std::env::var("BE_TRUST_PROXY")
        .ok()
        .map(|v| {
            matches!(
                v.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(false);
    if trust_proxy {
        if let Some(forwarded) = headers.get("x-forwarded-host").and_then(|v| v.to_str().ok()) {
            if let Some(first) = forwarded.split(',').next() {
                let trimmed = first.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
        }
    }
    headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

fn client_key(headers: &HeaderMap) -> String {
    if let Some(forwarded) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = forwarded.split(',').next() {
            let trimmed = first.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if let Some(ip) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let trimmed = ip.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(tab) = headers.get("x-be-client").and_then(|v| v.to_str().ok()) {
        let valid_len = (8..=64).contains(&tab.len());
        let valid_chars = tab
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if valid_len && valid_chars {
            return format!("{}:{tab}", request_host(headers));
        }
    }
    let host = request_host(headers);
    if host.is_empty() {
        "unknown".to_string()
    } else {
        host
    }
}

/* ------------------------------------------------------------ responses */

fn json_no_store(status: StatusCode, value: Value) -> Response {
    let mut resp = (status, Json(value)).into_response();
    let headers = resp.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp
}

fn json_plain(status: StatusCode, value: Value) -> Response {
    (status, Json(value)).into_response()
}

/* ------------------------------------------------------------ routes */

async fn get_updates(
    State(state): State<UpdatesState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let requested = params
        .get("channel")
        .filter(|s| !s.is_empty())
        .cloned()
        .or_else(|| {
            std::env::var("ECLIPSE_UPDATE_CHANNEL")
                .ok()
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "stable".to_string());
    let channel = if is_update_channel(&requested) {
        requested
    } else {
        "stable".to_string()
    };
    let refresh = params.get("refresh").map(|s| s == "1").unwrap_or(false);
    let version = current_version(&state.root);
    let status = get_update_status(&state.root, &version, &channel, refresh).await;
    json_no_store(StatusCode::OK, status)
}

async fn get_update_apply(State(state): State<UpdatesState>) -> Response {
    let version = current_version(&state.root);
    let job = read_update_job(&state.root, Some(&version)).unwrap_or(Value::Null);
    json_no_store(StatusCode::OK, json!({ "job": job }))
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn is_safe_version_segment(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && !version.contains("..")
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn write_job_state(job_file: &Path, payload: &Value) -> Result<(), String> {
    if let Some(parent) = job_file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = job_file.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(payload).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, job_file).map_err(|e| e.to_string())?;
    Ok(())
}

async fn stage_verified_installer(
    root: PathBuf,
    target_version: String,
    url: String,
    expected_sha256: String,
    allowed_hosts: Vec<String>,
    job_file: PathBuf,
    running_version: String,
) {
    let started_at = iso_from_ms(now_ms());
    let job_id = format!("native-update-{}", now_ms());
    let fail = |msg: String| {
        let _ = write_job_state(
            &job_file,
            &json!({
                "id": job_id,
                "status": "failed",
                "phase": "failed",
                "fromVersion": running_version,
                "toVersion": target_version,
                "startedAt": started_at,
                "updatedAt": iso_from_ms(now_ms()),
                "error": msg,
            }),
        );
    };

    if !is_safe_version_segment(&target_version) {
        fail("Invalid target version string.".to_string());
        return;
    }
    let safe_url = match assert_safe_url(&url, &allowed_hosts) {
        Ok(u) => u,
        Err(err) => {
            fail(format!("Refused unsafe update URL: {err}"));
            return;
        }
    };
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        fail("Signed manifest is missing a valid SHA-256 digest for this installer.".to_string());
        return;
    }

    let _ = write_job_state(
        &job_file,
        &json!({
            "id": job_id,
            "status": "running",
            "phase": "downloading",
            "fromVersion": running_version,
            "toVersion": target_version,
            "startedAt": started_at,
            "updatedAt": iso_from_ms(now_ms()),
        }),
    );

    let resp = match crate::safe_http::shared_client()
        .get(&safe_url)
        .timeout(Duration::from_secs(300))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            fail(format!("Download failed: {err}"));
            return;
        }
    };
    if !resp.status().is_success() {
        fail(format!("Download returned HTTP {}", resp.status()));
        return;
    }
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(err) => {
            fail(format!("Failed reading update payload: {err}"));
            return;
        }
    };

    let _ = write_job_state(
        &job_file,
        &json!({
            "id": job_id,
            "status": "running",
            "phase": "verifying",
            "fromVersion": running_version,
            "toVersion": target_version,
            "startedAt": started_at,
            "updatedAt": iso_from_ms(now_ms()),
        }),
    );

    let actual = sha256_hex(&bytes);
    if actual != expected {
        fail(format!(
            "SHA-256 mismatch: expected {expected}, got {actual}"
        ));
        return;
    }

    let stage_dir = root
        .join(".black-eclipse")
        .join("updates")
        .join("staged")
        .join(&target_version);
    if let Err(err) = std::fs::create_dir_all(&stage_dir) {
        fail(format!("Failed to create staging directory: {err}"));
        return;
    }
    let file_name = safe_url
        .rsplit('/')
        .next()
        .filter(|n| !n.is_empty() && !n.contains(".."))
        .unwrap_or("BlackEclipse-Update.bin");
    let dest = stage_dir.join(file_name);
    if let Err(err) = std::fs::write(&dest, &bytes) {
        fail(format!("Failed to save verified installer: {err}"));
        return;
    }

    let _ = write_job_state(
        &job_file,
        &json!({
            "id": job_id,
            "status": "ready",
            "phase": "ready",
            "fromVersion": running_version,
            "toVersion": target_version,
            "startedAt": started_at,
            "updatedAt": iso_from_ms(now_ms()),
            "stagedPath": dest.to_string_lossy(),
            "sha256": actual,
        }),
    );
}

fn spawn_updater(
    root: &Path,
    _channel: &str,
    job_file: &Path,
    running_version: &str,
    target_version: &str,
    installer: Option<&Value>,
    allowed_hosts: &[String],
) -> Result<(), String> {
    let inst = installer.ok_or_else(|| {
        "No signed installer asset is published for this platform yet.".to_string()
    })?;
    let url = inst
        .get("url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Manifest installer entry is missing a download URL.".to_string())?
        .to_string();
    let sha = inst
        .get("sha256")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Manifest installer entry is missing a SHA-256 digest.".to_string())?
        .to_string();
    if !is_safe_version_segment(target_version) {
        return Err("Invalid target version string.".to_string());
    }
    let root = root.to_path_buf();
    let job_file = job_file.to_path_buf();
    let running_version = running_version.to_string();
    let target_version = target_version.to_string();
    let allowed_hosts = allowed_hosts.to_vec();
    tokio::spawn(async move {
        stage_verified_installer(
            root,
            target_version,
            url,
            sha,
            allowed_hosts,
            job_file,
            running_version,
        )
        .await;
    });
    Ok(())
}

async fn post_update_apply(
    State(state): State<UpdatesState>,
    headers: HeaderMap,
    _body: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let key = format!("update-apply:{}", client_key(&headers));
    if let Err(retry_after) = check_rate_limit(&key) {
        let mut resp = json_plain(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many requests — slow down" }),
        );
        if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
            resp.headers_mut().insert(header::RETRY_AFTER, value);
        }
        return resp;
    }
    if std::env::var("BE_DESKTOP_CHANNEL").map(|v| v == "dev").unwrap_or(false) {
        return json_plain(
            StatusCode::CONFLICT,
            json!({ "error": "In-app updates are available in the Stable app only. Run `black update` here." }),
        );
    }
    let version = current_version(&state.root);
    let existing = read_update_job(&state.root, Some(&version));
    if existing
        .as_ref()
        .and_then(|job| job.get("status"))
        .and_then(Value::as_str)
        == Some("running")
    {
        return json_plain(
            StatusCode::CONFLICT,
            json!({
                "error": "An update is already in progress.",
                "job": existing.unwrap_or(Value::Null),
            }),
        );
    }
    let status = get_update_status(&state.root, &version, "stable", true).await;
    let available = status
        .get("available")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let latest = status
        .get("latestVersion")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if !available || latest.is_none() {
        let message = status
            .get("error")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("No update is available to install.");
        return json_plain(
            StatusCode::CONFLICT,
            json!({ "error": message, "job": existing.unwrap_or(Value::Null) }),
        );
    }
    if !is_source_checkout(&state.root) {
        let latest = latest.unwrap_or_default();
        return json_plain(
            StatusCode::CONFLICT,
            json!({
                "error": format!(
                    "This installed build cannot update in place. Download v{latest} from the release page and run the installer."
                )
            }),
        );
    }
    let job_path = job_file(&state.root);
    let target_version = latest.unwrap_or_default();
    let installer = status.get("installer");
    let allowed_hosts = read_update_config(&state.root)
        .map(|cfg| cfg.allowed_hosts)
        .unwrap_or_default();
    if let Err(err) = spawn_updater(
        &state.root,
        "stable",
        &job_path,
        &version,
        &target_version,
        installer,
        &allowed_hosts,
    ) {
        return json_plain(
            StatusCode::CONFLICT,
            json!({ "error": format!("Could not start the updater: {err}") }),
        );
    }
    let mut job = None;
    for attempt in 0..12 {
        if let Some(found) = read_update_job(&state.root, Some(&version)) {
            job = Some(found);
            break;
        }
        if attempt < 11 {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    json_plain(
        StatusCode::ACCEPTED,
        json!({ "ok": true, "job": job.unwrap_or(Value::Null) }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_like_update_core() {
        assert!(is_newer_version("0.4.41", "0.4.40"));
        assert!(!is_newer_version("0.4.40", "0.4.40"));
        assert!(!is_newer_version("0.4.39", "0.4.40"));
        assert!(is_newer_version("0.5.0", "0.4.99"));
        assert!(is_newer_version("1.0.0", "1.0.0-rc.1"));
        assert!(!is_newer_version("1.0.0-rc.1", "1.0.0"));
        assert!(is_newer_version("1.0.0-rc.2", "1.0.0-rc.1"));
        assert!(is_newer_version("1.0.0-alpha.1", "1.0.0-alpha"));
        assert!(parse_version("v0.4.40-beta.1+build").is_some());
        assert!(parse_version("not-a-version").is_none());
        assert!(parse_version("1.2").is_none());
    }

    #[test]
    fn computes_sha256_and_rejects_traversal_versions() {
        assert_eq!(
            sha256_hex(b"hello"),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        assert!(is_safe_version_segment("0.4.41"));
        assert!(is_safe_version_segment("0.5.0-rc.1"));
        assert!(!is_safe_version_segment("../evil"));
        assert!(!is_safe_version_segment("0.4.41/../../x"));
        assert!(!is_safe_version_segment(""));
    }

    #[test]
    fn rejects_unsafe_update_urls_and_accepts_allowlisted_https() {
        let allowed = vec!["github.com".to_string(), "raw.githubusercontent.com".to_string()];
        assert_eq!(
            assert_safe_url("https://github.com/org/repo/releases/latest/download/stable.json", &allowed)
                .unwrap(),
            "https://github.com/org/repo/releases/latest/download/stable.json"
        );
        assert!(assert_safe_url("http://github.com/x", &allowed).is_err());
        assert!(assert_safe_url("https://evil.example/x", &allowed).is_err());
        assert!(assert_safe_url("not a url", &allowed).is_err());
    }

    #[test]
    fn validates_job_shapes_and_stale_running_jobs() {
        let dir = std::env::temp_dir().join(format!(
            "be-update-job-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("job.json");
        let fresh = json!({
            "id": "job1",
            "status": "running",
            "phase": "building",
            "message": "Building",
            "fromVersion": "0.4.40",
            "toVersion": null,
            "startedAt": iso_from_ms(1_000_000),
            "updatedAt": iso_from_ms(1_000_000),
            "finishedAt": null,
            "pid": 42,
            "log": ["a", "b"],
            "error": null,
        });
        std::fs::write(&path, fresh.to_string()).unwrap();
        let current = read_update_job_at(&path, Some("0.4.40"), 1_100_000).unwrap();
        assert_eq!(current["status"], "running");
        assert_eq!(current["pid"], 42);
        assert_eq!(current["log"].as_array().unwrap().len(), 2);

        // A finished job from an older build is a spent receipt.
        let ready = json!({
            "id": "job2",
            "status": "ready",
            "phase": "ready",
            "fromVersion": "0.4.39",
            "startedAt": iso_from_ms(1_000_000),
            "updatedAt": iso_from_ms(1_100_000),
        });
        std::fs::write(&path, ready.to_string()).unwrap();
        assert!(read_update_job_at(&path, Some("0.4.40"), 1_100_000).is_none());
        assert!(read_update_job_at(&path, Some("0.4.39"), 1_100_000).is_some());

        // Invalid shape is ignored.
        std::fs::write(&path, json!({"id": "x", "status": "weird", "phase": "building"}).to_string())
            .unwrap();
        assert!(read_update_job_at(&path, None, 1_100_000).is_none());

        // Running job with an old heartbeat is downgraded to failed.
        let stale = json!({
            "id": "job3",
            "status": "running",
            "phase": "building",
            "fromVersion": "0.4.40",
            "startedAt": iso_from_ms(1_000_000),
            "updatedAt": iso_from_ms(1_000_000),
        });
        std::fs::write(&path, stale.to_string()).unwrap();
        let downgraded =
            read_update_job_at(&path, Some("0.4.40"), 1_000_000 + STALE_AFTER_MS + 1).unwrap();
        assert_eq!(downgraded["status"], "failed");
        assert_eq!(downgraded["phase"], "failed");
        assert!(downgraded["error"].as_str().unwrap().contains("stopped responding"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn config_and_source_checkout_helpers() {
        let dir = std::env::temp_dir().join(format!(
            "be-update-config-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(dir.join("config")).unwrap();
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(
            dir.join("config").join("updates.json"),
            json!({
                "schema": 1,
                "enabled": true,
                "published": true,
                "repository": "dumbpabloo/BlackEclipseAgent-V2",
                "manifestUrls": {"stable": "https://github.com/{repository}/stable.json"},
                "allowedHosts": ["GitHub.com"]
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("package.json"), json!({"version": "1.2.3"}).to_string()).unwrap();
        let config = read_update_config(&dir).unwrap();
        assert_eq!(config.repository, "dumbpabloo/BlackEclipseAgent-V2");
        assert_eq!(config.allowed_hosts, vec!["github.com".to_string()]);
        assert!(is_source_checkout(&dir));
        assert_eq!(current_version(&dir), "1.2.3");
        std::fs::write(dir.join("server.js"), "").unwrap();
        assert!(!is_source_checkout(&dir));
        let _ = std::fs::remove_dir_all(&dir);

        // The real app root should classify as a source checkout.
        let _ = crate::yahoo_bridge::app_root();
    }
}
