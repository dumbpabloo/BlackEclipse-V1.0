//! Native `GET/POST/DELETE /api/harness/mcp/secrets` — named MCP secrets
//! encrypted at rest in `SystemConfig` (`mcp_secrets_v1`) with the shared
//! AES-256-GCM connector vault format. Mirrors `src/lib/harness/mcp-secrets.ts`
//! and the former Next route.

use std::collections::BTreeMap;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::connector_secrets::{
    decrypt_secret_with_key, encrypt_secret_with_key, load_key,
};
use crate::guard;
use crate::journal_trades::{iso_from_ms, now_ms};

const MCP_SECRETS_CONFIG_KEY: &str = "mcp_secrets_v1";
const MAX_SECRETS: usize = 200;
const MAX_VALUE_LEN: usize = 8_000;

#[derive(Clone)]
struct McpSecretsState {
    db: JddsDb,
}

pub fn build_mcp_secrets_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/harness/mcp/secrets",
            get(list_secrets)
                .post(save_secret_route)
                .delete(delete_secret_route),
        )
        .with_state(McpSecretsState { db })
}

pub(crate) fn is_valid_secret_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'.' || *b == b'-')
}

fn mask_hint(value: &str) -> String {
    let trimmed = value.trim();
    let count = trimmed.chars().count();
    if count <= 4 {
        return "••••".to_string();
    }
    let tail: String = trimmed.chars().skip(count - 4).collect();
    format!("••••{tail}")
}

#[derive(Clone, Debug, Default)]
struct VaultRecord {
    secrets: BTreeMap<String, String>,
    updated_at: String,
}

fn parse_vault(raw: Option<&str>) -> VaultRecord {
    let Some(raw) = raw else {
        return VaultRecord {
            secrets: BTreeMap::new(),
            updated_at: iso_from_ms(0),
        };
    };
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return VaultRecord {
            secrets: BTreeMap::new(),
            updated_at: iso_from_ms(0),
        };
    };
    let mut secrets = BTreeMap::new();
    if let Some(obj) = value.get("secrets").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                secrets.insert(k.clone(), s.to_string());
            }
        }
    }
    let updated_at = value
        .get("updatedAt")
        .and_then(Value::as_str)
        .unwrap_or("1970-01-01T00:00:00.000Z")
        .to_string();
    VaultRecord {
        secrets,
        updated_at,
    }
}

pub(crate) async fn read_vault_secret(pool: &SqlitePool, name: &str) -> Result<Option<String>, String> {
    if !is_valid_secret_name(name) {
        return Err("invalid secret name".to_string());
    }
    let vault = read_vault(pool).await;
    let Some(entry) = vault.secrets.get(name) else {
        return Ok(None);
    };
    let key = crate::connector_secrets::load_key()?;
    let value = crate::connector_secrets::decrypt_secret_with_key(entry, &key)?;
    Ok(Some(value))
}

async fn read_vault(pool: &SqlitePool) -> VaultRecord {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(MCP_SECRETS_CONFIG_KEY)
        .fetch_optional(pool)
        .await;
    match row {
        Ok(Some(row)) => {
            let value: Option<String> = row.get("value");
            parse_vault(value.as_deref())
        }
        _ => VaultRecord {
            secrets: BTreeMap::new(),
            updated_at: iso_from_ms(0),
        },
    }
}

