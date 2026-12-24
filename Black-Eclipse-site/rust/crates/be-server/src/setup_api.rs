//! Native setup support routes:
//! - `GET/POST /api/setup/ml-stack` (ML stack status + profile/install job)
//! - `GET/POST/DELETE /api/setup/reset` (onboarding/setup/factory reset)

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use serde_json::{json, Map, Value};

use crate::guard;

const ONBOARDING_CONFIG_KEY: &str = "onboarding_v1";
const SOURCE_PREFS_CONFIG_KEY: &str = "data_source_prefs_v1";
const RISK_ACK_CONFIG_KEY: &str = "risk_ack_v1";
const VALID_PROFILES: [&str; 4] = ["core", "classical", "deeplearning", "both"];
const CLASSICAL_PKGS: [&str; 6] = ["sklearn", "lightgbm", "xgboost", "catboost", "optuna", "shap"];
const DEEP_LEARNING_PKGS: [&str; 2] = ["torch", "safetensors"];

#[derive(Clone)]
struct SetupApiState {
    db: JddsDb,
    vault: SecretVault,
    job: Arc<Mutex<Option<Value>>>,
}

pub fn build_setup_api_router(db: JddsDb, vault: SecretVault) -> Router {
    Router::new()
        .route(
            "/api/setup/ml-stack",
            get(get_ml_stack).post(post_ml_stack),
        )
        .route(
            "/api/setup/reset",
            get(get_reset)
                .post(post_reset)
                .delete(delete_reset),
        )
        .with_state(SetupApiState {
            db,
            vault,
            job: Arc::new(Mutex::new(None)),
        })
}

fn now_iso() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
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
    let year = y + if m <= 2 { 1 } else { 0 };
    format!(
        "{year:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn error_json(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": message}))).into_response()
}

/* ------------------------------------------------------------- ml stack */

fn app_root() -> PathBuf {
    if let Ok(root) = std::env::var("BE_APP_ROOT") {
        let trimmed = root.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_absolute() {
                return p;
            }
            return std::env::current_dir().unwrap_or_default().join(p);
        }
    }
    std::env::current_dir().unwrap_or_default()
}

fn vendor_python(root: &Path) -> PathBuf {
    if cfg!(windows) {
        root.join("scripts").join("vendor").join("python").join("python.exe")
    } else {
        root.join("scripts")
            .join("vendor")
            .join("python")
            .join("bin")
            .join("python3")
    }
}

fn site_packages_dir(root: &Path) -> PathBuf {
    if cfg!(windows) {
        return root
            .join("scripts")
            .join("vendor")
            .join("python")
            .join("Lib")
            .join("site-packages");
    }
    let lib_dir = root.join("scripts").join("vendor").join("python").join("lib");
    if let Ok(entries) = std::fs::read_dir(&lib_dir) {
        if let Some(name) = entries
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .find(|n| n.starts_with("python3"))
        {
            return lib_dir.join(name).join("site-packages");
        }
    }
    lib_dir.join("python3").join("site-packages")
}

fn pref_file(root: &Path) -> PathBuf {
    root.join(".black-eclipse").join("ml-stack.json")
}

fn is_valid_profile(value: Option<&str>) -> bool {
    value.map(|v| VALID_PROFILES.contains(&v)).unwrap_or(false)
}

fn read_ml_stack_profile(root: &Path) -> String {
    if let Ok(raw) = std::fs::read_to_string(pref_file(root)) {
        if let Ok(value) = serde_json::from_str::<Value>(&raw) {
            if let Some(profile) = value.get("profile").and_then(Value::as_str) {
                if VALID_PROFILES.contains(&profile) {
                    return profile.to_string();
                }
            }
        }
    }
    "core".into()
}

fn write_ml_stack_profile(profile: &str, root: &Path) -> Result<(), String> {
    let file = pref_file(root);
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let content = serde_json::to_string_pretty(&json!({
        "profile": profile,
        "updatedAt": now_iso(),
    }))
    .map_err(|e| e.to_string())?;
    std::fs::write(file, content).map_err(|e| e.to_string())
}

fn check_package(sp_dir: &Path, pkg: &str) -> bool {
    sp_dir.join(pkg).exists() || sp_dir.join(format!("{pkg}.py")).exists()
}

