//! Axum read-only JDdS data-bridge routes (Phase 4 vertical slice).
//!
//! Missing symbols honestly return `404 { error: "UNAVAILABLE" }` — financial
//! data is never fabricated.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use crate::{JddsDb, StockQuery};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndicesQuery {
    market_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StocksQueryParams {
    market_id: Option<String>,
    sector: Option<String>,
    q: Option<String>,
    sort: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct SearchQueryParams {
    q: Option<String>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct NewsQueryParams {
    category: Option<String>,
    ticker: Option<String>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AlertsQueryParams {
    active_only: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountsQueryParams {
    include_archived: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StrategiesQueryParams {
    active_only: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TradesQueryParams {
    account_id: Option<String>,
    symbol: Option<String>,
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct ConfigValueBody {
    value: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyUpdateBody {
    local_models_only: bool,
}

/// Keys that must never be read or written via the generic config route.
fn is_protected_config_key(key: &str) -> bool {
    key == "provider_keys_v1"
}

fn env_privacy_mode() -> (&'static str, &'static str) {
    match std::env::var("ECLIPSE_PRIVACY") {
        Ok(v) if !v.trim().is_empty() => {
            if v.trim().eq_ignore_ascii_case("local-models") {
                ("local-models", "environment")
            } else {
                ("off", "environment")
            }
        }
        _ => ("off", "default"),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAlertBody {
    id: String,
    name: String,
    symbols: Vec<String>,
    market: Option<String>,
    logic: Option<String>,
    timeframe: Option<String>,
}

/// Build an Axum router exposing the `/api/db/*` namespace, and optionally
/// mount top-level `/api/*` aliases (enabled standalone or when
/// `BE_ENABLE_NATIVE_API_ALIASES=1`; kept off by default when `BE_FALLBACK_URL`
/// is set so partial contracts never shadow the legacy Next.js server).
pub fn build_db_router(db: JddsDb) -> Router {
    build_db_router_with_aliases(db, true)
}

pub fn build_db_router_with_aliases(db: JddsDb, include_aliases: bool) -> Router {
    let mut router = Router::new()
        .route("/api/db/health", get(db_health))
        .route("/api/db/markets", get(list_markets))
        .route("/api/db/quote/{symbol}", get(get_quote))
        .route("/api/db/indices", get(list_indices))
        .route("/api/db/stocks", get(list_stocks))
        .route("/api/db/search", get(search_assets))
        .route("/api/db/news", get(list_news))
        .route("/api/db/alerts", get(list_alerts).post(create_alert))
        .route("/api/db/alerts/{id}", delete(delete_alert))
        .route("/api/db/accounts", get(list_accounts))
        .route("/api/db/strategies", get(list_strategies))
        .route("/api/db/trades", get(list_trades))
        .route("/api/db/trades/{id}", delete(delete_trade))
        .route("/api/db/config/{key}", get(get_config).put(set_config));

    if include_aliases {
        router = router
            .route("/api/markets", get(list_markets))
            .route("/api/quote/{symbol}", get(get_quote))
            .route("/api/indices", get(list_indices))
            .route("/api/stocks", get(list_stocks))
            .route("/api/search", get(search_assets))
            .route("/api/news", get(list_news))
            .route("/api/alerts", get(list_alerts).post(create_alert))
            .route("/api/alerts/{id}", delete(delete_alert))
            .route("/api/settings/privacy", get(get_privacy).post(set_privacy));
    }

    router.with_state(db)
}

async fn db_health(State(db): State<JddsDb>) -> impl IntoResponse {
    match db.health_stats().await {
        Ok(stats) => (
            StatusCode::OK,
            Json(json!({
                "status": "ok",
                "engine": "sqlite-wal",
                "markets": stats.markets,
                "assets": stats.assets,
                "prices": stats.prices,
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "status": "error", "error": err.to_string() })),
        ),
    }
}

async fn list_markets(State(db): State<JddsDb>) -> impl IntoResponse {
    match db.list_markets().await {
        Ok(markets) => (StatusCode::OK, Json(json!({ "markets": markets }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "markets": [], "error": err.to_string() })),
        ),
    }
}

async fn get_quote(State(db): State<JddsDb>, Path(symbol): Path<String>) -> impl IntoResponse {
    match db.get_quote(&symbol).await {
        Ok(Some(quote)) => (StatusCode::OK, Json(json!({ "quote": quote }))),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "UNAVAILABLE",
                "symbol": symbol.to_ascii_uppercase(),
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn list_indices(
    State(db): State<JddsDb>,
    Query(query): Query<IndicesQuery>,
) -> impl IntoResponse {
    match db.list_indices(query.market_id.as_deref()).await {
        Ok(indices) => (StatusCode::OK, Json(json!({ "indices": indices }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "indices": [], "error": err.to_string() })),
        ),
    }
}

async fn list_stocks(
    State(db): State<JddsDb>,
    Query(params): Query<StocksQueryParams>,
) -> impl IntoResponse {
    let query = StockQuery {
        market_id: params.market_id,
        sector: params.sector,
        search: params.q,
        sort: params.sort,
        limit: params.limit.unwrap_or(50),
        offset: params.offset.unwrap_or(0),
    };
    match db.list_stocks(&query).await {
        Ok(page) => (StatusCode::OK, Json(json!(page))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "total": 0, "stocks": [], "error": err.to_string() })),
        ),
    }
}

async fn search_assets(
    State(db): State<JddsDb>,
    Query(params): Query<SearchQueryParams>,
) -> impl IntoResponse {
    let q = params.q.unwrap_or_default();
    let limit = params.limit.unwrap_or(15);
    match db.search_assets(&q, limit).await {
        Ok(results) => (StatusCode::OK, Json(json!({ "results": results }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "results": [], "error": err.to_string() })),
        ),
    }
}

async fn list_news(
    State(db): State<JddsDb>,
    Query(params): Query<NewsQueryParams>,
) -> impl IntoResponse {
    match db
        .list_news(
            params.category.as_deref(),
            params.ticker.as_deref(),
            params.limit.unwrap_or(30),
        )
        .await
    {
        Ok(items) => (StatusCode::OK, Json(json!({ "items": items }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "items": [], "error": err.to_string() })),
        ),
    }
}

async fn list_alerts(
    State(db): State<JddsDb>,
    Query(params): Query<AlertsQueryParams>,
) -> impl IntoResponse {
    match db.list_alerts(params.active_only.unwrap_or(false)).await {
        Ok(alerts) => (StatusCode::OK, Json(json!({ "alerts": alerts }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "alerts": [], "error": err.to_string() })),
        ),
    }
}

async fn create_alert(
    State(db): State<JddsDb>,
    Json(body): Json<CreateAlertBody>,
) -> impl IntoResponse {
    let id = body.id.trim();
    let name = body.name.trim();
    if id.is_empty() || name.is_empty() || body.symbols.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "id, name, and at least one symbol are required" })),
        );
    }
    let symbols_json = serde_json::to_string(&body.symbols).unwrap_or_else(|_| "[]".into());
    let market = body.market.as_deref().unwrap_or("US");
    let logic = match body.logic.as_deref() {
        Some("OR") => "OR",
        _ => "AND",
    };
    let timeframe = body.timeframe.as_deref().unwrap_or("1d");
    match db
        .create_alert(id, name, &symbols_json, market, logic, timeframe)
        .await
    {
        Ok(alert) => (StatusCode::CREATED, Json(json!({ "alert": alert }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn delete_alert(State(db): State<JddsDb>, Path(id): Path<String>) -> impl IntoResponse {
    match db.delete_alert(&id).await {
        Ok(true) => (StatusCode::OK, Json(json!({ "ok": true, "id": id }))),
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "NOT_FOUND", "id": id })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn delete_trade(State(db): State<JddsDb>, Path(id): Path<String>) -> impl IntoResponse {
    match db.delete_trade(&id).await {
        Ok(true) => (StatusCode::OK, Json(json!({ "ok": true, "id": id }))),
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "NOT_FOUND", "id": id })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn list_accounts(
    State(db): State<JddsDb>,
    Query(params): Query<AccountsQueryParams>,
) -> impl IntoResponse {
    match db
        .list_accounts(params.include_archived.unwrap_or(false))
        .await
    {
        Ok(accounts) => (StatusCode::OK, Json(json!({ "accounts": accounts }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "accounts": [], "error": err.to_string() })),
        ),
    }
}

async fn list_strategies(
    State(db): State<JddsDb>,
    Query(params): Query<StrategiesQueryParams>,
) -> impl IntoResponse {
    match db.list_strategies(params.active_only.unwrap_or(false)).await {
        Ok(strategies) => (StatusCode::OK, Json(json!({ "strategies": strategies }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "strategies": [], "error": err.to_string() })),
        ),
    }
}

async fn list_trades(
    State(db): State<JddsDb>,
    Query(params): Query<TradesQueryParams>,
) -> impl IntoResponse {
    match db
        .list_trades(
            params.account_id.as_deref(),
            params.symbol.as_deref(),
            params.limit.unwrap_or(50),
        )
        .await
    {
        Ok(trades) => (StatusCode::OK, Json(json!({ "trades": trades }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "trades": [], "error": err.to_string() })),
        ),
    }
}

async fn get_config(State(db): State<JddsDb>, Path(key): Path<String>) -> impl IntoResponse {
    if is_protected_config_key(&key) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "PROTECTED_CONFIG_KEY" })),
        );
    }
    match db.get_config(&key).await {
        Ok(Some(value)) => (StatusCode::OK, Json(json!({ "key": key, "value": value }))),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "NOT_FOUND", "key": key })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn set_config(
    State(db): State<JddsDb>,
    Path(key): Path<String>,
    Json(body): Json<ConfigValueBody>,
) -> impl IntoResponse {
    if is_protected_config_key(&key) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "PROTECTED_CONFIG_KEY" })),
        );
    }
    match db.set_config(&key, &body.value).await {
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true, "key": key }))),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn get_privacy(State(db): State<JddsDb>) -> impl IntoResponse {
    let (env_default, env_source) = env_privacy_mode();
    match db.get_config("privacy_config").await {
        Ok(Some(raw)) => {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(local_only) = parsed.get("localModelsOnly").and_then(|v| v.as_bool()) {
                    let mode = if local_only { "local-models" } else { "off" };
                    return (
                        StatusCode::OK,
                        Json(json!({
                            "localModelsOnly": local_only,
                            "mode": mode,
                            "source": "setting",
                            "envDefault": env_default,
                        })),
                    );
                }
            }
            (
                StatusCode::OK,
                Json(json!({
                    "localModelsOnly": env_default == "local-models",
                    "mode": env_default,
                    "source": env_source,
                    "envDefault": env_default,
                })),
            )
        }
        Ok(None) => (
            StatusCode::OK,
            Json(json!({
                "localModelsOnly": env_default == "local-models",
                "mode": env_default,
                "source": env_source,
                "envDefault": env_default,
            })),
        ),
        Err(_) => (
            StatusCode::OK,
            Json(json!({
                "localModelsOnly": env_default == "local-models",
                "mode": env_default,
                "source": env_source,
                "envDefault": env_default,
            })),
        ),
    }
}

async fn set_privacy(
    State(db): State<JddsDb>,
    Json(body): Json<PrivacyUpdateBody>,
) -> impl IntoResponse {
    let (env_default, _) = env_privacy_mode();
    let mode = if body.local_models_only {
        "local-models"
    } else {
        "off"
    };
    let payload = json!({ "localModelsOnly": body.local_models_only }).to_string();
    match db.set_config("privacy_config", &payload).await {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({
                "localModelsOnly": body.local_models_only,
                "mode": mode,
                "source": "setting",
                "envDefault": env_default,
            })),
        ),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}
