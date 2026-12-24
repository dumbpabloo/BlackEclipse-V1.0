//! Native voice transcription configuration routes (`/api/voice/config`).
//!
//! Mirrors `src/lib/voice/config-server.ts`: provider/model choice lives in
//! SystemConfig `voice_input_config`; keys are resolved from env or the vault
//! and never returned.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use be_db::JddsDb;
use be_secrets::SecretVault;
use serde_json::{json, Map, Value};

use crate::guard;

const VOICE_CONFIG_KEY: &str = "voice_input_config";

#[derive(Clone)]
struct VoiceState {
    db: JddsDb,
    vault: SecretVault,
    python_base: String,
}

pub fn build_voice_router(db: JddsDb, vault: SecretVault, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/voice/config", get(get_voice_config).put(put_voice_config))
        .route("/api/voice/transcribe", post(transcribe_voice))
        .with_state(VoiceState {
            db,
            vault,
            python_base: python_base.into(),
        })
}

#[derive(Clone)]
struct StoredVoiceConfig {
    provider: String,
    base_url: Option<String>,
    model: Option<String>,
}

fn is_transcribe_provider(value: &str) -> bool {
    matches!(value, "auto" | "openai" | "groq" | "custom" | "local")
}

fn normalize_stored(value: Option<&Value>) -> StoredVoiceConfig {
    let record = value.and_then(Value::as_object);
    let provider = record
        .and_then(|r| r.get("provider"))
        .and_then(Value::as_str)
        .filter(|p| is_transcribe_provider(p))
        .unwrap_or("auto")
        .to_string();
    let base_url = record
        .and_then(|r| r.get("baseUrl"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string());
    let model = record
        .and_then(|r| r.get("model"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string());
    StoredVoiceConfig {
        provider,
        base_url,
        model,
    }
}

fn stored_json(stored: &StoredVoiceConfig) -> Value {
    let mut map = Map::new();
    map.insert("provider".into(), json!(stored.provider));
    if let Some(base_url) = &stored.base_url {
        map.insert("baseUrl".into(), json!(base_url));
    }
    if let Some(model) = &stored.model {
        map.insert("model".into(), json!(model));
    }
    Value::Object(map)
}

async fn read_stored_voice_config(db: &JddsDb) -> StoredVoiceConfig {
    let raw = db.get_config(VOICE_CONFIG_KEY).await.ok().flatten();
    let merged = raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    normalize_stored(merged.as_ref())
}

struct Preset {
    base_url: &'static str,
    model: &'static str,
    key_env: &'static str,
    key_optional: bool,
}

fn preset_for(provider: &str) -> Option<Preset> {
    match provider {
        "local" => Some(Preset {
            base_url: "",
            model: "base.en",
            key_env: "",
            key_optional: true,
        }),
        "openai" => Some(Preset {
            base_url: "https://api.openai.com/v1",
            model: "gpt-4o-mini-transcribe",
            key_env: "OPENAI_API_KEY",
            key_optional: false,
        }),
        "groq" => Some(Preset {
            base_url: "https://api.groq.com/openai/v1",
            model: "whisper-large-v3",
            key_env: "GROQ_API_KEY",
            key_optional: false,
        }),
        "custom" => Some(Preset {
            base_url: "",
            model: "whisper-1",
            key_env: "TRANSCRIBE_API_KEY",
            key_optional: true,
        }),
        _ => None,
    }
}

fn resolve_key(vault: &SecretVault, env_var: &str) -> Option<String> {
    if env_var.is_empty() {
        return None;
    }
    match vault.resolve(env_var) {
        Ok((Some(value), _)) if !value.trim().is_empty() => Some(value),
        _ => None,
    }
}

struct ResolvedVoice {
    provider: String,
    base_url: String,
    model: String,
    api_key: Option<String>,
    ready: bool,
    key_configured: bool,
}

fn resolve_voice_details(stored: &StoredVoiceConfig, vault: &SecretVault) -> ResolvedVoice {
    let mut provider = stored.provider.clone();
    if provider == "auto" {
        let has_key = |env_var: &str| resolve_key(vault, env_var).is_some();
        if has_key("OPENAI_API_KEY") {
            provider = "openai".into();
        } else if has_key("GROQ_API_KEY") {
            provider = "groq".into();
        } else {
            provider = "local".into();
        }
    }
    if provider == "local" {
        let preset = preset_for("local").expect("local preset");
        let same_provider = stored.provider == "local";
        let model = stored
            .model
            .as_deref()
            .filter(|m| same_provider && !m.is_empty())
            .unwrap_or(preset.model);
        return ResolvedVoice {
            provider: "local".into(),
            base_url: String::new(),
            model: model.to_string(),
            api_key: None,
            ready: true,
            key_configured: false,
        };
    }
    let Some(preset) = preset_for(&provider) else {
        return ResolvedVoice {
            provider: "none".into(),
            base_url: String::new(),
            model: String::new(),
            api_key: None,
            ready: false,
            key_configured: false,
        };
    };
    let same_provider = stored.provider == provider;
    let base_url = stored
        .base_url
        .as_deref()
        .filter(|s| same_provider && !s.is_empty())
        .unwrap_or(preset.base_url)
        .to_string();
    let model = stored
        .model
        .as_deref()
        .filter(|s| same_provider && !s.is_empty())
        .unwrap_or(preset.model)
        .to_string();
    let api_key = resolve_key(vault, preset.key_env);
    let key_configured = api_key.is_some();
    let ready = key_configured || (preset.key_optional && !base_url.is_empty());
    ResolvedVoice {
        provider,
        base_url,
        model,
        api_key,
        ready,
        key_configured,
    }
}

fn resolve_voice_provider(stored: &StoredVoiceConfig, vault: &SecretVault) -> Value {
    let details = resolve_voice_details(stored, vault);
    json!({
        "provider": details.provider,
        "baseUrl": details.base_url,
        "model": details.model,
        "ready": details.ready,
        "keyConfigured": details.key_configured,
    })
}

fn validate_base_url(raw: &str) -> Result<String, String> {
    let value = raw.trim().trim_end_matches('/').to_string();
    if value.is_empty() {
        return Ok(String::new());
    }
    let lower = value.to_lowercase();
    let rest = if lower.starts_with("http://") {
        &value[7..]
    } else if lower.starts_with("https://") {
        &value[8..]
    } else {
        return Err("Base URL must be a full http(s) URL".into());
    };
    if rest.is_empty() || rest.starts_with('/') || !rest.contains('.') && !rest.starts_with("localhost") && !rest.starts_with("127.0.0.1") {
        return Err("Base URL must be a full http(s) URL".into());
    }
    if lower.starts_with("http://") {
        // validation above; protocol is http
    }
    Ok(value)
}

fn parse_body(bytes: &Bytes) -> Result<Map<String, Value>, String> {
    serde_json::from_slice::<Value>(bytes)
        .map_err(|_| "Invalid JSON body".to_string())
        .and_then(|v| match v {
            Value::Object(map) => Ok(map),
            _ => Err("Invalid JSON body".to_string()),
        })
}

async fn get_voice_config(State(state): State<VoiceState>) -> Response {
    let stored = read_stored_voice_config(&state.db).await;
    let config = resolve_voice_provider(&stored, &state.vault);
    Json(json!({
        "config": config,
        "stored": stored_json(&stored),
    }))
    .into_response()
}

async fn put_voice_config(State(state): State<VoiceState>, body: Bytes) -> Response {
    let body = match parse_body(&body) {
        Ok(body) => body,
        Err(message) => return (StatusCode::BAD_REQUEST, Json(json!({"error": message}))).into_response(),
    };
    let provider = match body.get("provider").and_then(Value::as_str) {
        Some(p) if is_transcribe_provider(p) => p.to_string(),
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "Unknown transcription provider"})),
            )
                .into_response()
        }
    };
    let base_url_raw = body.get("baseUrl").and_then(Value::as_str).unwrap_or("");
    if provider == "custom" {
        let base_url = match validate_base_url(base_url_raw) {
            Ok(url) => url,
            Err(message) => return (StatusCode::BAD_REQUEST, Json(json!({"error": message}))).into_response(),
        };
        if base_url.is_empty() {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "A custom provider needs a base URL"})),
            )
                .into_response();
        }
    }
    let base_url = if provider == "custom" && !base_url_raw.trim().is_empty() {
        match validate_base_url(base_url_raw) {
            Ok(url) if !url.is_empty() => Some(url),
            Ok(_) => None,
            Err(message) => return (StatusCode::BAD_REQUEST, Json(json!({"error": message}))).into_response(),
        }
    } else {
        None
    };
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(80).collect::<String>());
    let next = StoredVoiceConfig {
        provider,
        base_url,
        model,
    };
    if state
        .db
        .set_config(VOICE_CONFIG_KEY, &stored_json(&next).to_string())
        .await
        .is_err()
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "failed to save voice config"})),
        )
            .into_response();
    }
    let config = resolve_voice_provider(&next, &state.vault);
    Json(json!({ "config": config })).into_response()
}