fn ml_stack_status(state: &SetupApiState) -> Value {
    let root = app_root();
    let py = vendor_python(&root);
    let sp = site_packages_dir(&root);
    let mut classical_pkgs = Map::new();
    for pkg in CLASSICAL_PKGS {
        classical_pkgs.insert(pkg.into(), json!(check_package(&sp, pkg)));
    }
    let mut dl_pkgs = Map::new();
    for pkg in DEEP_LEARNING_PKGS {
        dl_pkgs.insert(pkg.into(), json!(check_package(&sp, pkg)));
    }
    let classical_installed = CLASSICAL_PKGS
        .iter()
        .all(|pkg| classical_pkgs.get(*pkg).and_then(Value::as_bool).unwrap_or(false));
    let dl_installed = DEEP_LEARNING_PKGS
        .iter()
        .all(|pkg| dl_pkgs.get(*pkg).and_then(Value::as_bool).unwrap_or(false));
    let job = state.job.lock().ok().and_then(|g| g.clone()).unwrap_or(Value::Null);
    json!({
        "profile": read_ml_stack_profile(&root),
        "pythonFound": py.exists(),
        "classical": {"installed": classical_installed, "packages": classical_pkgs},
        "deeplearning": {"installed": dl_installed, "packages": dl_pkgs},
        "job": job,
    })
}

fn start_ml_stack_install(state: &SetupApiState, profile: &str) -> Value {
    let root = app_root();
    let _ = write_ml_stack_profile(profile, &root);
    if profile == "core" {
        let job = json!({
            "profile": profile,
            "phase": "done",
            "message": "Core NumPy ML baseline is ready (no extra download needed).",
            "startedAt": now_iso(),
            "finishedAt": now_iso(),
        });
        if let Ok(mut guard) = state.job.lock() {
            *guard = Some(job.clone());
        }
        return job;
    }
    if let Ok(guard) = state.job.lock() {
        if let Some(current) = guard.as_ref() {
            if current.get("phase").and_then(Value::as_str) == Some("installing") {
                return current.clone();
            }
        }
    }
    let py = vendor_python(&root);
    let started_at = now_iso();
    if !py.exists() {
        let job = json!({
            "profile": profile,
            "phase": "error",
            "message": format!("Bundled Python interpreter not found at {}. Run setup-python first.", py.display()),
            "startedAt": started_at,
            "finishedAt": now_iso(),
        });
        if let Ok(mut guard) = state.job.lock() {
            *guard = Some(job.clone());
        }
        return job;
    }
    let mut files = Vec::new();
    if profile == "classical" || profile == "both" {
        files.push("python/requirements-ml.txt");
        files.push("python/requirements-quant-ml.txt");
    }
    if profile == "deeplearning" || profile == "both" {
        files.push("python/requirements-train.txt");
    }
    let req_files: Vec<PathBuf> = files
        .iter()
        .map(|rel| root.join(rel))
        .filter(|p| p.exists())
        .collect();
    if req_files.is_empty() {
        let job = json!({
            "profile": profile,
            "phase": "error",
            "message": "No matching requirements files found for the selected ML stack.",
            "startedAt": started_at,
            "finishedAt": now_iso(),
        });
        if let Ok(mut guard) = state.job.lock() {
            *guard = Some(job.clone());
        }
        return job;
    }
    let job = json!({
        "profile": profile,
        "phase": "installing",
        "message": format!("Installing {profile} packages in the background…"),
        "startedAt": started_at,
    });
    if let Ok(mut guard) = state.job.lock() {
        *guard = Some(job.clone());
    }
    let mut cmd = Command::new(&py);
    cmd.arg("-m")
        .arg("pip")
        .arg("install")
        .arg("--no-warn-script-location");
    for file in &req_files {
        cmd.arg("-r").arg(file);
    }
    cmd.current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.spawn() {
        Ok(child) => {
            let state_clone = state.clone();
            let job_for_thread = job.clone();
            let profile_owned = profile.to_string();
            std::thread::spawn(move || {
                let output = child.wait_with_output();
                let final_job = match output {
                    Ok(out) if out.status.success() => {
                        let mut j = job_for_thread.clone();
                        j["phase"] = json!("done");
                        j["message"] = json!(format!(
                            "Installed {profile_owned} stack successfully. Restart the Python runtime to load new wheels."
                        ));
                        j["finishedAt"] = json!(now_iso());
                        j
                    }
                    Ok(out) => {
                        let combined = format!(
                            "{}{}",
                            String::from_utf8_lossy(&out.stdout),
                            String::from_utf8_lossy(&out.stderr)
                        );
                        let chars: Vec<char> = combined.chars().collect();
                        let tail: String = chars
                            .iter()
                            .skip(chars.len().saturating_sub(600))
                            .collect();
                        let tail = tail.trim();
                        let mut j = job_for_thread.clone();
                        j["phase"] = json!("error");
                        j["message"] = json!(format!(
                            "pip exited with code {}: {}",
                            out.status.code().unwrap_or(-1),
                            if tail.is_empty() { "see logs for details" } else { tail }
                        ));
                        j["finishedAt"] = json!(now_iso());
                        j
                    }
                    Err(err) => {
                        let mut j = job_for_thread.clone();
                        j["phase"] = json!("error");
                        j["message"] = json!(format!("Install failed to start: {err}"));
                        j["finishedAt"] = json!(now_iso());
                        j
                    }
                };
                if let Ok(mut guard) = state_clone.job.lock() {
                    *guard = Some(final_job);
                }
            });
        }
        Err(err) => {
            let mut j = job.clone();
            j["phase"] = json!("error");
            j["message"] = json!(format!("Install failed to start: {err}"));
            j["finishedAt"] = json!(now_iso());
            if let Ok(mut guard) = state.job.lock() {
                *guard = Some(j.clone());
            }
            return j;
        }
    }
    job
}

