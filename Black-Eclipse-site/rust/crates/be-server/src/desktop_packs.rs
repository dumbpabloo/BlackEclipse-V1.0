//! Native `GET/POST /api/desktop/packs` — optional Python capability packs.
//!
//! Mirrors `src/lib/desktop/packs.ts` + the former Next route. A packaged app
//! ships the core only; packs are downloaded from the signed release manifest,
//! SHA-256 verified, unpacked into a private staging dir, and only the package
//! directories named in the manifest are moved into site-packages.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::StreamExt;
use reqwest::Url;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms};

const USER_AGENT: &str = "BlackEclipse-packs/1";
const RATE_LIMIT: u32 = 8;
const RATE_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone)]
struct PacksState {
    root: PathBuf,
}

pub fn build_desktop_packs_router(root: PathBuf) -> Router {
    Router::new()
        .route("/api/desktop/packs", get(get_packs).post(post_packs))
        .with_state(PacksState { root })
}

fn now_iso() -> String {
    iso_from_ms(now_ms())
}

fn is_valid_pack_name(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

#[derive(Clone, Debug)]
struct PackEntry {
    name: String,
    packages: Vec<String>,
    bytes: Option<i64>,
    zip: Option<String>,
    zip_bytes: Option<i64>,
    sha256: Option<String>,
    #[allow(dead_code)]
    target: Option<String>,
}

#[derive(Clone, Debug)]
struct PackManifest {
    version: String,
    repository: String,
    allowed_hosts: Vec<String>,
    target: Option<String>,
    packs: Vec<PackEntry>,
}

fn json_num_i64(value: &Value) -> Option<i64> {
    value
        .as_f64()
        .filter(|n| n.is_finite())
        .map(|n| n as i64)
}

fn parse_pack_manifest(raw: &Value) -> Option<PackManifest> {
    let obj = raw.as_object()?;
    let packs_raw = obj.get("packs")?.as_array()?;
    let mut packs = Vec::new();
    for item in packs_raw {
        let Some(pack) = item.as_object() else {
            continue;
        };
        let Some(name) = pack.get("name").and_then(Value::as_str) else {
            continue;
        };
        if !is_valid_pack_name(name) {
            continue;
        }
        let packages: Vec<String> = pack
            .get("packages")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|p| is_valid_pack_name(&p.to_lowercase()))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        if packages.is_empty() {
            continue;
        }
        packs.push(PackEntry {
            name: name.to_string(),
            packages,
            bytes: pack.get("bytes").and_then(json_num_i64),
            zip: pack
                .get("zip")
                .and_then(Value::as_str)
                .map(str::to_string),
            zip_bytes: pack.get("zipBytes").and_then(json_num_i64),
            sha256: pack
                .get("sha256")
                .and_then(Value::as_str)
                .map(str::to_lowercase),
            target: pack
                .get("target")
                .and_then(Value::as_str)
                .map(str::to_string),
        });
    }
    let allowed_hosts: Vec<String> = match obj.get("allowedHosts").and_then(Value::as_array) {
        Some(arr) => arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_lowercase)
            .collect(),
        None => vec![
            "github.com".to_string(),
            "objects.githubusercontent.com".to_string(),
        ],
    };
    Some(PackManifest {
        version: obj
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("0.0.0")
            .to_string(),
        repository: obj
            .get("repository")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        allowed_hosts,
        target: obj
            .get("target")
            .and_then(Value::as_str)
            .map(str::to_string),
        packs,
    })
}

fn site_packages_dir(root: &Path) -> PathBuf {
    let py_root = root.join("scripts").join("vendor").join("python");
    let win = py_root.join("Lib").join("site-packages");
    if win.exists() {
        return win;
    }
    let lib_dir = py_root.join("lib");
    if let Ok(entries) = std::fs::read_dir(&lib_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with("python") {
                let candidate = entry.path().join("site-packages");
                if candidate.is_dir() {
                    return candidate;
                }
            }
        }
    }
    if cfg!(windows) {
        win
    } else {
        lib_dir.join("python3.12").join("site-packages")
    }
}

fn manifest_path(root: &Path) -> PathBuf {
    root.join("config").join("packs.json")
}

fn read_pack_manifest(root: &Path) -> Option<PackManifest> {
    let text = std::fs::read_to_string(manifest_path(root)).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    parse_pack_manifest(&value)
}

