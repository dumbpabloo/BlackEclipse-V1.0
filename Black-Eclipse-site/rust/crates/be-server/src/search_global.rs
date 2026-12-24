//! Native `GET /api/search/global` — aggregates journal, news, research and
//! saved-page rows into compact search entities.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};

use crate::guard;

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct SearchGlobalState {
    db: JddsDb,
    python_base: String,
}

pub fn build_search_global_router(db: JddsDb, python_base: impl Into<String>) -> Router {
    Router::new()
        .route("/api/search/global", get(get_global))
        .with_state(SearchGlobalState {
            db,
            python_base: python_base.into(),
        })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    let nanos = now_ms() as u128 * 1_000_000;
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}{:x}{:x}", (nanos & 0xffff_ffff_ffff) as u64, seq & 0xfff)
}

async fn guest_profile(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    if let Some(row) = sqlx::query(
        "SELECT id FROM JournalProfile WHERE userId IS NULL ORDER BY createdAt ASC LIMIT 1",
    )
    .fetch_optional(pool)
    .await?
    {
        return Ok(row.get::<String, _>("id"));
    }
    let id = new_id("jprof");
    let now = format!("{}", now_ms());
    sqlx::query(
        r#"INSERT INTO JournalProfile
             (id, userId, name, currency, riskPerTrade, accountSize, createdAt, updatedAt)
           VALUES (?1, NULL, 'Trader', 'USD', 0.01, 10000, ?2, ?2)"#,
    )
    .bind(&id)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(id)
}

fn date_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    // Handles ISO timestamps with either T or space; date-only passes through.
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 10 && bytes[4] == b'-' && bytes[7] == b'-' {
        trimmed[..10].to_string()
    } else {
        trimmed.chars().take(10).collect()
    }
}

fn is_dashboard_mirror_path(path: Option<&str>) -> bool {
    path.unwrap_or("")
        .trim()
        .to_lowercase()
        .starts_with("/dashboard/")
}

fn encode_uri_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