async fn get_ml_stack(State(state): State<SetupApiState>) -> Response {
    Json(ml_stack_status(&state)).into_response()
}

async fn post_ml_stack(
    State(state): State<SetupApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let profile = body.get("profile").and_then(Value::as_str);
    if !is_valid_profile(profile) {
        return error_json(
            StatusCode::BAD_REQUEST,
            "Expected profile: \"core\" | \"classical\" | \"deeplearning\" | \"both\"",
        );
    }
    let profile = profile.unwrap_or("core");
    let install = body.get("install").and_then(Value::as_bool).unwrap_or(false);
    if install {
        let _job = start_ml_stack_install(&state, profile);
    } else if let Err(err) = write_ml_stack_profile(profile, &app_root()) {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err);
    }
    let mut out = ml_stack_status(&state);
    if let Some(map) = out.as_object_mut() {
        map.insert("ok".into(), json!(true));
    }
    Json(out).into_response()
}

/* --------------------------------------------------------------- reset */

fn data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("BE_DATA_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_absolute() {
                return p;
            }
            return std::env::current_dir().unwrap_or_default().join(p);
        }
    }
    std::env::current_dir().unwrap_or_default()
}

fn marker_path() -> PathBuf {
    data_dir().join(".black-eclipse").join("reset-request.json")
}

fn read_marker() -> Option<Value> {
    let raw = std::fs::read_to_string(marker_path()).ok()?;
    serde_json::from_str::<Value>(&raw).ok().filter(|v| v.is_object())
}

async fn get_reset(State(_state): State<SetupApiState>) -> Response {
    let marker = read_marker();
    Json(json!({"scheduled": marker.is_some(), "marker": marker})).into_response()
}

async fn delete_reset(
    State(_state): State<SetupApiState>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    match std::fs::remove_file(marker_path()) {
        Ok(_) => Json(json!({"ok": true, "scheduled": false})).into_response(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            Json(json!({"ok": true, "scheduled": false})).into_response()
        }
        Err(_) => error_json(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to cancel the scheduled reset",
        ),
    }
}

async fn reset_onboarding(state: &SetupApiState) -> Result<(), String> {
    let onboarding = json!({"completed": false, "mode": "personal", "version": 1});
    state
        .db
        .set_config(ONBOARDING_CONFIG_KEY, &onboarding.to_string())
        .await
        .map_err(|e| e.to_string())
}

async fn delete_config(state: &SetupApiState, key: &str) {
    let _ = sqlx::query("DELETE FROM SystemConfig WHERE key = ?1")
        .bind(key)
        .execute(state.db.pool())
        .await;
}

async fn reset_setup(state: &SetupApiState) -> Result<(), String> {
    reset_onboarding(state).await?;
    delete_config(state, SOURCE_PREFS_CONFIG_KEY).await;
    delete_config(state, "llm_config").await;
    delete_config(state, "setup_check_v1").await;
    delete_config(state, RISK_ACK_CONFIG_KEY).await;
    for def in be_secrets::PROVIDER_KEY_CATALOG {
        let _ = state.vault.delete(def.env_var);
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cfg) = std::env::var("HARNESS_MCP_CONFIG") {
        if !cfg.trim().is_empty() {
            candidates.push(PathBuf::from(cfg.trim()));
        }
    }
    candidates.push(cwd.join("mcp-servers.json"));
    candidates.push(cwd.join("..").join("mcp-servers.json"));
    candidates.push(cwd.join("..").join("..").join("mcp-servers.json"));
    candidates.push(cwd.join("..").join("..").join("..").join("mcp-servers.json"));
    for file in candidates {
        if file.file_name().and_then(|n| n.to_str()) != Some("mcp-servers.json") {
            continue;
        }
        let _ = std::fs::remove_file(&file);
    }
    Ok(())
}

