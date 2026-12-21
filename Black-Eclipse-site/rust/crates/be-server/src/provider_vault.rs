//! Encrypted provider-key vault compatible with `src/lib/provider-keys.ts`.
//!
//! Values live in `SystemConfig.key = "provider_keys_v1"` as
//! `{ "keys": { "<ENV_VAR>": "<v1.iv.tag.ct>" }, "updatedAt": "..." }`, using
//! the shared AES-256-GCM connector secret payload format. Resolution order is
//! process environment first, then this vault.

use std::collections::BTreeMap;

use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::connector_secrets::{
    decrypt_secret_with_key, encrypt_secret_with_key, is_encrypted_payload, load_key,
};
use crate::journal_trades::{iso_from_ms, now_ms};
use crate::provider_catalog::{provider_key_def, ProviderKeyDef, PROVIDER_KEYS};

pub const PROVIDER_KEYS_CONFIG_KEY: &str = "provider_keys_v1";
pub const CUSTOM_CONNECTION_KEY_PREFIX: &str = "CUSTOM_LLM_KEY_";

/// Serializes read-modify-write cycles in this process (matches TS vault lock).
pub(crate) fn vault_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    &LOCK
}

pub(crate) fn is_custom_connection_key_env_var(env_var: &str) -> bool {
    let Some(rest) = env_var.strip_prefix(CUSTOM_CONNECTION_KEY_PREFIX) else {
        return false;
    };
    !rest.is_empty()
        && rest
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

pub(crate) fn custom_connection_key_env_var(id: &str) -> String {
    let cleaned: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    format!("{CUSTOM_CONNECTION_KEY_PREFIX}{cleaned}")
}

fn mask_hint(value: &str) -> String {
    let trimmed = value.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 4 {
        return "••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("••••{tail}")
}

#[derive(Clone, Debug, Default)]
struct VaultRecord {
    keys: BTreeMap<String, String>,
    updated_at: String,
}

fn parse_vault(raw: Option<&str>) -> VaultRecord {
    let epoch = iso_from_ms(0);
    let Some(raw) = raw else {
        return VaultRecord {
            keys: BTreeMap::new(),
            updated_at: epoch,
        };
    };
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return VaultRecord {
            keys: BTreeMap::new(),
            updated_at: epoch,
        };
    };
    let mut keys = BTreeMap::new();
    if let Some(obj) = value.get("keys").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                keys.insert(k.clone(), s.to_string());
            }
        }
    }
    let updated_at = value
        .get("updatedAt")
        .and_then(Value::as_str)
        .unwrap_or(&epoch)
        .to_string();
    VaultRecord { keys, updated_at }
}

async fn read_vault(pool: &SqlitePool) -> VaultRecord {
    let row = sqlx::query("SELECT value FROM SystemConfig WHERE key = ?1 LIMIT 1")
        .bind(PROVIDER_KEYS_CONFIG_KEY)
        .fetch_optional(pool)
        .await;
    match row {
        Ok(Some(row)) => {
            let value: Option<String> = row.get("value");
            parse_vault(value.as_deref())
        }
        _ => VaultRecord {
            keys: BTreeMap::new(),
            updated_at: iso_from_ms(0),
        },
    }
}

