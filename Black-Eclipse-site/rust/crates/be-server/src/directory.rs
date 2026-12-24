//! Native directory/index routes backed by JDDS:
//! - `GET /api/search/index` — compact versioned universe snapshot for the
//!   client search index.
//! - `GET /api/markets` — markets with active asset and priced-asset counts.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Value};
use sqlx::Row;

const INDEX_VERSION: &str = "2.0.0";
const MAX_ASSETS: i64 = 120_000;

#[derive(Clone)]
struct DirectoryState {
    db: JddsDb,
}

pub fn build_directory_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/search/index", get(search_index))
        .route("/api/markets", get(list_markets))
        .with_state(DirectoryState { db })
}

fn asset_class_of(market_id: &str, security_type: Option<&str>) -> &'static str {
    if market_id == "CRYPTO" {
        return "crypto";
    }
    let lower = security_type.unwrap_or("").to_lowercase();
    if lower.contains("etf") || lower.contains("mutual") {
        "etf"
    } else {
        "equity"
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn search_index(State(state): State<DirectoryState>) -> Response {
    let rows = sqlx::query(
        r#"SELECT a.symbol, a.name, a.marketId, a.securityType, p.marketCap
           FROM Asset a
           LEFT JOIN Price p ON p.assetId = a.id
           WHERE a.isActive = 1
           ORDER BY p.marketCap DESC
           LIMIT ?1"#,
    )
    .bind(MAX_ASSETS)
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let mut symbols = Vec::new();
            let mut names = Vec::new();
            let mut markets = Vec::new();
            let mut classes = Vec::new();
            for row in rows {
                let symbol_raw: String = row.get("symbol");
                let name_raw: String = row.get("name");
                let sym = symbol_raw.trim().to_uppercase();
                let name = name_raw.trim().to_string();
                if sym.is_empty() || name.is_empty() {
                    continue;
                }
                let market_id: String = row.get("marketId");
                let security_type: Option<String> = row.get("securityType");
                let class = asset_class_of(&market_id, security_type.as_deref());
                symbols.push(sym);
                names.push(name);
                markets.push(market_id);
                classes.push(class);
            }
            Json(json!({
                "version": INDEX_VERSION,
                "count": symbols.len(),
                "builtAt": now_ms(),
                "symbols": symbols,
                "names": names,
                "markets": markets,
                "classes": classes,
            }))
            .into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "version": INDEX_VERSION,
                "count": 0,
                "builtAt": 0,
                "symbols": [],
                "names": [],
                "markets": [],
                "classes": [],
            })),
        )
            .into_response(),
    }
}

async fn list_markets(State(state): State<DirectoryState>) -> Response {
    let rows = sqlx::query(
        r#"SELECT m.id, m.country, m.exchange, m.timezone, m.isCrypto, m.enabled,
                  (SELECT COUNT(*) FROM Asset a WHERE a.marketId = m.id) AS assetCount,
                  (SELECT COUNT(*) FROM Asset a JOIN Price p ON p.assetId = a.id
                   WHERE a.marketId = m.id) AS pricedCount
           FROM Market m
           ORDER BY m.country ASC"#,
    )
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let markets: Vec<Value> = rows
                .iter()
                .map(|row| {
                    json!({
                        "id": row.get::<String, _>("id"),
                        "country": row.get::<String, _>("country"),
                        "exchange": row.get::<String, _>("exchange"),
                        "timezone": row.get::<Option<String>, _>("timezone"),
                        "isCrypto": row.get::<i64, _>("isCrypto") != 0,
                        "enabled": row.get::<i64, _>("enabled") != 0,
                        "assetCount": row.get::<i64, _>("assetCount"),
                        "pricedCount": row.get::<i64, _>("pricedCount"),
                    })
                })
                .collect();
            Json(json!({ "markets": markets })).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to load markets" })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn search_index_and_markets_use_real_counts() {
        let path = std::env::temp_dir().join(format!(
            "be-directory-test-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE Market (id TEXT PRIMARY KEY, country TEXT NOT NULL,
                exchange TEXT NOT NULL, timezone TEXT, openHour INTEGER NOT NULL DEFAULT 0,
                closeHour INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
                isCrypto INTEGER NOT NULL DEFAULT 0, createdAt DATETIME)"#,
            r#"CREATE TABLE Asset (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, name TEXT NOT NULL,
                marketId TEXT NOT NULL, securityType TEXT, isActive INTEGER NOT NULL DEFAULT 1)"#,
            r#"CREATE TABLE Price (assetId TEXT PRIMARY KEY, price REAL NOT NULL,
                changePct REAL NOT NULL, marketCap REAL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO Market (id, country, exchange, timezone, isCrypto) VALUES ('US','US','NASDAQ','America/New_York',0),('CRYPTO','CRYPTO','CRYPTO','UTC',1)")
            .execute(db.pool()).await.unwrap();
        for (id, sym, name, market, sec, active) in [
            ("a1", "aapl", "Apple", "US", Some("Common Stock"), 1),
            ("a2", "spy", "SPDR", "US", Some("ETF"), 1),
            ("a3", "old", "Old Co", "US", Some("Common Stock"), 0),
            ("a4", "btc", "Bitcoin", "CRYPTO", None, 1),
        ] {
            sqlx::query("INSERT INTO Asset (id, symbol, name, marketId, securityType, isActive) VALUES (?1,?2,?3,?4,?5,?6)")
                .bind(id).bind(sym).bind(name).bind(market).bind(sec).bind(active)
                .execute(db.pool()).await.unwrap();
        }
        sqlx::query("INSERT INTO Price (assetId, price, changePct, marketCap) VALUES ('a1', 200, 1.5, 3000000000000),('a4', 50000, -2, 1000000000000)")
            .execute(db.pool()).await.unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_directory_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let index: Value = client
            .get(format!("{base}/api/search/index"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(index["version"], "2.0.0");
        assert_eq!(index["count"], 3);
        assert_eq!(index["symbols"][0], "AAPL");
        assert_eq!(index["classes"][0], "equity");
        assert_eq!(index["classes"][1], "crypto");
        assert_eq!(index["classes"][2], "etf");

        let markets: Value = client
            .get(format!("{base}/api/markets"))
            .send().await.unwrap().json().await.unwrap();
        assert_eq!(markets["markets"].as_array().unwrap().len(), 2);
        assert_eq!(markets["markets"][0]["id"], "CRYPTO");
        assert_eq!(markets["markets"][0]["assetCount"], 1);
        assert_eq!(markets["markets"][0]["pricedCount"], 1);
        assert_eq!(markets["markets"][1]["assetCount"], 3);
        assert_eq!(markets["markets"][1]["pricedCount"], 1);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