async fn post_reset(
    State(state): State<SetupApiState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }
    let body = parse_body(&body);
    let scope = body.get("scope").and_then(Value::as_str).unwrap_or("");
    if !matches!(scope, "onboarding" | "setup" | "factory") {
        return error_json(StatusCode::BAD_REQUEST, "Unknown reset scope");
    }
    if scope == "onboarding" {
        return match reset_onboarding(&state).await {
            Ok(_) => Json(json!({"ok": true, "reload": "/?setup=1"})).into_response(),
            Err(_) => error_json(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to restart onboarding",
            ),
        };
    }
    if scope == "setup" {
        if body.get("confirm").and_then(Value::as_str) != Some("RESET") {
            return error_json(
                StatusCode::BAD_REQUEST,
                "Type RESET to confirm clearing setup and API keys",
            );
        }
        return match reset_setup(&state).await {
            Ok(_) => Json(json!({"ok": true, "reload": "/?setup=1"})).into_response(),
            Err(_) => error_json(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to reset setup",
            ),
        };
    }
    if body.get("confirm").and_then(Value::as_str) != Some("WIPE") {
        return error_json(
            StatusCode::BAD_REQUEST,
            "Type WIPE to confirm the factory reset",
        );
    }
    let backup = body.get("backup").and_then(Value::as_bool).unwrap_or(true);
    let include_env = body.get("includeEnv").and_then(Value::as_bool).unwrap_or(false);
    let marker = json!({
        "scope": "factory",
        "requestedAt": now_iso(),
        "backup": backup,
        "includeEnv": include_env,
        "requestedBy": "settings",
    });
    let file = marker_path();
    if let Some(parent) = file.parent() {
        if let Err(err) = std::fs::create_dir_all(parent) {
            return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err.to_string());
        }
    }
    if let Err(err) = std::fs::write(
        &file,
        serde_json::to_string_pretty(&marker).unwrap_or_default(),
    ) {
        return error_json(StatusCode::INTERNAL_SERVER_ERROR, &err.to_string());
    }
    Json(json!({
        "ok": true,
        "scheduled": true,
        "backup": backup,
        "includeEnv": include_env,
        "command": "black reset --factory",
        "message": "Reset scheduled. Restart Eclipse to finish (or run `black reset --factory`).",
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::MemorySecretStore;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn ml_stack_and_reset_routes_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "be-setup-api-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("BE_APP_ROOT", &dir);
        std::env::set_var("BE_DATA_DIR", &dir);

        let db_path = dir.join("test.db");
        let db = JddsDb::open(&db_path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        db.set_config(ONBOARDING_CONFIG_KEY, r#"{"completed":true,"mode":"personal"}"#)
            .await
            .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_setup_api_router(db.clone(), vault);
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let status: Value = client
            .get(format!("{base}/api/setup/ml-stack"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(status["profile"], "core");

        let saved: Value = client
            .post(format!("{base}/api/setup/ml-stack"))
            .json(&json!({"profile": "core", "install": true}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["ok"], true);
        assert_eq!(saved["profile"], "core");
        assert_eq!(saved["job"]["phase"], "done");
        assert!(dir.join(".black-eclipse").join("ml-stack.json").exists());

        let bad: Value = client
            .post(format!("{base}/api/setup/ml-stack"))
            .json(&json!({"profile": "nope"}))
            .send().await.unwrap().json().await.unwrap();
        assert!(bad["error"].is_string());

        // Factory reset schedules a marker; GET reads it; DELETE cancels it.
        let scheduled = client
            .post(format!("{base}/api/setup/reset"))
            .json(&json!({"scope": "factory", "confirm": "WIPE"}))
            .send().await.unwrap();
        assert_eq!(scheduled.status(), StatusCode::OK);
        let marker: Value = client
            .get(format!("{base}/api/setup/reset"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(marker["scheduled"], true);
        assert_eq!(marker["marker"]["scope"], "factory");

        let cancelled: Value = client
            .delete(format!("{base}/api/setup/reset"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(cancelled["scheduled"], false);

        // Onboarding reset clears the completion flag in SystemConfig.
        let reset: Value = client
            .post(format!("{base}/api/setup/reset"))
            .json(&json!({"scope": "onboarding"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(reset["ok"], true);
        let raw = db.get_config(ONBOARDING_CONFIG_KEY).await.unwrap().unwrap();
        assert!(raw.contains("\"completed\":false"));

        std::env::remove_var("BE_APP_ROOT");
        std::env::remove_var("BE_DATA_DIR");
        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