async fn journal_entities(pool: &SqlitePool, profile_id: &str, entities: &mut Vec<Value>) {
    let strategies = sqlx::query(
        "SELECT id, name FROM Strategy WHERE profileId = ?1 ORDER BY createdAt ASC",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for row in strategies {
        let id: String = row.get("id");
        let name: String = row.get("name");
        entities.push(json!({
            "id": format!("strategy-{id}"),
            "kind": "user",
            "title": name,
            "keywords": ["strategy", "playbook", name.to_lowercase()],
            "icon": "book",
            "tab": "journal",
            "params": {"strategy": id},
            "subtitle": "Strategy · Journal",
        }));
    }
    let setups = sqlx::query(
        "SELECT id, name FROM Setup WHERE profileId = ?1 ORDER BY name ASC",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for row in setups {
        let id: String = row.get("id");
        let name: String = row.get("name");
        entities.push(json!({
            "id": format!("setup-{id}"),
            "kind": "user",
            "title": name,
            "keywords": ["setup", name.to_lowercase()],
            "icon": "book",
            "tab": "journal",
            "params": {"setup": id},
            "subtitle": "Setup · Journal",
        }));
    }
    let tags = sqlx::query(
        "SELECT id, name FROM Tag WHERE profileId = ?1 ORDER BY name ASC",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for row in tags {
        let id: String = row.get("id");
        let name: String = row.get("name");
        entities.push(json!({
            "id": format!("tag-{id}"),
            "kind": "user",
            "title": name,
            "keywords": ["tag", name.to_lowercase()],
            "icon": "book",
            "tab": "journal",
            "params": {"tag": name},
            "subtitle": "Tag · Journal",
        }));
    }
}

async fn trade_entities(pool: &SqlitePool, profile_id: &str, entities: &mut Vec<Value>) {
    let rows = sqlx::query(
        "SELECT id, symbol, notes, direction, entryTime FROM Trade WHERE profileId = ?1 ORDER BY entryTime DESC LIMIT 200",
    )
    .bind(profile_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for row in rows {
        let id: String = row.get("id");
        let symbol: String = row.get("symbol");
        let direction: String = row.get("direction");
        let notes: Option<String> = row.get("notes");
        let entry_time: String = row.get("entryTime");
        entities.push(json!({
            "id": format!("trade-{id}"),
            "kind": "user",
            "title": format!("{symbol} · {direction}"),
            "keywords": ["trade", symbol.to_lowercase(), notes.unwrap_or_default().to_lowercase()],
            "icon": "chart",
            "tab": "journal",
            "params": {"trade": id},
            "subtitle": format!("Trade · {}", date_prefix(&entry_time)),
        }));
    }
}

async fn news_entities(pool: &SqlitePool, entities: &mut Vec<Value>) {
    let rows = sqlx::query(
        "SELECT id, headline, ticker, timestamp FROM NewsItem ORDER BY timestamp DESC LIMIT 100",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for row in rows {
        let id: String = row.get("id");
        let headline: String = row.get("headline");
        let ticker: Option<String> = row.get("ticker");
        let timestamp: String = row.get("timestamp");
        entities.push(json!({
            "id": format!("news-{id}"),
            "kind": "doc",
            "title": headline,
            "keywords": ["news", ticker.unwrap_or_default().to_lowercase(), headline.to_lowercase()],
            "icon": "news",
            "tab": "news",
            "subtitle": format!("News · {}", date_prefix(&timestamp)),
        }));
    }
}

async fn page_entities(base: &str, entities: &mut Vec<Value>) {
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
    else {
        return;
    };
    let mut req = client.get(format!("{}/sdk/pages", base.trim_end_matches('/')));
    if let Some(token) = guard::operator_token() {
        req = req.header("x-harness-operator", token);
    }
    let Ok(resp) = req.send().await else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(data) = resp.json::<Value>().await else {
        return;
    };
    let Some(blueprints) = data.get("blueprints").and_then(Value::as_array) else {
        return;
    };
    for b in blueprints {
        let id = b.get("id").and_then(Value::as_str).unwrap_or("");
        let title = b.get("title").and_then(Value::as_str).unwrap_or("");
        let path = b.get("path").and_then(Value::as_str);
        if id.is_empty() || title.is_empty() || is_dashboard_mirror_path(path) {
            continue;
        }
        entities.push(json!({
            "id": format!("page-blueprint-{id}"),
            "kind": "user",
            "title": title,
            "keywords": ["page", "saved page", title.to_lowercase()],
            "icon": "pages",
            "tab": "pages",
            "params": {"page": id},
            "deepLink": format!("/?tab=pages&page={}", encode_uri_component(id)),
            "subtitle": "Saved page",
        }));
    }
}

async fn report_entities(pool: &SqlitePool, entities: &mut Vec<Value>) {
    let rows = sqlx::query(
        "SELECT id, query, ticker, status, createdAt FROM ResearchReport ORDER BY createdAt DESC LIMIT 50",
    )
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    for row in rows {
        let id: String = row.get("id");
        let query: String = row.get("query");
        let ticker: Option<String> = row.get("ticker");
        let status: String = row.get("status");
        entities.push(json!({
            "id": format!("report-{id}"),
            "kind": "report",
            "title": query,
            "keywords": ["report", "research", ticker.unwrap_or_default().to_lowercase(), query.to_lowercase()],
            "icon": "bot",
            "tab": "chat",
            "params": {"report": id},
            "subtitle": format!("Research · {status}"),
        }));
    }
}

async fn get_global(State(state): State<SearchGlobalState>) -> Response {
    let pool = state.db.pool();
    let mut entities = Vec::new();
    let profile = guest_profile(pool).await.ok();
    if let Some(profile_id) = profile.as_deref() {
        journal_entities(pool, profile_id, &mut entities).await;
        trade_entities(pool, profile_id, &mut entities).await;
    }
    news_entities(pool, &mut entities).await;
    page_entities(&state.python_base, &mut entities).await;
    report_entities(pool, &mut entities).await;
    Json(json!({"entities": entities})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn aggregates_all_search_sources() {
        let py_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let py_addr = py_listener.local_addr().unwrap();
        let py_app = Router::new().route(
            "/sdk/pages",
            get(|| async {
                Json(json!({"blueprints": [
                    {"id": "bp1", "title": "My Page", "path": "/pages/bp1"},
                    {"id": "bp2", "title": "Dash", "path": "/dashboard/dash-x"}
                ]}))
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(py_listener, py_app).await;
        });

        let path = std::env::temp_dir().join(format!(
            "be-search-global-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE JournalProfile (id TEXT PRIMARY KEY, userId TEXT, name TEXT, currency TEXT, riskPerTrade REAL, accountSize REAL, createdAt DATETIME, updatedAt DATETIME)",
            "CREATE TABLE Strategy (id TEXT PRIMARY KEY, profileId TEXT, name TEXT, createdAt DATETIME)",
            "CREATE TABLE Setup (id TEXT PRIMARY KEY, profileId TEXT, name TEXT, createdAt DATETIME)",
            "CREATE TABLE Tag (id TEXT PRIMARY KEY, profileId TEXT, name TEXT, createdAt DATETIME)",
            "CREATE TABLE Trade (id TEXT PRIMARY KEY, profileId TEXT, symbol TEXT, notes TEXT, direction TEXT, entryTime DATETIME)",
            "CREATE TABLE NewsItem (id TEXT PRIMARY KEY, headline TEXT, ticker TEXT, timestamp DATETIME)",
            "CREATE TABLE ResearchReport (id TEXT PRIMARY KEY, query TEXT, ticker TEXT, status TEXT, createdAt DATETIME)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO JournalProfile VALUES ('p1', NULL, 'Trader', 'USD', 0.01, 10000, 't', 't')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Strategy (id, profileId, name, createdAt) VALUES ('s1','p1','Breakout','t')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Setup (id, profileId, name, createdAt) VALUES ('st1','p1','FVG','t')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Tag (id, profileId, name, createdAt) VALUES ('tg1','p1','news','t')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO Trade (id, profileId, symbol, notes, direction, entryTime) VALUES ('tr1','p1','AAPL','breakout','LONG','2026-01-02T10:00:00.000+00:00')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO NewsItem (id, headline, ticker, timestamp) VALUES ('n1','Fed holds','','2026-01-03T10:00:00.000+00:00')")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO ResearchReport (id, query, ticker, status, createdAt) VALUES ('r1','AAPL outlook','AAPL','completed','2026-01-04T10:00:00.000+00:00')")
            .execute(db.pool())
            .await
            .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_search_global_router(db.clone(), format!("http://{py_addr}"));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/search/global"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let entities = body["entities"].as_array().unwrap();
        let ids: Vec<&str> = entities.iter().filter_map(|e| e["id"].as_str()).collect();
        assert!(ids.contains(&"strategy-s1"));
        assert!(ids.contains(&"setup-st1"));
        assert!(ids.contains(&"tag-tg1"));
        assert!(ids.contains(&"trade-tr1"));
        assert!(ids.contains(&"news-n1"));
        assert!(ids.contains(&"page-blueprint-bp1"));
        assert!(!ids.contains(&"page-blueprint-bp2"));
        assert!(ids.contains(&"report-r1"));
        let trade = entities.iter().find(|e| e["id"] == "trade-tr1").unwrap();
        assert_eq!(trade["subtitle"], "Trade · 2026-01-02");
        let page = entities.iter().find(|e| e["id"] == "page-blueprint-bp1").unwrap();
        assert_eq!(page["deepLink"], "/?tab=pages&page=bp1");

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
