#![recursion_limit = "512"]

//! Unified loopback Axum server for BlackEclipse (Phase 5).
//!
//! Composes:
//! - `be-secrets` (`/api/provider-keys`, `/api/auth/me`)
//! - `be-db` (`/api/db/health`, `/api/db/markets`, `/api/db/quote/{symbol}`, `/api/db/indices`)
//! - `be-proxy` (`/health`, Python SSE proxy + optional strangler-fig Next.js fallback)
//! - Optional static Vite SPA serving from `dist-spa/` with path-traversal protection.

pub mod agent;
pub mod agent_api;
pub mod agent_research;
pub mod alert_engine;
pub mod alert_routes;
pub mod alerts;
pub mod autonomy_api;
pub mod background_tasks;
pub mod bots;
pub mod bots_diag;
pub mod charts;
pub mod chat;
pub mod connector_runtime;
pub mod asset_details;
pub mod connectors;
pub mod datasets;
pub mod regime;
pub mod scraper_ops;
pub mod sdk_api;
pub mod connector_secrets;
pub mod cron_time;
pub mod crypto_alt_data;
pub mod desktop_control;
pub mod desktop_packs;
pub mod econ_calendar;
pub mod economics;
pub mod directory;
pub mod econ_filings;
pub mod fundamentals;
pub mod git_api;
pub mod global_overview;
pub mod graph_nodes;
pub mod guard;
pub mod harness_api;
pub mod heatmap;
pub mod harness_chat_models;
pub mod harness_chat;
pub mod harness_command;
pub mod harness_commands;
pub mod harness_data;
pub mod harness_models;
pub mod harness_mcp_diag;
pub mod harness_mcp_secrets;
pub mod harness_stream;
pub mod harness_suggest;
pub mod index_registry;
pub mod indices;
pub mod investor_alerts;
pub mod investor_ai;
pub mod investor_ais;
pub mod investor_analogues;
pub mod investor_article;
pub mod investor_companies;
pub mod investor_countries;
pub mod investor_economy;
pub mod investor_events;
pub mod investor_graph;
pub mod investor_health;
pub mod investor_history;
pub mod investor_ingest;
pub mod investor_markets;
pub mod investor_maritime;
pub mod investor_portfolio;
pub mod investor_query;
pub mod investor_risk;
pub mod investor_state;
pub mod investor_situations;
pub mod investor_media;
pub mod journal;
pub mod journal_agent;
pub mod journal_broker_links;
pub mod journal_broker_preview;
pub mod journal_broker_sync;
pub mod journal_extra;
pub mod journal_market_intel;
pub mod journal_analytics;
pub mod journal_reviews;
pub mod journal_trades;
pub mod legal;
pub mod live_quote;
pub mod live_streams;
pub mod market_feeds;
pub mod market_data;
pub mod market_series;
pub mod llm;
pub mod llm_connect;
pub mod llm_connection;
pub mod llm_connections;
pub mod llm_test;
pub mod memory_files;
pub mod misc;
pub mod model_settings;
pub mod news;
pub mod news_feed;
pub mod news_ingest;
pub mod news_lexicons;
pub mod notifications;
pub mod orderflow;
pub mod provider_catalog;
pub mod provider_keys;
pub mod provider_registry;
pub mod provider_vault;
pub mod price_freshness;
pub mod price_history;
pub mod providers;
pub mod quote;
pub mod orderflow_depth;
pub mod public_data;
pub mod route_probe;
pub mod search_global;
pub mod scraper_import;
pub mod settings;
pub mod settings_api;
pub mod safe_http;
pub mod setup_api;
pub mod setup_check;
pub mod stock_filings;
pub mod stock_verification;
pub mod stock_intelligence;
pub mod stocks;
pub mod setup_full;
pub mod tables;
pub mod theme_api;
pub mod theses;
pub mod voice;
pub mod workflow_generate;
pub mod updates;
pub mod web_search;
pub mod webhook_delivery;
pub mod workflow_runs;
pub mod workflow_schedules;
pub mod workflow_webhooks;
pub mod yahoo_chart;
pub mod workflows;
pub mod yahoo_bridge;
pub mod workspace;