async fn write_vault(pool: &SqlitePool, record: &VaultRecord) -> Result<(), String> {
    let mut secrets = Map::new();
    for (k, v) in &record.secrets {
        secrets.insert(k.clone(), Value::String(v.clone()));
    }
    let payload = json!({
        "secrets": Value::Object(secrets),
        "updatedAt": record.updated_at,
    })
    .to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(MCP_SECRETS_CONFIG_KEY)
    .bind(payload)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn list_status(pool: &SqlitePool, key: Option<&[u8; 32]>) -> Vec<Value> {
    let vault = read_vault(pool).await;
    let mut out = Vec::new();
    for (name, payload) in vault.secrets {
        let hint = key.and_then(|k| decrypt_secret_with_key(&payload, k).ok().map(|v| mask_hint(&v)));
        let mut obj = Map::new();
        obj.insert("name".into(), json!(name));
        obj.insert("configured".into(), json!(true));
        if let Some(hint) = hint {
            obj.insert("hint".into(), json!(hint));
        }
        out.push(Value::Object(obj));
    }
    out
}

async fn save_secret(
    pool: &SqlitePool,
    key: &[u8; 32],
    name: &str,
    plaintext: &str,
) -> Result<(), String> {
    if !is_valid_secret_name(name) {
        return Err("Secret name must be 1–64 chars of [A-Za-z0-9_.-]".to_string());
    }
    let trimmed = plaintext.trim();
    if trimmed.is_empty() {
        return Err("Secret value must not be empty".to_string());
    }
    if trimmed.encode_utf16().count() > MAX_VALUE_LEN {
        return Err("Secret value is too large".to_string());
    }
    let mut vault = read_vault(pool).await;
    if !vault.secrets.contains_key(name) && vault.secrets.len() >= MAX_SECRETS {
        return Err(format!("At most {MAX_SECRETS} MCP secrets"));
    }
    let payload = encrypt_secret_with_key(trimmed, key)?;
    vault.secrets.insert(name.to_string(), payload);
    vault.updated_at = iso_from_ms(now_ms());
    write_vault(pool, &vault).await
}

async fn delete_secret(pool: &SqlitePool, name: &str) -> Result<bool, String> {
    let mut vault = read_vault(pool).await;
    if !vault.secrets.contains_key(name) {
        return Ok(false);
    }
    vault.secrets.remove(name);
    vault.updated_at = iso_from_ms(now_ms());
    write_vault(pool, &vault).await?;
    Ok(true)
}

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/* ------------------------------------------------------------ routes */

async fn list_secrets(State(state): State<McpSecretsState>) -> Response {
    let key = load_key().ok();
    let secrets = list_status(state.db.pool(), key.as_ref()).await;
    Json(json!({"success": true, "secrets": secrets})).into_response()
}

async fn save_secret_route(
    State(state): State<McpSecretsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let value = body
        .get("value")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !is_valid_secret_name(&name) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid secret name"})),
        )
            .into_response();
    }
    if value.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "value is required"})),
        )
            .into_response();
    }
    let key = match load_key() {
        Ok(k) => k,
        Err(err) => {
            return (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response();
        }
    };
    match save_secret(state.db.pool(), &key, &name, &value).await {
        Ok(()) => Json(json!({"success": true, "name": name})).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    }
}

async fn delete_secret_route(
    State(state): State<McpSecretsState>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let name = params.get("name").cloned().unwrap_or_default();
    if !is_valid_secret_name(&name) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid secret name"})),
        )
            .into_response();
    }
    match delete_secret(state.db.pool(), &name).await {
        Ok(removed) => Json(json!({"success": true, "name": name, "removed": removed})).into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-mcp-secrets-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        (db, path)
    }

    #[test]
    fn validates_names_and_masks_hints() {
        assert!(is_valid_secret_name("my_secret-1.a"));
        assert!(!is_valid_secret_name(""));
        assert!(!is_valid_secret_name("bad name"));
        assert!(!is_valid_secret_name(&"a".repeat(65)));
        assert_eq!(mask_hint("abcd"), "••••");
        assert_eq!(mask_hint("  abcd  "), "••••");
        assert_eq!(mask_hint("supersecret"), "••••cret");
    }

    #[tokio::test]
    async fn stores_lists_resolves_and_deletes_encrypted_secrets() {
        let (db, path) = setup_db().await;
        let pool = db.pool();
        let key = [5u8; 32];

        assert!(
            !db_save_and_list(&db, &key).await.is_empty()
        );
        // Wrong key cannot produce a hint, but the secret is still listed as configured.
        let wrong = list_status(pool, Some(&[9u8; 32])).await;
        assert_eq!(wrong.len(), 1);
        assert_eq!(wrong[0]["name"], "API_TOKEN");
        assert_eq!(wrong[0]["configured"], true);
        assert!(wrong[0].get("hint").is_none());

        // Stored payload is encrypted (not plaintext) and decrypts with the key.
        let vault = read_vault(pool).await;
        let payload = vault.secrets.get("API_TOKEN").unwrap();
        assert!(!payload.contains("super-secret-value"));
        assert_eq!(
            decrypt_secret_with_key(payload, &key).unwrap(),
            "super-secret-value"
        );

        // Update existing secret overwrites rather than adding.
        save_secret(pool, &key, "API_TOKEN", "new-value-1234").await.unwrap();
        let listed = list_status(pool, Some(&key)).await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["hint"], "••••1234");

        assert!(delete_secret(pool, "API_TOKEN").await.unwrap());
        assert!(!delete_secret(pool, "API_TOKEN").await.unwrap());
        assert!(list_status(pool, Some(&key)).await.is_empty());

        // Validation errors.
        assert!(save_secret(pool, &key, "bad name", "x").await.is_err());
        assert!(save_secret(pool, &key, "OK", "   ").await.is_err());
        assert!(save_secret(pool, &key, "OK", &"x".repeat(8001)).await.is_err());

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    async fn db_save_and_list(db: &JddsDb, key: &[u8; 32]) -> Vec<Value> {
        save_secret(db.pool(), key, "API_TOKEN", "super-secret-value")
            .await
            .unwrap();
        let listed = list_status(db.pool(), Some(key)).await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["hint"], "••••alue");
        listed
    }
}