fn pack_base_override() -> Option<String> {
    std::env::var("BE_PACK_BASE_URL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn pack_archive_url(manifest: &PackManifest, pack: &PackEntry, override_base: Option<&str>) -> Option<String> {
    let zip = pack.zip.as_ref()?;
    let zip = zip.trim_start_matches('/');

    if let Some(base_raw) = override_base {
        let mut base = Url::parse(base_raw).ok()?;
        let host = base.host_str().unwrap_or("").to_lowercase();
        let loopback = matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]");
        if base.scheme() != "https" && !(base.scheme() == "http" && loopback) {
            return None;
        }
        let mut base_string = base.as_str().to_string();
        if !base_string.ends_with('/') {
            base_string.push('/');
        }
        base = Url::parse(&base_string).ok()?;
        return base.join(zip).ok().map(|u| u.to_string());
    }

    if manifest.repository.is_empty() {
        return None;
    }
    let pinned = !manifest.version.is_empty() && manifest.version != "0.0.0";
    let raw = if pinned {
        format!(
            "https://github.com/{}/releases/download/v{}/{}",
            manifest.repository, manifest.version, zip
        )
    } else {
        format!(
            "https://github.com/{}/releases/latest/download/{}",
            manifest.repository, zip
        )
    };
    let url = Url::parse(&raw).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let host = url.host_str().unwrap_or("").to_lowercase();
    if !manifest.allowed_hosts.iter().any(|h| h == &host) {
        return None;
    }
    Some(url.to_string())
}

fn is_pack_installed(root: &Path, pack: &PackEntry) -> bool {
    let dir = site_packages_dir(root);
    pack.packages.iter().all(|pkg| dir.join(pkg).exists())
}

fn pack_info(name: &str) -> (&'static str, &'static str, Vec<&'static str>) {
    match name {
        "browser" => (
            "Browser automation",
            "Lets the agent open pages, fill forms and take screenshots in its own browser.",
            vec!["Web research", "Form filling", "Page screenshots"],
        ),
        "ml" => (
            "Local models",
            "The numeric/ML stack used by local predictions, factors and backtests.",
            vec!["Local predictions", "Factor models", "Quant experiments"],
        ),
        "documents" => (
            "Document reading",
            "Parses PDFs and office files so research uploads and filings become text.",
            vec!["PDF extraction", "Uploads", "Filing search"],
        ),
        "computer" => (
            "Desktop control",
            "UI automation used when a task has to drive the desktop itself.",
            vec!["Desktop actions", "Window control"],
        ),
        "bayesian" => (
            "Bayesian quant",
            "PyMC and ArviZ for Bayesian inference, hierarchical models and posterior plots.",
            vec!["MCMC sampling", "Posterior diagnostics", "Bayesian econometrics"],
        ),
        _ => ("", "Optional capability pack.", Vec::new()),
    }
}

fn pack_statuses(manifest: &PackManifest, root: &Path) -> Vec<Value> {
    let override_base = pack_base_override();
    manifest
        .packs
        .iter()
        .map(|pack| {
            let (info_label, info_summary, info_unlocks) = pack_info(&pack.name);
            let label = if info_label.is_empty() {
                pack.name.clone()
            } else {
                info_label.to_string()
            };
            let url = pack_archive_url(manifest, pack, override_base.as_deref());
            let missing_digest = pack.sha256.is_none();
            let downloadable = url.is_some() && !missing_digest;
            let mut obj = Map::new();
            obj.insert("name".into(), json!(pack.name));
            obj.insert("label".into(), json!(label));
            obj.insert("summary".into(), json!(info_summary));
            obj.insert("unlocks".into(), json!(info_unlocks));
            obj.insert("packages".into(), json!(pack.packages));
            obj.insert("installed".into(), json!(is_pack_installed(root, pack)));
            obj.insert(
                "bytes".into(),
                json!(pack.zip_bytes.or(pack.bytes).unwrap_or(0)),
            );
            obj.insert("downloadable".into(), json!(downloadable));
            if !downloadable {
                obj.insert(
                    "blockedReason".into(),
                    json!("This build did not record a download for that pack — reinstall the app or use the offline edition."),
                );
            }
            Value::Object(obj)
        })
        .collect()
}

/* ------------------------------------------------------------- job state */

