//! Native `GET /api/providers` — the browsable provider catalog grouped by
//! category. Mirrors `src/lib/connectors/catalog.ts` + the former Next route.
//! Status is derived from the real environment, never guessed.

use std::sync::OnceLock;

use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};

const CATALOG_JSON: &str = include_str!("providers_catalog.json");

pub fn build_providers_router() -> Router {
    Router::new().route("/api/providers", get(get_providers))
}

fn base_catalog() -> &'static Value {
    static BASE: OnceLock<Value> = OnceLock::new();
    BASE.get_or_init(|| serde_json::from_str(CATALOG_JSON).unwrap_or_else(|_| json!({})))
}

pub(crate) fn build_catalog_with<F>(get_env: F) -> Value
where
    F: Fn(&str) -> Option<String>,
{
    let base = base_catalog();
    let env_set = |key: &str| -> bool {
        get_env(key)
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    };
    let providers: Vec<&Value> = base
        .get("providers")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().collect())
        .unwrap_or_default();
    let mut adjusted: Vec<Value> = Vec::with_capacity(providers.len());
    for provider in &providers {
        let mut obj = provider.as_object().cloned().unwrap_or_default();
        let category = obj
            .get("category")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let auth = obj
            .get("auth")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let env_var = obj
            .get("envVar")
            .and_then(Value::as_str)
            .map(str::to_string);
        let status: Option<&str> = if category == "ai" {
            if auth == "builtin" {
                None // preserve keyless "connected" / mock "builtin"
            } else if let Some(env) = &env_var {
                Some(if env_set(env) { "connected" } else { "not_configured" })
            } else {
                None
            }
        } else if category == "economics" {
            if let Some(env) = &env_var {
                Some(if env_set(env) { "connected" } else { "not_configured" })
            } else {
                None
            }
        } else if auth == "builtin" {
            Some("builtin")
        } else if let Some(env) = &env_var {
            Some(if env_set(env) { "connected" } else { "not_configured" })
        } else {
            Some("available")
        };
        if let Some(status) = status {
            obj.insert("status".into(), json!(status));
        }
        adjusted.push(Value::Object(obj));
    }

    let mut categories = Vec::new();
    let base_categories = base
        .get("categories")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for category in base_categories {
        let id = category.get("id").and_then(Value::as_str).unwrap_or("");
        let list: Vec<Value> = adjusted
            .iter()
            .filter(|p| p.get("category").and_then(Value::as_str) == Some(id))
            .cloned()
            .collect();
        if list.is_empty() {
            continue;
        }
        let connected = list
            .iter()
            .filter(|p| {
                matches!(
                    p.get("status").and_then(Value::as_str),
                    Some("connected") | Some("builtin")
                )
            })
            .count();
        let mut obj = category.as_object().cloned().unwrap_or_default();
        obj.insert("providers".into(), json!(list));
        obj.insert("connectedCount".into(), json!(connected));
        categories.push(Value::Object(obj));
    }
    let connected_total = adjusted
        .iter()
        .filter(|p| {
            matches!(
                p.get("status").and_then(Value::as_str),
                Some("connected") | Some("builtin")
            )
        })
        .count();
    let custom_total = adjusted
        .iter()
        .filter(|p| p.get("category").and_then(Value::as_str) == Some("custom"))
        .count();
    let mut env_flags = Map::new();
    if let Some(keys) = base.get("envVars").and_then(Value::as_array) {
        for key in keys {
            if let Some(k) = key.as_str() {
                env_flags.insert(k.to_string(), json!(env_set(k)));
            }
        }
    }
    json!({
        "categories": categories,
        "envFlags": Value::Object(env_flags),
        "totals": {
            "providers": adjusted.len(),
            "connected": connected_total,
            "custom": custom_total,
        },
    })
}

fn build_catalog() -> Value {
    build_catalog_with(|key| std::env::var(key).ok())
}

async fn get_providers() -> Response {
    Json(build_catalog()).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_provider_status_from_environment() {
        let empty = build_catalog_with(|_| None);
        assert_eq!(empty["categories"].as_array().unwrap().len(), 5);
        assert_eq!(empty["totals"]["providers"], 78);
        let openai = empty["categories"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|c| c["providers"].as_array().unwrap())
            .find(|p| p["id"] == "llm:openai")
            .unwrap();
        assert_eq!(openai["status"], "not_configured");
        assert_eq!(empty["envFlags"]["OPENAI_API_KEY"], false);

        let with_env = build_catalog_with(|key| {
            if key == "OPENAI_API_KEY" {
                Some("sk-test".to_string())
            } else {
                None
            }
        });
        let openai = with_env["categories"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|c| c["providers"].as_array().unwrap())
            .find(|p| p["id"] == "llm:openai")
            .unwrap();
        assert_eq!(openai["status"], "connected");
        assert_eq!(with_env["envFlags"]["OPENAI_API_KEY"], true);
        let mock = with_env["categories"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|c| c["providers"].as_array().unwrap())
            .find(|p| p["id"] == "llm:mock")
            .unwrap();
        assert_eq!(mock["status"], "builtin");
        assert_eq!(with_env["totals"]["custom"], 2);
    }
}