use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::extract::{Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use be_proxy::{build_health_router, forward_request, is_python_route, ProxyConfig, ProxyState};
use be_secrets::SecretVault;
use be_supervisor::PythonSupervisor;
use model_settings::ModelSettingsService;
use serde_json::{json, Value};

/// Options for assembling the composed Axum application.
#[derive(Clone)]
pub struct ServerDeps {
    pub db: Option<JddsDb>,
    pub vault: SecretVault,
    pub supervisor: PythonSupervisor,
    pub operator_token: Option<String>,
    pub fallback_base_url: Option<String>,
    pub spa_dir: Option<PathBuf>,
    pub workspace_root: Option<PathBuf>,
}

/// Build the unified Axum router.
///
/// Route precedence:
/// 1. Native Rust API slices (`be-secrets`, `be-db`).
/// 2. Explicit `/health`.
/// 3. For non-`/api/*` requests when `spa_dir` is set: static Vite assets
///    with safe `index.html` SPA fallback.
/// 4. Python SSE proxy + strangler-fig fallback for unported `/api/*` requests.
pub fn build_app(deps: ServerDeps) -> Router {
    let include_aliases = deps.fallback_base_url.is_none()
        || matches!(
            std::env::var("BE_ENABLE_NATIVE_API_ALIASES").ok().as_deref(),
            Some("1" | "true" | "TRUE")
        );

    let model_settings = deps
        .db
        .as_ref()
        .map(|db| ModelSettingsService::new(db.clone(), deps.vault.clone()));
    let voice_vault = deps.vault.clone();
    let model_settings_route = model_settings.clone().map(|service| {
        Router::new()
            .route("/api/harness/model-settings", get(get_model_settings))
            .with_state(service)
    });
    let spa_dir = deps.spa_dir;

    let python_base = deps.supervisor.target().base_url.clone();
    let supervisor_routes = deps.supervisor.clone();
    let workflow_runtime_supervisor = deps.supervisor.clone();
    let mut app = Router::new()
        .route("/api/health", get(health_handler))
        .merge(misc::build_misc_router())
        .merge(providers::build_providers_router())
        .merge(live_streams::build_live_streams_router())
        .merge(git_api::build_git_router(python_base.clone()))
        .merge(investor_media::build_investor_media_router())
        .merge(investor_maritime::build_investor_maritime_router())
        .merge(investor_economy::build_investor_economy_router())
        .merge(desktop_control::build_desktop_control_router(
            std::env::current_dir().unwrap_or_default(),
        ))
        .merge(desktop_packs::build_desktop_packs_router(
            std::env::current_dir().unwrap_or_default(),
        ))
        .merge(memory_files::build_memory_files_router(python_base.clone()))
        .merge(harness_api::build_harness_api_router(
            supervisor_routes,
            python_base.clone(),
        ))
        .merge(harness_commands::build_harness_commands_router())
        .merge(harness_suggest::build_harness_suggest_router(
            python_base.clone(),
        ))
        .merge(updates::build_updates_router(crate::yahoo_bridge::app_root()))
        .merge(chat::build_chat_router(python_base.clone()));

    if include_aliases {
        if deps.db.is_none() {
            app = app.merge(be_secrets::routes::build_secrets_router(deps.vault.clone()));
        } else {
            app = app.merge(Router::new().route(
                "/api/auth/me",
                get(|| async {
                    Json(json!({
                        "authEnabled": false,
                        "authenticated": true,
                        "mode": "local-desktop",
                    }))
                }),
            ));
        }
    }

    if let Some(db) = deps.db {
        // Fully ported native modules always mount, independent of the legacy
        // partial-alias switch, so the desktop front door can serve them while
        // unported Next routes stay on the fallback server.
        app = app
            .merge(settings_api::build_settings_api_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(setup_full::build_setup_router(db.clone()))
            .merge(alerts::build_alerts_router(db.clone()))
            .merge(alert_routes::build_alert_routes_router(db.clone()))
            .merge(bots::build_bots_router(db.clone()))
            .merge(bots_diag::build_bots_diag_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(charts::build_charts_router(db.clone()))
            .merge(connectors::build_connectors_router(db.clone()))
        .merge(connector_runtime::build_connector_runtime_router(db.clone()))
            .merge(datasets::build_datasets_router(db.clone()))
            .merge(scraper_ops::build_scraper_ops_router(db.clone()))
            .merge(directory::build_directory_router(db.clone()))
            .merge(econ_filings::build_econ_filings_router(db.clone()))
            .merge(global_overview::build_global_overview_router(db.clone()))
            .merge(heatmap::build_heatmap_router(db.clone()))
            .merge(harness_data::build_data_bridge_router(db.clone()))
            .merge(sdk_api::build_sdk_router(db.clone(), python_base.clone()))
            .merge(harness_models::build_harness_models_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(indices::build_indices_router(db.clone()))
        .merge(asset_details::build_asset_details_router(db.clone()))
        .merge(price_history::build_price_history_router(db.clone()))
        .merge(quote::build_quote_router(db.clone()))
        .merge(crypto_alt_data::build_crypto_alt_data_router(db.clone()))
            .merge(harness_chat_models::build_chat_models_router(
                db.clone(),
                python_base.clone(),
                voice_vault.clone(),
            ))
            .merge(investor_events::build_investor_events_router(db.clone()))
            .merge(investor_companies::build_investor_geo_router(db.clone()))
            .merge(investor_health::build_investor_health_router(db.clone()))
            .merge(investor_history::build_investor_history_router(db.clone()))
            .merge(investor_article::build_investor_article_router(db.clone()))
            .merge(investor_situations::build_investor_situations_router(db.clone()))
            .merge(investor_graph::build_investor_graph_router(db.clone()))
            .merge(investor_query::build_investor_query_router(db.clone()))
            .merge(investor_ais::build_investor_ais_router(db.clone()))
            .merge(investor_alerts::build_investor_alerts_router(db.clone()))
            .merge(investor_analogues::build_investor_analogues_router(db.clone()))
            .merge(investor_portfolio::build_investor_portfolio_router(db.clone()))
            .merge(investor_markets::build_investor_markets_router(db.clone()))
            .merge(investor_risk::build_investor_risk_router(db.clone()))
            .merge(investor_state::build_investor_state_router(db.clone()))
            .merge(investor_ingest::build_investor_ingest_router(db.clone()))
            .merge(harness_mcp_diag::build_mcp_diag_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(harness_mcp_secrets::build_mcp_secrets_router(db.clone()))
            .merge(route_probe::build_route_probe_router(db.clone()))
            .merge(scraper_import::build_scraper_import_router(db.clone()))
            .merge(journal::build_journal_router(db.clone()))
            .merge(journal_extra::build_journal_extra_router(db.clone()))
            .merge(journal_broker_preview::build_broker_preview_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(journal_broker_sync::build_broker_sync_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(journal_broker_links::build_journal_broker_links_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(journal_market_intel::build_journal_market_intel_router(
                db.clone(),
            ))
            .merge(journal_reviews::build_journal_reviews_router(db.clone()))
            .merge(journal_analytics::build_journal_analytics_router(db.clone()))
            .merge(journal_trades::build_journal_trades_router(db.clone()))
            .merge(legal::build_legal_router(db.clone()))
            .merge(market_feeds::build_market_feeds_router(db.clone()))
            .merge(llm::build_llm_router(db.clone(), voice_vault.clone()))
            .merge(llm_connections::build_llm_connections_router(db.clone()))
            .merge(llm_test::build_llm_test_router(db.clone()))
            .merge(llm_connect::build_llm_connect_router(db.clone()))
            .merge(news::build_news_router(db.clone()))
        .merge(news_feed::build_news_feed_router(
            db.clone(),
            crate::yahoo_bridge::app_root(),
        ))
        .merge(econ_calendar::build_econ_calendar_router(
            db.clone(),
            crate::yahoo_bridge::app_root(),
        ))
        .merge(regime::build_regime_router(
            db.clone(),
            crate::yahoo_bridge::app_root(),
        ))
        .merge(economics::build_economics_router(db.clone()))
        .merge(web_search::build_search_provider_router(db.clone()))
        .merge(stock_filings::build_stock_filings_router(db.clone()))
        .merge(stock_verification::build_stock_verification_router(db.clone()))
            .merge(stocks::build_stocks_router(db.clone()))
            .merge(stock_intelligence::build_stock_intelligence_router(db.clone()))
            .merge(fundamentals::build_fundamentals_router(db.clone()))
        .merge(news_ingest::build_news_ingest_router(db.clone()))
            .merge(notifications::build_notifications_router(db.clone()))
            .merge(orderflow::build_orderflow_router(db.clone()))
            .merge(orderflow_depth::build_orderflow_depth_router(db.clone()))
            .merge(public_data::build_public_data_router(db.clone(), voice_vault.clone()))
            .merge(provider_keys::build_provider_keys_router(db.clone()))
            .merge(search_global::build_search_global_router(
                db.clone(),
                python_base.clone(),
            ))
            .merge(setup_api::build_setup_api_router(db.clone(), voice_vault.clone()))
            .merge(setup_check::build_setup_check_router(db.clone()))
            .merge(tables::build_tables_router(db.clone()))
            .merge(theme_api::build_theme_router(db.clone(), python_base.clone()))
            .merge(theses::build_theses_router(db.clone()))
            .merge(voice::build_voice_router(
                db.clone(),
                voice_vault.clone(),
                python_base.clone(),
            ))
            .merge(workflows::build_workflows_router(db.clone()))
            .merge(workflow_webhooks::build_workflow_webhooks_router(db.clone()))
            .merge(workflow_generate::build_workflow_generate_router(
                db.clone(),
                python_base.clone(),
                voice_vault,
            ))
            .merge(be_db::routes::build_db_router_with_aliases(db.clone(), false));
        if let Some(service) = model_settings.clone() {
            app = app
                .merge(agent::build_agent_router(db.clone(), service.clone()))
                .merge(agent_api::build_agent_api_router(service.clone()))
                .merge(investor_ai::build_investor_ai_router(db.clone(), service.clone()))
                .merge(harness_chat::build_harness_chat_router_with_supervisor(
                    service.clone(),
                    python_base.clone(),
                    Some(workflow_runtime_supervisor.clone()),
                ))
                .merge(harness_command::build_harness_command_router(service.clone(), python_base.clone()))
                .merge(agent_research::build_agent_research_router(db.clone(), service.clone()))
                .merge(journal_agent::build_journal_agent_router(
                    db.clone(),
                    service.clone(),
                ))
                .merge(workflow_runs::build_workflow_runs_router(
                    db.clone(),
                    python_base.clone(),
                    service.clone(),
                    workflow_runtime_supervisor.clone(),
                ))
                .merge(webhook_delivery::build_webhook_delivery_router(
                    db.clone(),
                    python_base.clone(),
                    service.clone(),
                    workflow_runtime_supervisor.clone(),
                ))
                .merge(workflow_schedules::build_workflow_schedules_router(
                    db.clone(),
                    python_base.clone(),
                    service.clone(),
                    workflow_runtime_supervisor.clone(),
                ))
                .merge(autonomy_api::build_autonomy_router(
                    python_base.clone(),
                    service,
                ));
        }
    }

    if include_aliases {
        if let Some(ws_root) = deps.workspace_root {
            app = app.merge(workspace::build_workspace_router(ws_root));
        }
    }

    if let Some(route) = model_settings_route {
        app = app.merge(route);
    }

    let proxy_cfg = ProxyConfig::new(deps.supervisor.target().base_url.clone())
        .with_operator_token(deps.operator_token)
        .with_fallback(deps.fallback_base_url)
        .with_supervisor(deps.supervisor);

    let proxy_state = ProxyState::new(proxy_cfg);
    let health = build_health_router(proxy_state.clone());
    let fallback = Router::new()
        .fallback(spa_or_proxy_fallback)
        .with_state(FallbackState {
            spa_dir,
            proxy: proxy_state,
            model_settings,
        });
    // ONE request-boundary gate for the whole front door (native routes, health,
    // SPA and proxied Python alike). Without this, DNS rebinding (attacker Host
    // + matching Origin) or a cross-site simple POST reached native Rust routes
    // that never called `guard::mutation_allowed`.
    app.merge(health)
        .merge(fallback)
        .layer(middleware::from_fn(front_door_guard))
}

fn front_door_request_host(headers: &HeaderMap) -> String {
    let trust_proxy = matches!(
        std::env::var("BE_TRUST_PROXY")
            .ok()
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("1" | "true" | "yes" | "on")
    );
    if trust_proxy {
        if let Some(forwarded) = headers
            .get("x-forwarded-host")
            .and_then(|v| v.to_str().ok())
        {
            if let Some(first) = forwarded.split(',').next().map(str::trim) {
                if !first.is_empty() {
                    return first.to_string();
                }
            }
        }
    }
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn hostname_only(raw: &str) -> String {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() {
        return String::new();
    }
    if let Some(rest) = s.strip_prefix('[') {
        return rest
            .split_once(']')
            .map(|(name, _)| name.to_string())
            .unwrap_or_default();
    }
    if s.matches(':').count() == 1 {
        return s.split_once(':').map(|(name, _)| name.to_string()).unwrap_or(s);
    }
    s
}

fn is_loopback_host(raw: &str) -> bool {
    matches!(
        hostname_only(raw).as_str(),
        "127.0.0.1" | "localhost" | "::1" | "blackeclipse"
    )
}

/// A browser `Origin` is acceptable only when it names a loopback host. A
/// non-browser caller has no Origin header and is governed by the Host check.
fn origin_is_loopback(origin: &str) -> bool {
    let origin = origin.trim();
    if origin.is_empty() || origin.eq_ignore_ascii_case("null") {
        return false;
    }
    let Some((scheme, rest)) = origin.split_once("://") else {
        return false;
    };
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https") {
        return false;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    is_loopback_host(authority)
}

/// Global front-door guard:
/// - `Host` (or trusted `X-Forwarded-Host`) must name loopback.
/// - Browser requests marked `Sec-Fetch-Site: cross-site` are refused.
/// - A present `Origin` must be a loopback http(s) origin.
///
/// This closes DNS rebinding and cross-site CSRF for every route in the app,
/// including native Rust handlers that do not call `guard::mutation_allowed`.
async fn front_door_guard(req: Request, next: Next) -> Response {
    let reject = |code: &'static str, message: &'static str| -> Response {
        (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": message, "code": code })),
        )
            .into_response()
    };

    let host = front_door_request_host(req.headers());
    if !is_loopback_host(&host) {
        return reject(
            "HOST_NOT_LOOPBACK",
            "Requests must target the loopback Black Eclipse front door",
        );
    }
    if let Some(site) = req
        .headers()
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
    {
        if site.trim().eq_ignore_ascii_case("cross-site") {
            return reject(
                "CROSS_SITE_BLOCKED",
                "Cross-site requests are not allowed",
            );
        }
    }
    if let Some(origin) = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
    {
        if !origin_is_loopback(origin) {
            return reject(
                "CROSS_ORIGIN_BLOCKED",
                "Cross-origin requests are not allowed",
            );
        }
    }
    next.run(req).await
}

/// Cheap process-identity/liveness endpoint matching `src/app/api/health/route.ts`.
/// The Tauri shell watchdog probes this route every 15 s with a 3 s timeout, so it
/// must never touch the network or the Python sidecar.
fn app_version() -> &'static str {
    static VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    VERSION.get_or_init(|| {
        serde_json::from_str::<serde_json::Value>(include_str!("../../../../package.json"))
            .ok()
            .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(str::to_string))
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
    })
}

async fn health_handler() -> impl IntoResponse {
    let mut resp = Json(json!({
        "ok": true,
        "app": "black-eclipse",
        "version": app_version(),
    }))
    .into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp.headers_mut()
        .insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    resp
}

#[derive(Clone)]
struct FallbackState {
    spa_dir: Option<PathBuf>,
    proxy: ProxyState,
    model_settings: Option<ModelSettingsService>,
}

async fn spa_or_proxy_fallback(State(state): State<FallbackState>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let is_api = path == "/api" || path.starts_with("/api/");

    if !is_api {
        if let Some(spa_dir) = state.spa_dir.as_deref() {
            if let Some(resp) = serve_spa_asset(spa_dir, &path).await {
                return resp;
            }
            return (
                StatusCode::NOT_FOUND,
                axum::Json(json!({ "error": "NOT_FOUND", "path": path })),
            )
                .into_response();
        }
    }

    let req = maybe_inject_model_settings(req, state.model_settings.as_ref()).await;
    forward_request(&state.proxy, req).await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InjectionKind {
    SkillsExecute,
    SkillsEvaluate,
    CodeTask,
    Graph,
    GraphStream,
    RunsRoot,
    Evolution,
    ModelDiscover,
}

fn injection_kind(path: &str) -> Option<InjectionKind> {
    if path.starts_with("/api/skills/") && path.ends_with("/execute") {
        Some(InjectionKind::SkillsExecute)
    } else if path.starts_with("/api/skills/") && path.ends_with("/evaluate") {
        Some(InjectionKind::SkillsEvaluate)
    } else if path == "/api/code/tasks" {
        Some(InjectionKind::CodeTask)
    } else if path == "/api/harness/runs" {
        Some(InjectionKind::RunsRoot)
    } else if path == "/api/graphs/assist/stream" {
        Some(InjectionKind::GraphStream)
    } else if path == "/api/graphs/assist" || path == "/api/graphs/plan" {
        Some(InjectionKind::Graph)
    } else if path.starts_with("/api/harness/model-runtime/providers/")
        && path.ends_with("/discover")
    {
        Some(InjectionKind::ModelDiscover)
    } else if path == "/api/evolution/prompt-lab/sessions"
        || path == "/api/evolution/rsl/tick"
        || (path.starts_with("/api/evolution/candidates/") && path.ends_with("/model-propose"))
    {
        Some(InjectionKind::Evolution)
    } else {
        None
    }
}

#[derive(Debug, serde::Deserialize)]
struct ModelSettingsQuery {
    provider: Option<String>,
    model: Option<String>,
    #[serde(rename = "baseUrl")]
    base_url: Option<String>,
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// GET /api/harness/model-settings — scheduled/turn-time credential resolution
/// for the Python runtime. Never cached; requires the operator token when one
/// is configured, otherwise a loopback caller only.
async fn get_model_settings(
    State(service): State<ModelSettingsService>,
    Query(query): Query<ModelSettingsQuery>,
    headers: HeaderMap,
) -> Response {
    let no_store = |status: StatusCode, body: serde_json::Value| -> Response {
        let mut response = (status, Json(body)).into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store, max-age=0"));
        response
    };
    match callback_secret() {
        Some(secret) => {
            let bearer = headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .map(str::trim)
                .unwrap_or("");
            let direct = headers
                .get("x-harness-operator")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .unwrap_or("");
            if !constant_time_eq(bearer, &secret) && !constant_time_eq(direct, &secret) {
                return no_store(StatusCode::UNAUTHORIZED, json!({ "error": "operator token required" }));
            }
        }
        None => {
            let host = headers
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if !model_settings::is_local_url(&format!("http://{host}")) {
                return no_store(StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }));
            }
        }
    }
    match service
        .model_settings_payload(
            query.provider.as_deref(),
            query.model.as_deref(),
            query.base_url.as_deref(),
        )
        .await
    {
        Ok(payload) => no_store(StatusCode::OK, payload),
        Err(message) => no_store(StatusCode::NOT_FOUND, json!({ "error": message })),
    }
}

fn callback_secret() -> Option<String> {
    for key in ["HARNESS_RUNTIME_OPERATOR_TOKEN", "CRON_SECRET", "HARNESS_AUTH_SECRET"] {
        if let Ok(v) = std::env::var(key) {
            let trimmed = v.trim();
            if !trimmed.is_empty() && trimmed != "change-me-to-a-random-secret" {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn callback_base_url(headers: &axum::http::HeaderMap) -> String {
    if let Ok(explicit) = std::env::var("HARNESS_CALLBACK_URL") {
        if !explicit.trim().is_empty() {
            return explicit.trim().trim_end_matches('/').to_string();
        }
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.trim().is_empty())
        .unwrap_or("127.0.0.1:3100");
    format!("http://{host}")
}

fn has_model_settings(body: &serde_json::Map<String, Value>) -> bool {
    match body.get("modelSettings") {
        Some(Value::Object(map)) => !map.is_empty(),
        Some(Value::Null) | None => false,
        Some(_) => true,
    }
}

/// Reconstruct the request with the front-door-derived `modelSettings` and
/// callback fields injected for the retired wrappers that used to do it in TS.
async fn maybe_inject_model_settings(
    req: Request,
    service: Option<&ModelSettingsService>,
) -> Request {
    let Some(service) = service else {
        return req;
    };
    let path = req.uri().path().to_string();
    let Some(kind) = injection_kind(&path) else {
        return req;
    };
    if !matches!(req.method().as_str(), "POST" | "PUT" | "PATCH") {
        return req;
    }
    // Safety: only inject into routes the proxy forwards to Python.
    if !is_python_route(&path) {
        return req;
    }

    let (mut parts, body) = req.into_parts();
    let bytes = match axum::body::to_bytes(body, 40_000_000).await {
        Ok(b) => b,
        Err(_) => return Request::from_parts(parts, Body::empty()),
    };
    let mut doc: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => return Request::from_parts(parts, Body::from(bytes)),
    };
    let Some(obj) = doc.as_object_mut() else {
        return Request::from_parts(parts, Body::from(bytes));
    };

    if kind == InjectionKind::RunsRoot {
        // The retired Next wrapper accepted a flattened RunInput body and
        // built the Python RunRequest payload (runId, input, agentId,
        // modelSettings, callbacks, and optional background query).
        let model_override = obj
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let provider_override = obj
            .get("modelProvider")
            .or_else(|| obj.get("provider"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "auto");
        let settings = service
            .resolve(model_override, false, provider_override)
            .await;
        let mut input = serde_json::Map::new();
        for key in [
            "query", "ticker", "market", "context", "history", "documents", "images",
        ] {
            if let Some(value) = obj.get(key) {
                input.insert(key.to_string(), value.clone());
            }
        }
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let run_id = obj
            .get("runId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("run_{nanos:x}"));
        let agent_id = obj
            .get("agentId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("eclipse-agent");
        let background = obj.get("background").and_then(Value::as_bool) == Some(true);
        let mut payload = serde_json::Map::new();
        payload.insert("runId".into(), json!(run_id));
        payload.insert("input".into(), Value::Object(input));
        payload.insert("agentId".into(), json!(agent_id));
        payload.insert("modelSettings".into(), settings);
        payload.insert("callbackBaseUrl".into(), json!(callback_base_url(&parts.headers)));
        if let Some(token) = callback_secret() {
            payload.insert("callbackToken".into(), json!(token));
        }
        // Forward the optional RunRequest controls the SPA sends on the
        // flattened body. Dropping approvalMode here turned every operator
        // approval card into a non-blocking "ask again later" card whose
        // approve button could never resume the run (bot_create looped).
        for key in [
            "sessionId", "profileId", "projectId", "conversationId", "workflowId",
            "workspaceRootId", "workspace", "autonomy", "permission",
            "analysisEnabled", "command", "approvalMode", "direct", "allowedTools",
            "maxSteps", "runTimeoutMs", "bundleId", "parentRunId", "resumeFrom",
            "liveSurface", "settingsRevision",
        ] {
            if let Some(value) = obj.get(key) {
                if !value.is_null() {
                    payload.insert(key.to_string(), value.clone());
                }
            }
        }
        if background {
            let path = parts.uri.path().to_string();
            if let Ok(uri) = format!("{path}?background=true").parse() {
                parts.uri = uri;
            }
        }
        let out = serde_json::to_vec(&Value::Object(payload)).unwrap_or_else(|_| bytes.to_vec());
        return Request::from_parts(parts, Body::from(out));
    }

    if kind == InjectionKind::ModelDiscover {
        let provider_id = path
            .strip_prefix("/api/harness/model-runtime/providers/")
            .and_then(|rest| rest.strip_suffix("/discover"))
            .map(str::trim)
            .filter(|p| !p.is_empty());
        let has_key = obj
            .get("apiKey")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_key {
            let settings = service.resolve(None, false, provider_id).await;
            if let Some(key) = settings
                .get("apiKey")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty() && *s != "local")
            {
                obj.insert("apiKey".into(), json!(key));
            }
            for k in ["apiKeyHeader", "apiKeyPrefix", "extraHeaders"] {
                if !obj.contains_key(k) {
                    if let Some(v) = settings.get(k).filter(|v| !v.is_null()) {
                        obj.insert(k.to_string(), v.clone());
                    }
                }
            }
        }
        let out = serde_json::to_vec(&doc).unwrap_or_else(|_| bytes.to_vec());
        return Request::from_parts(parts, Body::from(out));
    }

    let (model_override, provider_override) = if kind == InjectionKind::GraphStream {
        let model = obj.get("model").and_then(Value::as_object);
        let provider = model
            .and_then(|m| m.get("provider"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|p| !p.is_empty() && *p != "auto")
            .map(str::to_string);
        let model_id = model
            .and_then(|m| m.get("model"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .map(str::to_string);
        (model_id, provider)
    } else {
        (None, None)
    };
    let settings = service
        .resolve(
            model_override.as_deref(),
            kind == InjectionKind::CodeTask,
            provider_override.as_deref(),
        )
        .await;

    let callback_kind = matches!(kind, InjectionKind::SkillsExecute | InjectionKind::CodeTask);
    match kind {
        InjectionKind::SkillsExecute | InjectionKind::SkillsEvaluate | InjectionKind::Graph => {
            obj.insert("modelSettings".into(), settings);
        }
        InjectionKind::GraphStream => {
            obj.insert("modelSettings".into(), settings);
        }
        InjectionKind::Evolution => {
            if !has_model_settings(obj) {
                obj.insert("modelSettings".into(), settings);
            }
        }
        InjectionKind::CodeTask => {
            if !has_model_settings(obj) {
                obj.insert("modelSettings".into(), settings);
            }
            if obj.get("budgetProfile").map(Value::is_null).unwrap_or(true) {
                obj.insert("budgetProfile".into(), json!("standard"));
            }
            let has_permission = obj
                .get("permission")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if obj.get("autonomy").map(Value::is_null).unwrap_or(true) && !has_permission {
                obj.insert("autonomy".into(), json!("plan_only"));
            }
            if obj.get("direct").map(Value::is_null).unwrap_or(true) {
                obj.insert("direct".into(), json!(false));
            }
        }
        InjectionKind::RunsRoot | InjectionKind::ModelDiscover => {}
    }
    if callback_kind {
        if obj
            .get("callbackBaseUrl")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        {
            obj.insert(
                "callbackBaseUrl".into(),
                json!(callback_base_url(&parts.headers)),
            );
        }
        if obj
            .get("callbackToken")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        {
            if let Some(token) = callback_secret() {
                obj.insert("callbackToken".into(), json!(token));
            }
        }
    }

    let out = serde_json::to_vec(&doc).unwrap_or_else(|_| bytes.to_vec());
    Request::from_parts(parts, Body::from(out))
}

async fn serve_spa_asset(spa_dir: &Path, request_path: &str) -> Option<Response> {
    let clean = request_path.trim_start_matches('/');
    if !clean.is_empty() {
        let rel = Path::new(clean);
        // Reject traversal segments or rooted paths.
        if rel
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
        {
            return None;
        }
        let candidate = spa_dir.join(rel);
        if candidate.is_file() {
            let bytes = tokio::fs::read(&candidate).await.ok()?;
            let mut resp = bytes_response(bytes, content_type_for(&candidate));
            // Hashed Vite assets under /assets/ are content-addressed and immutable.
            if clean.starts_with("assets/") {
                resp.headers_mut().insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=31536000, immutable"),
                );
            }
            return Some(resp);
        }
        // Unknown asset with an explicit file extension stays a 404 (not index.html).
        if rel.extension().is_some() {
            return None;
        }
    }

    let index = spa_dir.join("index.html");
    let bytes = tokio::fs::read(&index).await.ok()?;
    Some(bytes_response(bytes, "text/html; charset=utf-8"))
}

fn bytes_response(bytes: Vec<u8>, content_type: &'static str) -> Response {
    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    resp
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Json;
    use be_core::HarnessTarget;
    use be_secrets::MemorySecretStore;
    use be_supervisor::SupervisorConfig;
    use std::sync::Arc;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn unified_server_handles_secrets_spa_and_python_proxy() {
        // Mock Python upstream.
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new()
            .route("/health/live", get(|| async { Json(json!({ "status": "ok" })) }))
            .route(
                "/security/ping",
                get(|| async { Json(json!({ "from": "python-sidecar" })) }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        // Temporary SPA directory with index.html.
        let spa_dir = std::env::temp_dir().join(format!("be-server-spa-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&spa_dir);
        std::fs::create_dir_all(&spa_dir).unwrap();
        std::fs::write(spa_dir.join("index.html"), "<html><body>BlackEclipse SPA</body></html>")
            .unwrap();

        let target = HarnessTarget::from_explicit_url(&format!("http://{py_addr}")).unwrap();
        let supervisor = PythonSupervisor::new(SupervisorConfig::probe_only(target));
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));

        let app = build_app(ServerDeps {
            db: None,
            vault,
            supervisor,
            operator_token: None,
            fallback_base_url: None,
            spa_dir: Some(spa_dir.clone()),
            workspace_root: None,
        });

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        // 1. /health reports Rust + Python status.
        let health = client
            .get(format!("{base}/health"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(health["rust"], "ok");
        assert_eq!(health["python"]["state"], "healthy");

        // 1b. Native Rust /api/health matches the Next liveness contract so the
        // desktop shell watchdog works with the Rust front door.
        let health_api = client
            .get(format!("{base}/api/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(health_api.status(), StatusCode::OK);
        assert_eq!(
            health_api.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let health_api = health_api.json::<serde_json::Value>().await.unwrap();
        assert_eq!(health_api["ok"], true);
        assert_eq!(health_api["app"], "black-eclipse");
        assert!(!health_api["version"].as_str().unwrap_or("").is_empty());

        // 2. Native Rust /api/auth/me works.
        let me = client
            .get(format!("{base}/api/auth/me"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(me["mode"], "local-desktop");

        // 3. Python route strips `/api` and proxies cleanly to FastAPI.
        let py = client
            .get(format!("{base}/api/security/ping"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(py["from"], "python-sidecar");

        // 4. SPA serves index.html.
        let spa = client
            .get(format!("{base}/"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(spa.contains("BlackEclipse SPA"));

        // 5. Path traversal attempt is blocked.
        let trav = client
            .get(format!("{base}/../Cargo.toml"))
            .send()
            .await
            .unwrap();
        assert_eq!(trav.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&spa_dir);
    }

    #[tokio::test]
    async fn injects_model_settings_for_retired_wrappers() {
        use be_secrets::{MemorySecretStore, SecretStore};
        use std::sync::Arc;

        let path = std::env::temp_dir().join(format!("be-server-inject-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(db.pool())
            .await
            .unwrap();
        db.set_config(
            "llm_config",
            &json!({
                "provider": "opencode-go",
                "baseUrl": "https://opencode.ai/inference/go/openai/v1",
                "model": "deepseek-v4.1-flash"
            })
            .to_string(),
        )
        .await
        .unwrap();
        let store = Arc::new(MemorySecretStore::new());
        store.set("OPENCODE_GO_API_KEY", "sk-inject-test").unwrap();
        let service = ModelSettingsService::new(db.clone(), SecretVault::new(store));

        // skills/[id]/execute: modelSettings + callback fields.
        let req = Request::builder()
            .method("POST")
            .uri("/api/skills/demo/execute")
            .header("host", "127.0.0.1:3100")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"skillId":"demo"}"#))
            .unwrap();
        let out = maybe_inject_model_settings(req, Some(&service)).await;
        let bytes = axum::body::to_bytes(out.into_body(), 1_000_000).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["modelSettings"]["provider"], "opencode-go");
        assert_eq!(body["modelSettings"]["apiKey"], "sk-inject-test");
        assert_eq!(body["callbackBaseUrl"], "http://127.0.0.1:3100");

        // code/tasks: model settings for the coding role plus wrapper defaults.
        let req = Request::builder()
            .method("POST")
            .uri("/api/code/tasks")
            .header("host", "127.0.0.1:3100")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"query":"build it"}"#))
            .unwrap();
        let out = maybe_inject_model_settings(req, Some(&service)).await;
        let bytes = axum::body::to_bytes(out.into_body(), 1_000_000).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["modelSettings"]["provider"], "opencode-go");
        assert_eq!(body["budgetProfile"], "standard");
        assert_eq!(body["autonomy"], "plan_only");
        assert_eq!(body["direct"], false);
        assert_eq!(body["callbackBaseUrl"], "http://127.0.0.1:3100");

        // graphs/plan: modelSettings only.
        let req = Request::builder()
            .method("POST")
            .uri("/api/graphs/plan")
            .header("host", "127.0.0.1:3100")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"objective":"research AAPL"}"#))
            .unwrap();
        let out = maybe_inject_model_settings(req, Some(&service)).await;
        let bytes = axum::body::to_bytes(out.into_body(), 1_000_000).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["modelSettings"]["model"], "deepseek-v4.1-flash");
        assert!(body.get("callbackBaseUrl").is_none());

        // harness/runs root: flattened Next body becomes a Python RunRequest.
        let req = Request::builder()
            .method("POST")
            .uri("/api/harness/runs")
            .header("host", "127.0.0.1:3100")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"query":"analyze AAPL","ticker":"AAPL","agentId":"journal-agent","approvalMode":"ask","sessionId":"sess_1","background":true}"#,
            ))
            .unwrap();
        let out = maybe_inject_model_settings(req, Some(&service)).await;
        assert_eq!(out.uri().query(), Some("background=true"));
        let bytes = axum::body::to_bytes(out.into_body(), 1_000_000).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["input"]["query"], "analyze AAPL");
        assert_eq!(body["input"]["ticker"], "AAPL");
        assert_eq!(body["agentId"], "journal-agent");
        assert_eq!(body["approvalMode"], "ask");
        assert_eq!(body["sessionId"], "sess_1");
        assert_eq!(body["modelSettings"]["provider"], "opencode-go");
        assert!(body["runId"].as_str().unwrap().starts_with("run_"));
        assert_eq!(body["callbackBaseUrl"], "http://127.0.0.1:3100");

        drop(service);
        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[tokio::test]
    async fn front_door_guard_blocks_dns_rebinding_and_cross_site_requests() {
        let target = HarnessTarget::local("127.0.0.1", 1);
        let supervisor = PythonSupervisor::new(SupervisorConfig::probe_only(target));
        let vault = SecretVault::new(Arc::new(MemorySecretStore::new()));
        let app = build_app(ServerDeps {
            db: None,
            vault,
            supervisor,
            operator_token: None,
            fallback_base_url: None,
            spa_dir: None,
            workspace_root: None,
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        // Normal loopback caller is unaffected.
        let ok = client.get(format!("{base}/api/health")).send().await.unwrap();
        assert_eq!(ok.status(), StatusCode::OK);

        // DNS rebinding: attacker Host (and matching Origin) is refused even
        // for a route that has no per-handler guard.
        let rebound = client
            .get(format!("{base}/api/health"))
            .header("host", "evil.example:3100")
            .send()
            .await
            .unwrap();
        assert_eq!(rebound.status(), StatusCode::FORBIDDEN);

        // Cross-site browser POST with text/plain body (a CORS "simple"
        // request) is refused before it reaches any native handler.
        let csrf = client
            .post(format!("{base}/api/journal/accounts"))
            .header("origin", "https://evil.example")
            .header("sec-fetch-site", "cross-site")
            .header("content-type", "text/plain")
            .body(r#"{"name":"attacker"}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(csrf.status(), StatusCode::FORBIDDEN);

        // A non-loopback Origin is refused even without Sec-Fetch-Site.
        let cross_origin = client
            .post(format!("{base}/api/journal/accounts"))
            .header("host", format!("127.0.0.1:{}", addr.port()))
            .header("origin", "https://evil.example")
            .header("content-type", "text/plain")
            .body(r#"{"name":"attacker"}"#)
            .send()
            .await
            .unwrap();
        assert_eq!(cross_origin.status(), StatusCode::FORBIDDEN);

        // A same-origin loopback POST from the app is allowed past the gate
        // (here it reaches routing/proxy and fails later, not with our 403).
        let allowed = client
            .post(format!("{base}/api/journal/accounts"))
            .header("origin", format!("http://127.0.0.1:{}", addr.port()))
            .header("content-type", "text/plain")
            .body(r#"{"name":"local"}"#)
            .send()
            .await
            .unwrap();
        assert_ne!(allowed.status(), StatusCode::FORBIDDEN);
    }
}