#[derive(Clone, Debug)]
struct PackJob {
    pack: String,
    phase: &'static str,
    received: u64,
    total: u64,
    message: Option<String>,
    started_at: String,
    finished_at: Option<String>,
}

impl PackJob {
    fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("pack".into(), json!(self.pack));
        obj.insert("phase".into(), json!(self.phase));
        obj.insert("received".into(), json!(self.received));
        obj.insert("total".into(), json!(self.total));
        if let Some(msg) = &self.message {
            obj.insert("message".into(), json!(msg));
        }
        obj.insert("startedAt".into(), json!(self.started_at));
        if let Some(finished) = &self.finished_at {
            obj.insert("finishedAt".into(), json!(finished));
        }
        Value::Object(obj)
    }
}

#[derive(Default)]
struct JobState {
    active: Option<PackJob>,
    last: Option<PackJob>,
}

fn job_state() -> &'static Mutex<JobState> {
    static STATE: OnceLock<Mutex<JobState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(JobState::default()))
}

fn lock_jobs() -> std::sync::MutexGuard<'static, JobState> {
    job_state().lock().unwrap_or_else(|e| e.into_inner())
}

fn active_job() -> Option<PackJob> {
    lock_jobs().active.clone()
}

fn snapshot(root: &Path) -> Value {
    let jobs = lock_jobs();
    let active = jobs.active.as_ref().map(PackJob::to_json).unwrap_or(Value::Null);
    let last = jobs.last.as_ref().map(PackJob::to_json).unwrap_or(Value::Null);
    drop(jobs);

    let manifest = read_pack_manifest(root);
    let Some(manifest) = manifest else {
        return json!({
            "supported": false,
            "reason": "This build has no feature-pack manifest. Feature packs are downloaded only in the installed desktop app.",
            "packs": [],
            "active": active,
            "last": last,
        });
    };
    if !site_packages_dir(root).exists() {
        return json!({
            "supported": false,
            "reason": "This copy has no bundled Python runtime, so feature packs cannot be installed here. Use the installed desktop app.",
            "packs": [],
            "active": active,
            "last": last,
        });
    }
    let mut obj = Map::new();
    obj.insert("supported".into(), json!(true));
    obj.insert("version".into(), json!(manifest.version));
    if let Some(target) = &manifest.target {
        obj.insert("target".into(), json!(target));
    }
    obj.insert("packs".into(), json!(pack_statuses(&manifest, root)));
    obj.insert("active".into(), active);
    obj.insert("last".into(), last);
    Value::Object(obj)
}

/* ------------------------------------------------------------- rate limit */

struct RateBucket {
    count: u32,
    window_start: Instant,
}

fn rate_state() -> &'static Mutex<Option<RateBucket>> {
    static STATE: OnceLock<Mutex<Option<RateBucket>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

/// Returns `Err(retry_after_sec)` when the global bucket is exhausted.
fn check_rate_limit() -> Result<(), u64> {
    let now = Instant::now();
    let mut guard = rate_state().lock().unwrap_or_else(|e| e.into_inner());
    let bucket = guard.get_or_insert(RateBucket {
        count: 0,
        window_start: now,
    });
    if now.duration_since(bucket.window_start) >= RATE_WINDOW {
        bucket.window_start = now;
        bucket.count = 0;
    }
    bucket.count += 1;
    if bucket.count > RATE_LIMIT {
        let elapsed = now.duration_since(bucket.window_start);
        let remaining_ms = RATE_WINDOW.saturating_sub(elapsed).as_millis() as u64;
        let retry = ((remaining_ms + 999) / 1000).max(1);
        return Err(retry);
    }
    Ok(())
}

/* ------------------------------------------------------------- errors */

#[derive(Debug)]
struct PackError {
    status: u16,
    message: String,
}

