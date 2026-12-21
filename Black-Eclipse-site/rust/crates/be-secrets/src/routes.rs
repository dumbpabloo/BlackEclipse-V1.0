//! Axum HTTP handlers for `/api/provider-keys` and simplified local `/api/auth/me`.
//!
//! Preserves the exact non-secret honesty contract of `src/app/api/provider-keys/route.ts`:
//! plaintext API keys never cross the HTTP response boundary.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use crate::{SecretVault, VaultError};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveKeyRequest {
    env_var: String,
    value: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteKeyQuery {
    env_var: String,
}

/// Build an Axum router exposing `/api/provider-keys` and `/api/auth/me`.
pub fn build_secrets_router(vault: SecretVault) -> Router {
    Router::new()
        .route(
            "/api/provider-keys",
            get(list_keys).post(save_key).delete(delete_key),
        )
        .route("/api/auth/me", get(local_auth_me))
        .with_state(vault)
}

async fn list_keys(State(vault): State<SecretVault>) -> impl IntoResponse {
    match vault.list_status() {
        Ok(keys) => (StatusCode::OK, Json(json!({ "keys": keys }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "keys": [], "error": err.to_string() })),
        ),
    }
}

async fn save_key(
    State(vault): State<SecretVault>,
    Json(body): Json<SaveKeyRequest>,
) -> impl IntoResponse {
    let Some(value) = body.value else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "value is required" })),
        );
    };

    if let Err(err) = vault.save(&body.env_var, &value) {
        let status = match err {
            VaultError::UnknownKey(_) | VaultError::TooShort => StatusCode::BAD_REQUEST,
            VaultError::Store(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        return (status, Json(json!({ "error": err.to_string() })));
    }

    match vault.list_status() {
        Ok(keys) => (StatusCode::OK, Json(json!({ "ok": true, "keys": keys }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn delete_key(
    State(vault): State<SecretVault>,
    Query(query): Query<DeleteKeyQuery>,
) -> impl IntoResponse {
    if let Err(err) = vault.delete(&query.env_var) {
        let status = match err {
            VaultError::UnknownKey(_) | VaultError::TooShort => StatusCode::BAD_REQUEST,
            VaultError::Store(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        return (status, Json(json!({ "error": err.to_string() })));
    }

    match vault.list_status() {
        Ok(keys) => (StatusCode::OK, Json(json!({ "ok": true, "keys": keys }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

/// Simplified single-user local desktop identity response.
async fn local_auth_me() -> impl IntoResponse {
    Json(json!({
        "authEnabled": false,
        "authenticated": true,
        "mode": "local-desktop",
    }))
}
