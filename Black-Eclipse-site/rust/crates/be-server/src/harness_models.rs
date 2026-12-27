//! Native `GET /api/harness/models` — Python-owned model catalog merged with
//! durable discovered-model snapshots and the runtime model registry.

use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};

use crate::guard;

const DISCOVERED_MODELS_CONFIG_KEY: &str = "discovered_models_v1";

#[derive(Clone)]
struct HarnessModelsState {
    db: JddsDb,
    python_base: String,
}

pub fn build_harness_models_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/harness/models", get(get_models))
        .with_state(HarnessModelsState {
            db,
            python_base: python_base.into(),
        })
}

pub(crate) async fn py_get_json(base: &str, path: &str) -> Result<Value, bool> {
    py_get_json_timeout(base, path, std::time::Duration::from_secs(30)).await
}

pub(crate) async fn py_get_json_timeout(
    base: &str,
    path: &str,
    timeout: std::time::Duration,
) -> Result<Value, bool> {
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|_| true)?;
    let mut req = client.get(format!("{}{path}", base.trim_end_matches('/')));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let resp = req.send().await.map_err(|_| true)?;
    if !resp.status().is_success() {
        return Err(false);
    }
    resp.json::<Value>().await.map_err(|_| false)
}

fn sanitize_map(value: Option<&Value>) -> HashMap<String, Vec<String>> {
    let mut out = HashMap::new();
    let Some(obj) = value.and_then(Value::as_object) else {
        return out;
    };
    for (key, raw) in obj {
        let ids: Vec<String> = raw
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        out.insert(key.clone(), ids);
    }
    out
}

pub(crate) async fn read_discovered_snapshot(db: &JddsDb) -> (HashMap<String, Vec<String>>, HashMap<String, Vec<String>>) {
    let raw = db
        .get_config(DISCOVERED_MODELS_CONFIG_KEY)
        .await
        .ok()
        .flatten();
    let Some(raw) = raw else {
        return (HashMap::new(), HashMap::new());
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return (HashMap::new(), HashMap::new());
    };
    (
        sanitize_map(parsed.get("providers")),
        sanitize_map(parsed.get("served")),
    )
}

/* ------------------------------------------------------- recency ranking */

fn family(id: &str) -> String {
    let lower = id.to_lowercase();
    let prefix = match lower.find(|c: char| c.is_ascii_digit()) {
        Some(idx) => &lower[..idx],
        None => &lower,
    };
    prefix
        .trim_end_matches(|c: char| matches!(c, '-' | '_' | '.' | ' '))
        .to_string()
}

fn version_tuple(id: &str) -> Vec<i64> {
    let lower = id.to_lowercase();
    let bytes = lower.as_bytes();
    let mut groups = Vec::new();
    let mut i = 0;
    while i < bytes.len() && groups.len() < 3 {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let n: i64 = lower[start..i].parse().unwrap_or(0);
            groups.push(n);
        } else {
            i += 1;
        }
    }
    groups
}

fn compare_versions(a: &[i64], b: &[i64]) -> i64 {
    let len = a.len().max(b.len());
    for i in 0..len {
        let av = a.get(i).copied().unwrap_or(0);
        let bv = b.get(i).copied().unwrap_or(0);
        if av != bv {
            return bv - av;
        }
    }
    0
}

fn latest_marker(id: &str) -> i64 {
    let lower = id.to_lowercase();
    let bytes = lower.as_bytes();
    let needle = b"latest";
    let mut start = 0;
    while let Some(pos) = lower[start..].find("latest") {
        let idx = start + pos;
        let before_ok = idx == 0 || matches!(bytes[idx - 1], b'-' | b'_' | b'/');
        let end = idx + needle.len();
        let after_ok = end == bytes.len() || matches!(bytes[end], b'-' | b'_');
        if before_ok && after_ok {
            return 1;
        }
        start = idx + needle.len();
    }
    0
}

fn compare_model_recency(a: &str, b: &str) -> i64 {
    if a == b {
        return 0;
    }
    if family(a) != family(b) {
        return 0;
    }
    let by_version = compare_versions(&version_tuple(a), &version_tuple(b));
    if by_version != 0 {
        return by_version;
    }
    latest_marker(b) - latest_marker(a)
}