impl PackError {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

/* ------------------------------------------------------------- install */

fn start_install(root: &Path, name_value: Option<&Value>) -> Result<PackJob, PackError> {
    let name = match name_value.and_then(Value::as_str) {
        Some(s) if is_valid_pack_name(s) => s.to_string(),
        _ => return Err(PackError::new(400, "Unknown pack")),
    };
    {
        let jobs = lock_jobs();
        if let Some(active) = &jobs.active {
            return Err(PackError::new(
                409,
                format!("Already installing \"{}\".", active.pack),
            ));
        }
    }
    let Some(manifest) = read_pack_manifest(root) else {
        return Err(PackError::new(
            400,
            "This build has no feature-pack manifest, so nothing can be downloaded.",
        ));
    };
    let Some(pack) = manifest.packs.iter().find(|p| p.name == name).cloned() else {
        return Err(PackError::new(404, format!("Unknown pack \"{name}\"")));
    };
    if is_pack_installed(root, &pack) {
        return Err(PackError::new(409, format!("{name} is already installed.")));
    }
    let override_base = pack_base_override();
    let url = pack_archive_url(&manifest, &pack, override_base.as_deref());
    let (Some(url), Some(digest)) = (url, pack.sha256.clone()) else {
        return Err(PackError::new(
            400,
            "This build did not record a download for that pack. Use the offline installer, which includes every pack.",
        ));
    };

    let job = PackJob {
        pack: pack.name.clone(),
        phase: "downloading",
        received: 0,
        total: pack.zip_bytes.or(pack.bytes).unwrap_or(0).max(0) as u64,
        message: None,
        started_at: now_iso(),
        finished_at: None,
    };
    {
        let mut jobs = lock_jobs();
        jobs.active = Some(job.clone());
        jobs.last = None;
    }
    let root = root.to_path_buf();
    let spawned = job.clone();
    tokio::spawn(async move {
        run_install(pack, url, digest, spawned, root).await;
    });
    Ok(job)
}

fn set_active(job: &PackJob) {
    let mut jobs = lock_jobs();
    jobs.active = Some(job.clone());
}

async fn download_to(url: &str, dest: &Path, job: &mut PackJob) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| e.to_string())?;
    let res = client.get(url).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    if !status.is_success() {
        let code = status.as_u16();
        if code == 404 {
            return Err(
                "This release does not publish that pack archive. Use the offline installer (BlackEclipse-Setup-<version>-full.exe), which includes every pack."
                    .into(),
            );
        }
        if code == 403 || code >= 500 {
            return Err(format!(
                "The download host refused the request (HTTP {code}). Try again in a minute."
            ));
        }
        return Err(format!(
            "Download failed (HTTP {code}). Check your connection."
        ));
    }
    let declared = res
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    if declared > 0 {
        job.total = declared;
        set_active(job);
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        job.received += chunk.len() as u64;
        set_active(job);
    }
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

async fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buf).await.map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

fn tar_binary() -> String {
    if !cfg!(windows) {
        return "tar".to_string();
    }
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    let candidate = Path::new(&system_root).join("System32").join("tar.exe");
    if candidate.exists() {
        candidate.to_string_lossy().to_string()
    } else {
        "tar".to_string()
    }
}

