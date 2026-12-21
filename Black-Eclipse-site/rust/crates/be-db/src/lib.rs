//! Async SQLite (SQLx) database layer for JDdS (`jdds.db`).
//!
//! Ownership & compatibility invariants:
//! - `jdds.db` is owned exclusively by Rust (migrated from Prisma). Python
//!   (`agent-memory.db`, `eclipse-memory.db`) never writes to `jdds.db`.
//! - Opens existing Prisma-created SQLite files directly with WAL mode,
//!   `busy_timeout = 5000ms`, and `foreign_keys = ON`.
//! - Never fabricates financial data — missing rows return `Ok(None)`.

pub mod routes;

use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{FromRow, SqlitePool};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DbError {
    #[error("database error: {0}")]
    Sqlx(#[from] sqlx::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MarketRow {
    pub id: String,
    pub country: String,
    pub exchange: String,
    pub timezone: String,
    #[sqlx(rename = "openHour")]
    pub open_hour: i64,
    #[sqlx(rename = "closeHour")]
    pub close_hour: i64,
    pub enabled: bool,
    #[sqlx(rename = "isCrypto")]
    pub is_crypto: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct QuoteRow {
    pub symbol: String,
    pub name: String,
    #[sqlx(rename = "marketId")]
    pub market_id: String,
    pub sector: Option<String>,
    pub price: f64,
    #[sqlx(rename = "changePct")]
    pub change_pct: f64,
    #[sqlx(rename = "marketCap")]
    pub market_cap: Option<f64>,
    pub volume: Option<f64>,
    #[sqlx(rename = "peRatio")]
    pub pe_ratio: Option<f64>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct IndexQuoteRow {
    pub id: String,
    #[sqlx(rename = "marketId")]
    pub market_id: String,
    pub symbol: String,
    pub name: String,
    pub price: f64,
    pub change: f64,
    #[sqlx(rename = "changePct")]
    pub change_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthStats {
    pub markets: i64,
    pub assets: i64,
    pub prices: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct NewsRow {
    pub id: String,
    pub source: String,
    pub ticker: Option<String>,
    pub headline: String,
    pub summary: Option<String>,
    pub sentiment: String,
    pub url: Option<String>,
    pub category: Option<String>,
    pub region: Option<String>,
    pub tier: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PriceAlertRow {
    pub id: String,
    pub name: String,
    pub symbols: String,
    pub market: String,
    pub universe: String,
    pub logic: String,
    pub timeframe: String,
    pub active: bool,
    pub status: String,
}

#[derive(Debug, Clone, Default)]
pub struct StockQuery {
    pub market_id: Option<String>,
    pub sector: Option<String>,
    pub search: Option<String>,
    pub sort: Option<String>,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockPage {
    pub total: i64,
    pub stocks: Vec<QuoteRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TradingAccountRow {
    pub id: String,
    #[sqlx(rename = "profileId")]
    pub profile_id: String,
    pub name: String,
    pub broker: Option<String>,
    pub currency: String,
    #[sqlx(rename = "initialBalance")]
    pub initial_balance: f64,
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct StrategyRow {
    pub id: String,
    #[sqlx(rename = "profileId")]
    pub profile_id: String,
    pub name: String,
    pub description: Option<String>,
    pub markets: String,
    pub confirmation: Option<String>,
    pub entry: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TradeRow {
    pub id: String,
    #[sqlx(rename = "profileId")]
    pub profile_id: String,
    #[sqlx(rename = "accountId")]
    pub account_id: Option<String>,
    #[sqlx(rename = "strategyId")]
    pub strategy_id: Option<String>,
    pub symbol: String,
    pub direction: String,
    pub entry: f64,
    pub exit: Option<f64>,
    #[sqlx(rename = "stopLoss")]
    pub stop_loss: Option<f64>,
    #[sqlx(rename = "takeProfit")]
    pub take_profit: Option<f64>,
    pub quantity: f64,
    pub grade: Option<String>,
}

/// Thread-safe, WAL-mode SQLite pool for `jdds.db`.
#[derive(Clone)]
pub struct JddsDb {
    pool: SqlitePool,
}

impl JddsDb {
    /// Open an existing `jdds.db` (or create it if missing) with WAL mode,
    /// 5s `busy_timeout` (matching `src/lib/db.ts`), and `foreign_keys = ON`.
    pub async fn open(path: &Path, create_if_missing: bool) -> Result<Self, DbError> {
        let url = format!("sqlite://{}", path.to_string_lossy());
        let opts = SqliteConnectOptions::from_str(&url)?
            .create_if_missing(create_if_missing)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .busy_timeout(Duration::from_millis(5_000))
            .foreign_keys(true);

        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(opts)
            .await?;

        Ok(Self { pool })
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub async fn list_markets(&self) -> Result<Vec<MarketRow>, DbError> {
        let rows = sqlx::query_as::<_, MarketRow>(
            r#"SELECT id, country, exchange, timezone, openHour, closeHour, enabled, isCrypto
               FROM Market
               ORDER BY country ASC"#,
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn get_quote(&self, symbol: &str) -> Result<Option<QuoteRow>, DbError> {
        let sym = symbol.trim().to_ascii_uppercase();
        let row = sqlx::query_as::<_, QuoteRow>(
            r#"SELECT a.symbol, a.name, a.marketId, a.sector,
                      p.price, p.changePct, p.marketCap, p.volume, p.peRatio, p.source
               FROM Asset a
               INNER JOIN Price p ON p.assetId = a.id
               WHERE UPPER(a.symbol) = ?
               LIMIT 1"#,
        )
        .bind(sym)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row)
    }

    pub async fn list_indices(&self, market_id: Option<&str>) -> Result<Vec<IndexQuoteRow>, DbError> {
        let rows = if let Some(mid) = market_id.map(str::trim).filter(|s| !s.is_empty()) {
            sqlx::query_as::<_, IndexQuoteRow>(
                r#"SELECT id, marketId, symbol, name, price, change, changePct
                   FROM IndexQuote
                   WHERE marketId = ?
                   ORDER BY symbol ASC"#,
            )
            .bind(mid)
            .fetch_all(&self.pool)
            .await?
        } else {
            sqlx::query_as::<_, IndexQuoteRow>(
                r#"SELECT id, marketId, symbol, name, price, change, changePct
                   FROM IndexQuote
                   ORDER BY marketId ASC, symbol ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        };
        Ok(rows)
    }

    pub async fn get_config(&self, key: &str) -> Result<Option<String>, DbError> {
        let row: Option<(String,)> =
            sqlx::query_as("SELECT value FROM SystemConfig WHERE key = ? LIMIT 1")
                .bind(key)
                .fetch_optional(&self.pool)
                .await?;
        Ok(row.map(|r| r.0))
    }

    pub async fn set_config(&self, key: &str, value: &str) -> Result<(), DbError> {
        sqlx::query(
            r#"INSERT INTO SystemConfig (key, value) VALUES (?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value"#,
        )
        .bind(key)
        .bind(value)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn health_stats(&self) -> Result<HealthStats, DbError> {
        let (markets,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM Market")
            .fetch_one(&self.pool)
            .await?;
        let (assets,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM Asset")
            .fetch_one(&self.pool)
            .await?;
        let (prices,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM Price")
            .fetch_one(&self.pool)
            .await?;
        Ok(HealthStats {
            markets,
            assets,
            prices,
        })
    }

    /// Filterable, paginated stock screener query joining `Asset` + `Price`.
    /// Sort column is strictly allowlisted — never interpolated from user input.
    pub async fn list_stocks(&self, q: &StockQuery) -> Result<StockPage, DbError> {
        let limit = q.limit.clamp(1, 200);
        let offset = q.offset.max(0);
        let market = q.market_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let sector = q.sector.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let pattern = q
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{}%", s.to_ascii_uppercase()));

        let order_by = match q.sort.as_deref().map(str::trim) {
            Some("price") => "p.price DESC",
            Some("changePct") => "p.changePct DESC",
            Some("volume") => "p.volume DESC",
            Some("symbol") => "a.symbol ASC",
            _ => "COALESCE(p.marketCap, 0) DESC",
        };

        let (total,): (i64,) = sqlx::query_as(
            r#"SELECT COUNT(*)
               FROM Asset a
               INNER JOIN Price p ON p.assetId = a.id
               WHERE (?1 IS NULL OR a.marketId = ?1)
                 AND (?2 IS NULL OR a.sector = ?2)
                 AND (?3 IS NULL OR UPPER(a.symbol) LIKE ?3 OR UPPER(a.name) LIKE ?3)"#,
        )
        .bind(market)
        .bind(sector)
        .bind(pattern.as_deref())
        .fetch_one(&self.pool)
        .await?;

        let sql = format!(
            r#"SELECT a.symbol, a.name, a.marketId, a.sector,
                      p.price, p.changePct, p.marketCap, p.volume, p.peRatio, p.source
               FROM Asset a
               INNER JOIN Price p ON p.assetId = a.id
               WHERE (?1 IS NULL OR a.marketId = ?1)
                 AND (?2 IS NULL OR a.sector = ?2)
                 AND (?3 IS NULL OR UPPER(a.symbol) LIKE ?3 OR UPPER(a.name) LIKE ?3)
               ORDER BY {order_by}
               LIMIT ?4 OFFSET ?5"#,
        );

        let stocks = sqlx::query_as::<_, QuoteRow>(&sql)
            .bind(market)
            .bind(sector)
            .bind(pattern.as_deref())
            .bind(limit)
            .bind(offset)
            .fetch_all(&self.pool)
            .await?;

        Ok(StockPage { total, stocks })
    }

    /// Fast symbol/name search across all JDdS assets.
    pub async fn search_assets(&self, query: &str, limit: i64) -> Result<Vec<QuoteRow>, DbError> {
        let trimmed = query.trim().to_ascii_uppercase();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let lim = limit.clamp(1, 50);
        let prefix = format!("{trimmed}%");
        let contains = format!("%{trimmed}%");
        let rows = sqlx::query_as::<_, QuoteRow>(
            r#"SELECT a.symbol, a.name, a.marketId, a.sector,
                      p.price, p.changePct, p.marketCap, p.volume, p.peRatio, p.source
               FROM Asset a
               INNER JOIN Price p ON p.assetId = a.id
               WHERE UPPER(a.symbol) LIKE ?2 OR UPPER(a.name) LIKE ?2
               ORDER BY CASE WHEN UPPER(a.symbol) = ?1 THEN 0
                             WHEN UPPER(a.symbol) LIKE ?3 THEN 1
                             ELSE 2 END,
                        COALESCE(p.marketCap, 0) DESC
               LIMIT ?4"#,
        )
        .bind(&trimmed)
        .bind(&contains)
        .bind(&prefix)
        .bind(lim)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    /// Read cached news items ordered newest first.
    pub async fn list_news(
        &self,
        category: Option<&str>,
        ticker: Option<&str>,
        limit: i64,
    ) -> Result<Vec<NewsRow>, DbError> {
        let lim = limit.clamp(1, 100);
        let cat = category.map(str::trim).filter(|s| !s.is_empty());
        let tik = ticker
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_uppercase());
        let rows = sqlx::query_as::<_, NewsRow>(
            r#"SELECT id, source, ticker, headline, summary, sentiment, url, category, region, tier
               FROM NewsItem
               WHERE (?1 IS NULL OR category = ?1)
                 AND (?2 IS NULL OR UPPER(ticker) = ?2)
               ORDER BY timestamp DESC
               LIMIT ?3"#,
        )
        .bind(cat)
        .bind(tik)
        .bind(lim)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    /// Read configured price/condition alerts.
    pub async fn list_alerts(&self, active_only: bool) -> Result<Vec<PriceAlertRow>, DbError> {
        let rows = if active_only {
            sqlx::query_as::<_, PriceAlertRow>(
                r#"SELECT id, name, symbols, market, universe, logic, timeframe, active, status
                   FROM PriceAlert
                   WHERE active = 1
                   ORDER BY name ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        } else {
            sqlx::query_as::<_, PriceAlertRow>(
                r#"SELECT id, name, symbols, market, universe, logic, timeframe, active, status
                   FROM PriceAlert
                   ORDER BY name ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        };
        Ok(rows)
    }

    /// Read trading accounts from the journal schema.
    pub async fn list_accounts(&self, include_archived: bool) -> Result<Vec<TradingAccountRow>, DbError> {
        let rows = if include_archived {
            sqlx::query_as::<_, TradingAccountRow>(
                r#"SELECT id, profileId, name, broker, currency, initialBalance, archived
                   FROM TradingAccount
                   ORDER BY name ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        } else {
            sqlx::query_as::<_, TradingAccountRow>(
                r#"SELECT id, profileId, name, broker, currency, initialBalance, archived
                   FROM TradingAccount
                   WHERE archived = 0
                   ORDER BY name ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        };
        Ok(rows)
    }

    /// Read trading strategies from the journal schema.
    pub async fn list_strategies(&self, active_only: bool) -> Result<Vec<StrategyRow>, DbError> {
        let rows = if active_only {
            sqlx::query_as::<_, StrategyRow>(
                r#"SELECT id, profileId, name, description, markets, confirmation, entry, active
                   FROM Strategy
                   WHERE active = 1
                   ORDER BY name ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        } else {
            sqlx::query_as::<_, StrategyRow>(
                r#"SELECT id, profileId, name, description, markets, confirmation, entry, active
                   FROM Strategy
                   ORDER BY name ASC"#,
            )
            .fetch_all(&self.pool)
            .await?
        };
        Ok(rows)
    }

    /// Read journal trades ordered newest first (optional account/symbol filter).
    pub async fn list_trades(
        &self,
        account_id: Option<&str>,
        symbol: Option<&str>,
        limit: i64,
    ) -> Result<Vec<TradeRow>, DbError> {
        let lim = limit.clamp(1, 200);
        let acct = account_id.map(str::trim).filter(|s| !s.is_empty());
        let sym = symbol
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_uppercase());
        let rows = sqlx::query_as::<_, TradeRow>(
            r#"SELECT id, profileId, accountId, strategyId, symbol, direction,
                      entry, exit, stopLoss, takeProfit, quantity, grade
               FROM Trade
               WHERE (?1 IS NULL OR accountId = ?1)
                 AND (?2 IS NULL OR UPPER(symbol) = ?2)
               ORDER BY entryTime DESC
               LIMIT ?3"#,
        )
        .bind(acct)
        .bind(sym)
        .bind(lim)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    /// Create or update a price alert row in JDdS.
    pub async fn create_alert(
        &self,
        id: &str,
        name: &str,
        symbols_json: &str,
        market: &str,
        logic: &str,
        timeframe: &str,
    ) -> Result<PriceAlertRow, DbError> {
        sqlx::query(
            r#"INSERT INTO PriceAlert
               (id, name, symbols, market, universe, conditions, logic, timeframe, dataSource, mode, intervalSec, cooldownMin, actions, active, status)
               VALUES (?1, ?2, ?3, ?4, 'CUSTOM', '[]', ?5, ?6, 'Auto', 'poll', 60, 15, '{}', 1, 'idle')"#,
        )
        .bind(id)
        .bind(name)
        .bind(symbols_json)
        .bind(market)
        .bind(logic)
        .bind(timeframe)
        .execute(&self.pool)
        .await?;

        Ok(PriceAlertRow {
            id: id.to_string(),
            name: name.to_string(),
            symbols: symbols_json.to_string(),
            market: market.to_string(),
            universe: "CUSTOM".to_string(),
            logic: logic.to_string(),
            timeframe: timeframe.to_string(),
            active: true,
            status: "idle".to_string(),
        })
    }

    /// Delete a price alert by ID. Returns true when a row was deleted.
    pub async fn delete_alert(&self, id: &str) -> Result<bool, DbError> {
        let res = sqlx::query("DELETE FROM PriceAlert WHERE id = ?1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }

    /// Delete a journal trade by ID. Returns true when a row was deleted.
    pub async fn delete_trade(&self, id: &str) -> Result<bool, DbError> {
        let res = sqlx::query("DELETE FROM Trade WHERE id = ?1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn setup_fixture_db() -> JddsDb {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:")
            .unwrap()
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opts)
            .await
            .unwrap();

        // Exact Prisma DDL subset matching `prisma/schema.prisma`.
        sqlx::query(
            r#"CREATE TABLE Market (
                id TEXT PRIMARY KEY,
                country TEXT UNIQUE NOT NULL,
                exchange TEXT NOT NULL,
                timezone TEXT NOT NULL,
                openHour INTEGER NOT NULL,
                closeHour INTEGER NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                isCrypto INTEGER NOT NULL DEFAULT 0,
                createdAt TEXT NOT NULL DEFAULT (datetime('now'))
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            r#"CREATE TABLE Asset (
                id TEXT PRIMARY KEY,
                symbol TEXT NOT NULL,
                name TEXT NOT NULL,
                marketId TEXT NOT NULL REFERENCES Market(id) ON DELETE CASCADE,
                sector TEXT,
                isActive INTEGER NOT NULL DEFAULT 1
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            r#"CREATE TABLE Price (
                assetId TEXT PRIMARY KEY REFERENCES Asset(id) ON DELETE CASCADE,
                price REAL NOT NULL,
                changePct REAL NOT NULL,
                marketCap REAL,
                volume REAL,
                peRatio REAL,
                source TEXT NOT NULL DEFAULT 'scraper'
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            r#"CREATE TABLE IndexQuote (
                id TEXT PRIMARY KEY,
                marketId TEXT NOT NULL,
                symbol TEXT NOT NULL,
                name TEXT NOT NULL,
                price REAL NOT NULL,
                change REAL NOT NULL,
                changePct REAL NOT NULL
            )"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query("CREATE TABLE SystemConfig (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO Market (id, country, exchange, timezone, openHour, closeHour, enabled, isCrypto)
             VALUES ('us', 'US', 'NASDAQ', 'America/New_York', 9, 16, 1, 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO Asset (id, symbol, name, marketId, sector)
             VALUES ('a1', 'AAPL', 'Apple Inc.', 'us', 'Technology')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO Price (assetId, price, changePct, marketCap, volume, peRatio, source)
             VALUES ('a1', 210.5, 1.25, 3200000000000.0, 45000000.0, 32.1, 'scraper')",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO IndexQuote (id, marketId, symbol, name, price, change, changePct)
             VALUES ('i1', 'us', '^GSPC', 'S&P 500', 5500.0, 25.0, 0.45)",
        )
        .execute(&pool)
        .await
        .unwrap();

        JddsDb { pool }
    }

    #[tokio::test]
    async fn reads_prisma_compatible_tables_and_config() {
        let db = setup_fixture_db().await;

        let markets = db.list_markets().await.unwrap();
        assert_eq!(markets.len(), 1);
        assert_eq!(markets[0].country, "US");
        assert!(markets[0].enabled);

        let quote = db.get_quote("aapl").await.unwrap().unwrap();
        assert_eq!(quote.symbol, "AAPL");
        assert_eq!(quote.price, 210.5);
        assert!(db.get_quote("UNKNOWN").await.unwrap().is_none());

        let indices = db.list_indices(Some("us")).await.unwrap();
        assert_eq!(indices.len(), 1);
        assert_eq!(indices[0].symbol, "^GSPC");

        db.set_config("privacy_config", "{\"localOnly\":true}")
            .await
            .unwrap();
        assert_eq!(
            db.get_config("privacy_config").await.unwrap().as_deref(),
            Some("{\"localOnly\":true}")
        );
    }

    #[tokio::test]
    async fn http_routes_serve_quotes_and_honest_404() {
        let db = setup_fixture_db().await;
        let app = routes::build_db_router(db);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let client = reqwest::Client::new();

        let health = client
            .get(format!("{base}/api/db/health"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(health["markets"], 1);
        assert_eq!(health["assets"], 1);
        assert_eq!(health["prices"], 1);

        let ok = client
            .get(format!("{base}/api/db/quote/AAPL"))
            .send()
            .await
            .unwrap();
        assert_eq!(ok.status(), 200);
        let ok_body = ok.json::<serde_json::Value>().await.unwrap();
        assert_eq!(ok_body["quote"]["name"], "Apple Inc.");

        let missing = client
            .get(format!("{base}/api/db/quote/MISSING"))
            .send()
            .await
            .unwrap();
        assert_eq!(missing.status(), 404);
        let miss_body = missing.json::<serde_json::Value>().await.unwrap();
        assert_eq!(miss_body["error"], "UNAVAILABLE");

        // Screener + search routes.
        let stocks = client
            .get(format!("{base}/api/db/stocks?marketId=us&sort=marketCap&limit=10"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(stocks["total"], 1);
        assert_eq!(stocks["stocks"][0]["symbol"], "AAPL");

        let search = client
            .get(format!("{base}/api/db/search?q=app&limit=5"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(search["results"][0]["symbol"], "AAPL");

        // Protected secret key cannot be accessed through generic config endpoint.
        let blocked = client
            .get(format!("{base}/api/db/config/provider_keys_v1"))
            .send()
            .await
            .unwrap();
        assert_eq!(blocked.status(), 403);

        // Privacy settings round-trip matches src/lib/privacy-store.ts shape.
        let saved = client
            .post(format!("{base}/api/settings/privacy"))
            .json(&serde_json::json!({ "localModelsOnly": true }))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(saved["localModelsOnly"], true);
        assert_eq!(saved["mode"], "local-models");
        assert_eq!(saved["source"], "setting");

        let read_back = client
            .get(format!("{base}/api/settings/privacy"))
            .send()
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap();
        assert_eq!(read_back["localModelsOnly"], true);
        assert_eq!(read_back["source"], "setting");
    }
}