pub(crate) fn sort_newest_first(models: Vec<String>) -> Vec<String> {
    // Model ids from different families are not comparable by recency. Returning
    // Equal for them made the comparator non-transitive (models from families A,
    // B, A form a cycle), which Rust's sort detects as a panic. Order families by
    // first appearance (the JS stable-sort intent), then recency within family,
    // then lexicographically so the comparator is a strict total order.
    let mut family_rank: HashMap<String, usize> = HashMap::new();
    for (index, model) in models.iter().enumerate() {
        family_rank.entry(family(model)).or_insert(index);
    }
    let mut out = models;
    out.sort_by(|a, b| {
        let fa = family(a);
        let fb = family(b);
        if fa != fb {
            let ra = family_rank.get(&fa).copied().unwrap_or(usize::MAX);
            let rb = family_rank.get(&fb).copied().unwrap_or(usize::MAX);
            return ra.cmp(&rb).then_with(|| a.cmp(b));
        }
        let cmp = compare_model_recency(a, b);
        if cmp == 0 {
            a.cmp(b)
        } else if cmp < 0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    out
}

async fn get_models(State(state): State<HarnessModelsState>) -> Response {
    let catalog = match py_get_json(&state.python_base, "/models").await {
        Ok(body) => body
            .get("providers")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        Err(unavailable) => {
            let status = if unavailable {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            return (status, Json(json!({"error": "Failed to load model catalog"}))).into_response();
        }
    };

    let (mut discovered_by_provider, served_by_provider) =
        read_discovered_snapshot(&state.db).await;
    if let Ok(runtime) = py_get_json(&state.python_base, "/model-runtime/models").await {
        if let Some(models) = runtime.get("models").and_then(Value::as_array) {
            for model in models {
                let Some(provider_id) = model.get("providerId").and_then(Value::as_str) else {
                    continue;
                };
                let Some(id) = model.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let list = discovered_by_provider
                    .entry(provider_id.to_string())
                    .or_default();
                if !list.iter().any(|m| m == id) {
                    list.push(id.to_string());
                }
            }
        }
    }

    let mut merged = Vec::with_capacity(catalog.len());
    for provider in catalog {
        let Some(obj) = provider.as_object() else {
            merged.push(provider);
            continue;
        };
        let id = obj.get("id").and_then(Value::as_str);
        // Union served + accumulated discovered ids. A partial "served" probe
        // (e.g. one model) previously shadowed the full catalog.
        let mut extra: Vec<String> = Vec::new();
        if let Some(pid) = id {
            if let Some(served) = served_by_provider.get(pid) {
                for m in served {
                    if !extra.iter().any(|x| x == m) {
                        extra.push(m.clone());
                    }
                }
            }
            if let Some(discovered) = discovered_by_provider.get(pid) {
                for m in discovered {
                    if !extra.iter().any(|x| x == m) {
                        extra.push(m.clone());
                    }
                }
            }
        }
        let declared: Vec<String> = obj
            .get("models")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        if extra.is_empty() {
            if obj.contains_key("models") {
                let mut copy = obj.clone();
                copy.insert(
                    "models".into(),
                    json!(sort_newest_first(declared)),
                );
                merged.push(Value::Object(copy));
            } else {
                merged.push(Value::Object(obj.clone()));
            }
            continue;
        }
        let mut combined: Vec<String> = Vec::new();
        for item in extra.iter().chain(declared.iter()) {
            if !combined.iter().any(|m| m == item) {
                combined.push(item.clone());
            }
        }
        let mut copy: Map<String, Value> = obj.clone();
        copy.insert(
            "models".into(),
            json!(sort_newest_first(combined)),
        );
        merged.push(Value::Object(copy));
    }
    Json(json!({"success": true, "providers": merged})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    #[test]
    fn recency_ranks_newer_models_first_within_family() {
        let sorted = sort_newest_first(vec![
            "gpt-4".into(),
            "gpt-5".into(),
            "gpt-4.1".into(),
            "gpt-4o-latest".into(),
        ]);
        assert_eq!(sorted[0], "gpt-5");
        assert_eq!(sorted[1], "gpt-4.1");
        assert_eq!(sorted[2], "gpt-4o-latest");
        assert_eq!(sorted[3], "gpt-4");
    }

    #[tokio::test]
    async fn merges_runtime_and_snapshot_models() {
        let received = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let rec = received.clone();
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let app = Router::new()
            .route(
                "/models",
                get({
                    let rec = rec.clone();
                    move || {
                        let rec = rec.clone();
                        async move {
                            rec.lock().unwrap().push("catalog".into());
                            Json(json!({"providers": [
                                {"id": "ollama", "models": ["llama3.1", "gpt-4.1"]},
                                {"id": "lmstudio", "models": []}
                            ]}))
                        }
                    }
                }),
            )
            .route(
                "/model-runtime/models",
                get({
                    let rec = rec.clone();
                    move || {
                        let rec = rec.clone();
                        async move {
                            rec.lock().unwrap().push("runtime".into());
                            Json(json!({"models": [
                                {"providerId": "ollama", "id": "qwen2.5"},
                                {"providerId": "lmstudio", "id": "phi4"}
                            ]}))
                        }
                    }
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-harness-models-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        db.set_config(
            DISCOVERED_MODELS_CONFIG_KEY,
            r#"{"providers":{"ollama":["old-model"]},"served":{"ollama":["gpt-4.1"]}}"#,
        )
        .await
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let router = build_harness_models_router(db.clone(), format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        let base = format!("http://{addr}");
        let body: Value = crate::safe_http::shared_client()
            .get(format!("{base}/api/harness/models"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["success"], true);
        let providers = body["providers"].as_array().unwrap();
        let ollama = providers.iter().find(|p| p["id"] == "ollama").unwrap();
        let ollama_models = ollama["models"].as_array().unwrap();
        assert_eq!(ollama_models[0], "gpt-4.1");
        assert!(ollama_models.iter().any(|m| m == "llama3.1"));
        // Served + accumulated discovered models are unioned, never shadowed.
        assert!(ollama_models.iter().any(|m| m == "qwen2.5"));
        let lmstudio = providers.iter().find(|p| p["id"] == "lmstudio").unwrap();
        let lm_models = lmstudio["models"].as_array().unwrap();
        assert!(lm_models.iter().any(|m| m == "phi4"));

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