fn copy_dir_all(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(from).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if src.is_dir() {
            copy_dir_all(&src, &dst)?;
        } else {
            std::fs::copy(&src, &dst).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

async fn run_install(pack: PackEntry, url: String, digest: String, mut job: PackJob, root: PathBuf) {
    let staging_root = root.join(".black-eclipse").join("pack-staging");
    let zip_path = staging_root.join(format!("{}.zip", pack.name));
    let extract_dir = staging_root.join(format!("{}-extract", pack.name));

    let result: Result<(), String> = async {
        std::fs::create_dir_all(&staging_root).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir_all(&extract_dir);

        download_to(&url, &zip_path, &mut job).await?;

        job.phase = "verifying";
        set_active(&job);
        let actual = sha256_file(&zip_path).await?;
        if actual != digest {
            return Err(
                "The downloaded pack did not match its published checksum, so nothing was installed. Try again."
                    .into(),
            );
        }

        job.phase = "installing";
        set_active(&job);
        std::fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;
        let mut cmd = tokio::process::Command::new(tar_binary());
        cmd.arg("-xf").arg(&zip_path).arg("-C").arg(&extract_dir);
        #[cfg(windows)]
        {
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let output = cmd.output().await.map_err(|e| {
            format!("Could not unpack the pack archive: {e}")
        })?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let detail = stderr.trim();
            let message = if detail.is_empty() {
                output.status.to_string()
            } else {
                detail.to_string()
            };
            return Err(format!("Could not unpack the pack archive: {message}"));
        }

        let extracted_site = extract_dir.join("site-packages");
        let target_site = site_packages_dir(&root);
        for pkg in &pack.packages {
            let from = extracted_site.join(pkg);
            if !from.exists() {
                return Err(format!(
                    "The pack archive did not contain \"{pkg}\". Nothing was installed."
                ));
            }
            let to = target_site.join(pkg);
            let _ = std::fs::remove_dir_all(&to);
            if std::fs::rename(&from, &to).is_err() {
                copy_dir_all(&from, &to)?;
            }
        }

        job.phase = "done";
        job.message = Some(format!("{} installed.", pack.name));
        job.finished_at = Some(now_iso());
        Ok(())
    }
    .await;

    if let Err(err) = result {
        job.phase = "error";
        job.message = Some(err);
        job.finished_at = Some(now_iso());
    }
    let _ = std::fs::remove_file(&zip_path);
    let _ = std::fs::remove_dir_all(&extract_dir);
    let mut jobs = lock_jobs();
    jobs.active = None;
    jobs.last = Some(job);
}

fn remove_pack(root: &Path, name_value: Option<&Value>) -> Result<(), PackError> {
    let name = match name_value.and_then(Value::as_str) {
        Some(s) if is_valid_pack_name(s) => s.to_string(),
        _ => return Err(PackError::new(400, "Unknown pack")),
    };
    let Some(manifest) = read_pack_manifest(root) else {
        return Err(PackError::new(
            400,
            "This build has no feature-pack manifest.",
        ));
    };
    let Some(pack) = manifest.packs.iter().find(|p| p.name == name) else {
        return Err(PackError::new(404, format!("Unknown pack \"{name}\"")));
    };
    if lock_jobs().active.is_some() {
        return Err(PackError::new(
            409,
            "An install is running. Try again when it finishes.",
        ));
    }
    let dir = site_packages_dir(root);
    for pkg in &pack.packages {
        let _ = std::fs::remove_dir_all(dir.join(pkg));
    }
    Ok(())
}

/* ------------------------------------------------------------- routes */

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn get_packs(State(state): State<PacksState>) -> Response {
    let snapshot = snapshot(&state.root);
    let job = active_job()
        .map(|j| j.to_json())
        .unwrap_or(Value::Null);
    let mut obj = match snapshot {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    obj.insert("job".into(), job);
    Json(Value::Object(obj)).into_response()
}

async fn post_packs(
    State(state): State<PacksState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if let Err(retry) = check_rate_limit() {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "error": format!("Too many pack requests — retry in {retry}s"),
            })),
        )
            .into_response();
    }
    let body = parse_body(&bytes);
    let action = body.get("action").and_then(Value::as_str);
    let pack = body.get("pack");
    match action {
        Some("install") => match start_install(&state.root, pack) {
            Ok(job) => {
                let snapshot = snapshot(&state.root);
                let mut obj = Map::new();
                obj.insert("ok".into(), json!(true));
                obj.insert("job".into(), job.to_json());
                if let Value::Object(map) = snapshot {
                    obj.extend(map);
                }
                Json(Value::Object(obj)).into_response()
            }
            Err(err) => error_response(err),
        },
        Some("remove") => match remove_pack(&state.root, pack) {
            Ok(()) => {
                let snapshot = snapshot(&state.root);
                let mut obj = Map::new();
                obj.insert("ok".into(), json!(true));
                if let Value::Object(map) = snapshot {
                    obj.extend(map);
                }
                Json(Value::Object(obj)).into_response()
            }
            Err(err) => error_response(err),
        },
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "Expected { action: \"install\" | \"remove\", pack: string }",
            })),
        )
            .into_response(),
    }
}