const MAX_AUDIO_BYTES: usize = 15 * 1024 * 1024;
const MAX_DURATION_MS: f64 = 120_000.0;
const ALLOWED_MIME: [&str; 6] = [
    "audio/webm",
    "audio/ogg",
    "audio/mp4",
    "audio/mpeg",
    "audio/wav",
    "audio/x-wav",
];

fn transcribe_fail(status: StatusCode, code: &str, error: &str) -> Response {
    (status, Json(json!({"code": code, "error": error}))).into_response()
}

fn truncate_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

async fn transcribe_voice(
    State(state): State<VoiceState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = guard::mutation_allowed(&headers) {
        return resp.into_response();
    }

    let body: Map<String, Value> = match serde_json::from_slice::<Value>(&body) {
        Ok(Value::Object(map)) => map,
        _ => return transcribe_fail(StatusCode::BAD_REQUEST, "INVALID_BODY", "Invalid JSON body"),
    };

    let audio_base64 = body
        .get("audioBase64")
        .and_then(Value::as_str)
        .unwrap_or("");
    if audio_base64.is_empty() {
        return transcribe_fail(
            StatusCode::BAD_REQUEST,
            "INVALID_AUDIO",
            "No audio was provided",
        );
    }
    let estimated_bytes = (audio_base64.len() as u64 * 3) / 4;
    if estimated_bytes > MAX_AUDIO_BYTES as u64 {
        return transcribe_fail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "TOO_LARGE",
            "That recording is too long. Keep dictation under two minutes.",
        );
    }

    let raw_mime = body.get("mimeType").and_then(Value::as_str).unwrap_or("");
    let mime_type = raw_mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if !ALLOWED_MIME.contains(&mime_type.as_str()) {
        return transcribe_fail(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "UNSUPPORTED_MEDIA",
            &format!(
                "Unsupported audio type: {}",
                if mime_type.is_empty() {
                    "unknown"
                } else {
                    &mime_type
                }
            ),
        );
    }

    let duration_ms: Option<i64> = body
        .get("durationMs")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| n.round() as i64);
    if let Some(duration) = duration_ms {
        if duration as f64 > MAX_DURATION_MS {
            return transcribe_fail(
                StatusCode::PAYLOAD_TOO_LARGE,
                "TOO_LARGE",
                "That recording is too long. Keep dictation under two minutes.",
            );
        }
    }
    let language = body
        .get("language")
        .and_then(Value::as_str)
        .map(|s| truncate_chars(s, 16));
    let prompt = body
        .get("prompt")
        .and_then(Value::as_str)
        .map(|s| truncate_chars(s, 900));

    let stored = read_stored_voice_config(&state.db).await;
    let details = resolve_voice_details(&stored, &state.vault);
    if !details.ready {
        return transcribe_fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "NOT_CONFIGURED",
            "Voice transcription is not configured. Add an OpenAI or Groq key in Settings → AI, or use a custom OpenAI-compatible endpoint.",
        );
    }

    let mut payload = Map::new();
    payload.insert("audioBase64".into(), json!(audio_base64));
    payload.insert("mimeType".into(), json!(mime_type));
    if let Some(duration) = duration_ms {
        payload.insert("durationMs".into(), json!(duration));
    }
    if let Some(language) = language.as_deref().filter(|s| !s.is_empty()) {
        payload.insert("language".into(), json!(language));
    }
    if let Some(prompt) = prompt.as_deref().filter(|s| !s.is_empty()) {
        payload.insert("prompt".into(), json!(prompt));
    }
    payload.insert("provider".into(), json!(details.provider));
    payload.insert("baseUrl".into(), json!(details.base_url));
    payload.insert("apiKey".into(), json!(details.api_key));
    payload.insert("model".into(), json!(details.model));

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
    {
        Ok(client) => client,
        Err(_) => {
            return transcribe_fail(
                StatusCode::BAD_GATEWAY,
                "TRANSCRIBE_FAILED",
                "Transcription failed. Your audio was discarded.",
            )
        }
    };
    let mut req = client
        .post(format!(
            "{}/voice/transcribe",
            state.python_base.trim_end_matches('/')
        ))
        .json(&Value::Object(payload));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = match req.send().await {
        Ok(resp) => resp,
        Err(_) => {
            return transcribe_fail(
                StatusCode::SERVICE_UNAVAILABLE,
                "RUNTIME_UNAVAILABLE",
                "The Python agent runtime is not available.",
            )
        }
    };
    let status = resp.status();
    let result: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let detail = result.get("detail").cloned().unwrap_or(Value::Null);
        let code = detail
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("TRANSCRIBE_FAILED")
            .to_string();
        let message = detail
            .as_str()
            .map(str::to_string)
            .or_else(|| {
                detail
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_else(|| format!("Transcription failed (runtime HTTP {})", status.as_u16()));
        let mapped = match status.as_u16() {
            413 | 415 | 422 | 429 => status,
            _ => reqwest::StatusCode::BAD_GATEWAY,
        };
        let mapped = StatusCode::from_u16(mapped.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        return transcribe_fail(mapped, &code, &message);
    }
    let Some(text) = result.get("text").and_then(Value::as_str) else {
        return transcribe_fail(
            StatusCode::BAD_GATEWAY,
            "TRANSCRIBE_FAILED",
            "The runtime returned no transcript",
        );
    };
    let text = text.trim().to_string();
    if text.is_empty() {
        return transcribe_fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "EMPTY_TRANSCRIPT",
            "No speech was recognized. Try again a little closer to the microphone.",
        );
    }
    let result_duration = result
        .get("durationMs")
        .and_then(Value::as_i64)
        .or(duration_ms);
    let language_out = result
        .get("language")
        .cloned()
        .filter(|v| !v.is_null())
        .unwrap_or(Value::Null);
    Json(json!({
        "text": text,
        "provider": result.get("provider").cloned().unwrap_or(json!(details.provider)),
        "model": result.get("model").cloned().unwrap_or(json!(details.model)),
        "language": language_out,
        "durationMs": result_duration,
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_secrets::MemorySecretStore;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn voice_config_resolves_provider_and_saves_choice() {
        let path = std::env::temp_dir().join(format!(
            "be-voice-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        let store = Arc::new(MemorySecretStore::new());
        let vault = SecretVault::new(store);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_voice_router(db.clone(), vault.clone(), "http://127.0.0.1:1");
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let initial: Value = client
            .get(format!("{base}/api/voice/config"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(initial["config"]["provider"], "local");
        assert_eq!(initial["config"]["ready"], true);
        assert_eq!(initial["stored"]["provider"], "auto");

        let saved: Value = client
            .put(format!("{base}/api/voice/config"))
            .json(&json!({"provider": "custom", "baseUrl": "http://localhost:8000/v1/", "model": "whisper-1"}))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(saved["config"]["provider"], "custom");
        assert_eq!(saved["config"]["baseUrl"], "http://localhost:8000/v1");
        assert_eq!(saved["config"]["ready"], true);
        assert_eq!(saved["config"]["keyConfigured"], false);

        let bad = client
            .put(format!("{base}/api/voice/config"))
            .json(&json!({"provider": "custom", "baseUrl": ""}))
            .send().await.unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[tokio::test]
    async fn transcribe_validates_and_forwards_to_runtime() {
        use axum::routing::post;

        let captured = std::sync::Arc::new(tokio::sync::Mutex::new(Value::Null));
        let captured_clone = captured.clone();
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new().route(
            "/voice/transcribe",
            post(move |Json(body): Json<Value>| {
                let captured = captured_clone.clone();
                async move {
                    *captured.lock().await = body;
                    Json(json!({
                        "text": " hello world ",
                        "provider": "local",
                        "model": "base.en"
                    }))
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-voice-transcribe-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_voice_router(
            db.clone(),
            vault,
            format!("http://{py_addr}"),
        );
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        // Unsupported media type is rejected before contacting the runtime.
        let bad = client
            .post(format!("{base}/api/voice/transcribe"))
            .json(&json!({"audioBase64": "AAAA", "mimeType": "video/mp4"}))
            .send().await.unwrap();
        assert_eq!(bad.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

        let ok: Value = client
            .post(format!("{base}/api/voice/transcribe"))
            .json(&json!({
                "audioBase64": "AAAA",
                "mimeType": "audio/webm;codecs=opus",
                "language": "en",
                "prompt": "AAPL"
            }))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(ok["text"], "hello world");
        assert_eq!(ok["provider"], "local");
        let sent = captured.lock().await.clone();
        assert_eq!(sent["audioBase64"], "AAAA");
        assert_eq!(sent["mimeType"], "audio/webm");
        assert_eq!(sent["provider"], "local");
        assert_eq!(sent["model"], "base.en");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