async fn write_vault(pool: &SqlitePool, record: &VaultRecord) -> Result<(), String> {
    let mut keys = Map::new();
    for (k, v) in &record.keys {
        keys.insert(k.clone(), Value::String(v.clone()));
    }
    let payload = json!({
        "keys": Value::Object(keys),
        "updatedAt": record.updated_at,
    })
    .to_string();
    sqlx::query(
        "INSERT INTO SystemConfig (key, value) VALUES (?1, ?2) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(PROVIDER_KEYS_CONFIG_KEY)
    .bind(payload)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn decrypt_payload(payload: Option<&str>, key: Option<&[u8; 32]>) -> Option<String> {
    let payload = payload?;
    if !is_encrypted_payload(payload) {
        return None;
    }
    let key = key?;
    decrypt_secret_with_key(payload, key).ok()
}

/// Persist a key (encrypted). An empty value removes it. Unknown fixed keys are
/// rejected; per-connection `CUSTOM_LLM_KEY_*` keys are allowed.
pub(crate) async fn save_provider_key(
    pool: &SqlitePool,
    env_var: &str,
    plaintext: &str,
) -> Result<(), String> {
    if provider_key_def(env_var).is_none() && !is_custom_connection_key_env_var(env_var) {
        return Err(format!("Unknown provider key: {env_var}"));
    }
    let _guard = vault_lock().lock().await;
    let mut vault = read_vault(pool).await;
    let trimmed = plaintext.trim();
    if trimmed.is_empty() {
        vault.keys.remove(env_var);
    } else {
        let encrypted = encrypt_secret_with_key(trimmed, &load_key()?)?;
        vault.keys.insert(env_var.to_string(), encrypted);
    }
    vault.updated_at = iso_from_ms(now_ms());
    write_vault(pool, &vault).await
}

pub(crate) async fn delete_provider_key(pool: &SqlitePool, env_var: &str) -> Result<(), String> {
    let _guard = vault_lock().lock().await;
    let mut vault = read_vault(pool).await;
    if vault.keys.remove(env_var).is_some() {
        vault.updated_at = iso_from_ms(now_ms());
        write_vault(pool, &vault).await?;
    }
    Ok(())
}

/// Decrypt one stored key, or `None` when absent / undecryptable.
pub(crate) async fn stored_provider_key(pool: &SqlitePool, env_var: &str) -> Option<String> {
    let vault = read_vault(pool).await;
    let key = load_key().ok();
    let payload = vault.keys.get(env_var).map(String::as_str);
    decrypt_payload(payload, key.as_ref())
}

/// Effective key: real process env wins, then the encrypted vault.
pub(crate) async fn resolve_provider_key(pool: &SqlitePool, env_var: &str) -> Option<String> {
    if let Ok(v) = std::env::var(env_var) {
        if !v.trim().is_empty() {
            return Some(v);
        }
    }
    stored_provider_key(pool, env_var).await
}

pub(crate) async fn list_provider_key_status(db: &JddsDb) -> Vec<Value> {
    let pool = db.pool();
    let vault = read_vault(pool).await;
    let key = load_key().ok();
    let mut out = Vec::new();
    for def in PROVIDER_KEYS {
        out.push(status_for_def(def, &vault, key.as_ref()));
    }
    for (env_var, payload) in &vault.keys {
        if provider_key_def(env_var).is_some() || !is_custom_connection_key_env_var(env_var) {
            continue;
        }
        let from_env = std::env::var(env_var)
            .ok()
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false);
        let decrypted = decrypt_payload(Some(payload), key.as_ref());
        let mut obj = Map::new();
        obj.insert("envVar".into(), json!(env_var));
        obj.insert("label".into(), json!("Custom connection key"));
        obj.insert("provider".into(), json!("Custom endpoint"));
        obj.insert("category".into(), json!("ai"));
        obj.insert(
            "description".into(),
            json!("Key for a named custom LLM connection. Stored encrypted; the connection record only references it."),
        );
        obj.insert("publicValue".into(), json!(false));
        obj.insert("testable".into(), json!(false));
        obj.insert("fromEnv".into(), json!(from_env));
        obj.insert("stored".into(), json!(true));
        obj.insert("configured".into(), json!(true));
        if let Some(hint) = decrypted.as_deref().map(mask_hint) {
            obj.insert("hint".into(), json!(hint));
        }
        out.push(Value::Object(obj));
    }
    out
}

fn status_for_def(def: &ProviderKeyDef, vault: &VaultRecord, key: Option<&[u8; 32]>) -> Value {
    let env_value = std::env::var(def.env_var).ok().filter(|v| !v.trim().is_empty());
    let from_env = env_value.is_some();
    let stored_payload = vault.keys.get(def.env_var).map(String::as_str);
    let stored = stored_payload.is_some();
    let hint = if from_env && !def.public_value {
        env_value.as_deref().map(mask_hint)
    } else if stored && !def.public_value {
        decrypt_payload(stored_payload, key).map(|v| mask_hint(&v))
    } else {
        None
    };
    let mut obj = Map::new();
    obj.insert("envVar".into(), json!(def.env_var));
    obj.insert("label".into(), json!(def.label));
    obj.insert("provider".into(), json!(def.provider));
    obj.insert("category".into(), json!(def.category));
    obj.insert("description".into(), json!(def.description));
    if let Some(docs) = def.docs_url {
        obj.insert("docsUrl".into(), json!(docs));
    }
    obj.insert("publicValue".into(), json!(def.public_value));
    obj.insert("testable".into(), json!(def.test.is_some()));
    obj.insert("fromEnv".into(), json!(from_env));
    obj.insert("stored".into(), json!(stored));
    obj.insert("configured".into(), json!(from_env || stored));
    if let Some(h) = hint {
        obj.insert("hint".into(), json!(h));
    }
    Value::Object(obj)
}

/* ------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-provider-vault-test-{}-{}.db",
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
    fn masks_hints_and_custom_key_names() {
        assert_eq!(mask_hint("abcd"), "••••");
        assert_eq!(mask_hint("sk-test-secret-9876"), "••••9876");
        assert!(is_custom_connection_key_env_var("CUSTOM_LLM_KEY_MY_CONN"));
        assert!(!is_custom_connection_key_env_var("CUSTOM_LLM_KEY_"));
        assert!(!is_custom_connection_key_env_var("CUSTOM_LLM_KEY_lower"));
        assert_eq!(
            custom_connection_key_env_var("my-conn.1"),
            "CUSTOM_LLM_KEY_MY_CONN_1"
        );
    }

    #[tokio::test]
    async fn encrypts_keys_keeps_many_and_removes_only_requested() {
        let (db, path) = setup_db().await;
        let pool = db.pool();
        // Avoid process-env races by using a custom key name (not a deployment env var).
        let custom = "CUSTOM_LLM_KEY_TEST_VAULT_A";
        assert!(save_provider_key(pool, "NOT_A_KEY", "12345678").await.is_err());
        save_provider_key(pool, custom, "secret-value-9999").await.unwrap();
        save_provider_key(pool, "CUSTOM_LLM_KEY_TEST_VAULT_B", "second-value-8888")
            .await
            .unwrap();

        let vault = read_vault(pool).await;
        assert_eq!(vault.keys.len(), 2);
        assert!(vault.keys[custom].starts_with("v1."));
        assert!(!vault.keys[custom].contains("secret-value-9999"));
        assert_eq!(
            stored_provider_key(pool, custom).await.as_deref(),
            Some("secret-value-9999")
        );

        let statuses = list_provider_key_status(&db).await;
        // Static catalog + 2 dynamic custom keys.
        assert_eq!(statuses.len(), PROVIDER_KEYS.len() + 2);
        let row = statuses
            .iter()
            .find(|s| s["envVar"] == custom)
            .unwrap();
        assert_eq!(row["stored"], true);
        assert_eq!(row["configured"], true);
        assert_eq!(row["hint"], "••••9999");
        assert_eq!(row["provider"], "Custom endpoint");

        delete_provider_key(pool, custom).await.unwrap();
        assert_eq!(stored_provider_key(pool, custom).await, None);
        assert!(stored_provider_key(pool, "CUSTOM_LLM_KEY_TEST_VAULT_B")
            .await
            .is_some());

        // Empty save deletes too.
        save_provider_key(pool, custom, "secret-value-7777").await.unwrap();
        save_provider_key(pool, custom, "   ").await.unwrap();
        assert_eq!(stored_provider_key(pool, custom).await, None);

        // Every catalog entry has a non-secret status row with expected shape.
        let first = &statuses[0];
        assert_eq!(first["envVar"], "OPENAI_API_KEY");
        assert_eq!(first["configured"], false);
        assert!(first.get("hint").is_none());

        pool.close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