fn error_response(err: PackError) -> Response {
    let status = StatusCode::from_u16(err.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    if err.status >= 500 {
        tracing::error!(error = %err.message, "desktop packs error");
    }
    (status, Json(json!({ "error": err.message }))).into_response()
}

/* ------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_manifest() -> PackManifest {
        parse_pack_manifest(&json!({
            "schema": 1,
            "version": "1.4.0",
            "repository": "black-eclipse/releases",
            "allowedHosts": ["github.com", "objects.githubusercontent.com"],
            "packs": [
                {"name": "browser", "packages": ["playwright", "selenium"], "bytes": 100, "zip": "browser.zip", "zipBytes": 90, "sha256": "ABCDEF"},
                {"name": "BAD", "packages": ["x"]},
                {"name": "ml", "packages": []},
                {"name": "charts", "packages": ["matplotlib"], "zip": "/charts.zip"}
            ]
        }))
        .unwrap()
    }

    #[test]
    fn parses_manifest_and_validates_entries() {
        let manifest = fixture_manifest();
        assert_eq!(manifest.packs.len(), 2);
        assert_eq!(manifest.packs[0].name, "browser");
        assert_eq!(manifest.packs[0].packages, vec!["playwright", "selenium"]);
        assert_eq!(manifest.packs[0].sha256.as_deref(), Some("abcdef"));
        assert_eq!(manifest.packs[0].zip_bytes, Some(90));
        assert_eq!(manifest.packs[1].name, "charts");

        assert!(parse_pack_manifest(&json!({"packs": "nope"})).is_none());
        assert!(parse_pack_manifest(&json!({})).is_none());
        assert!(!is_valid_pack_name("Browser"));
        assert!(!is_valid_pack_name("../evil"));
        assert!(is_valid_pack_name("browser-2"));
    }

    #[test]
    fn builds_pinned_and_override_archive_urls() {
        let manifest = fixture_manifest();
        let browser = &manifest.packs[0];
        let url = pack_archive_url(&manifest, browser, None).unwrap();
        assert_eq!(
            url,
            "https://github.com/black-eclipse/releases/releases/download/v1.4.0/browser.zip"
        );
        // Leading slash is trimmed for the override path too.
        let charts = &manifest.packs[1];
        assert_eq!(
            pack_archive_url(&manifest, charts, Some("http://127.0.0.1:8999/mirror")).unwrap(),
            "http://127.0.0.1:8999/mirror/charts.zip"
        );
        // Non-loopback http override is refused.
        assert!(pack_archive_url(&manifest, browser, Some("http://example.com/base")).is_none());
        // Unpinned version uses latest release.
        let mut unpinned = manifest.clone();
        unpinned.version = "0.0.0".into();
        assert!(pack_archive_url(&unpinned, browser, None)
            .unwrap()
            .contains("/releases/latest/download/browser.zip"));
        // Host not allowlisted -> null.
        let mut restricted = manifest.clone();
        restricted.allowed_hosts = vec!["example.com".into()];
        assert!(pack_archive_url(&restricted, browser, None).is_none());
    }

    #[test]
    fn snapshot_reports_installed_status_and_manifest_gaps() {
        let unique = format!(
            "be-packs-test-{}-{}",
            std::process::id(),
            now_ms()
        );
        let root = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&root).unwrap();
        // No manifest -> unsupported.
        let snap = snapshot(&root);
        assert_eq!(snap["supported"], false);
        assert!(snap["packs"].as_array().unwrap().is_empty());

        std::fs::create_dir_all(site_packages_dir(&root)).unwrap();
        std::fs::create_dir_all(root.join("config")).unwrap();
        std::fs::write(
            manifest_path(&root),
            json!({
                "schema": 1,
                "version": "2.0.0",
                "repository": "black-eclipse/releases",
                "packs": [
                    {"name": "browser", "packages": ["playwright"], "zip": "browser.zip", "sha256": "aa", "zipBytes": 12},
                    {"name": "charts", "packages": ["matplotlib"], "zip": "charts.zip"}
                ]
            })
            .to_string(),
        )
        .unwrap();
        let snap = snapshot(&root);
        assert_eq!(snap["supported"], true);
        assert_eq!(snap["version"], "2.0.0");
        let packs = snap["packs"].as_array().unwrap();
        assert_eq!(packs.len(), 2);
        assert_eq!(packs[0]["label"], "Browser automation");
        assert_eq!(packs[0]["installed"], false);
        assert_eq!(packs[0]["downloadable"], true);
        assert_eq!(packs[0]["bytes"], 12);
        assert!(packs[0].get("blockedReason").is_none());
        // charts has no sha256 -> not downloadable with a reason.
        assert_eq!(packs[1]["downloadable"], false);
        assert!(packs[1]["blockedReason"].is_string());

        std::fs::create_dir_all(site_packages_dir(&root).join("playwright")).unwrap();
        let snap = snapshot(&root);
        assert_eq!(snap["packs"][0]["installed"], true);

        // Remove pack with invalid name errors 400; valid removes package dir.
        let bad = remove_pack(&root, Some(&json!("BAD"))).err().unwrap();
        assert_eq!(bad.status, 400);
        remove_pack(&root, Some(&json!("browser"))).unwrap();
        assert!(!site_packages_dir(&root).join("playwright").exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
