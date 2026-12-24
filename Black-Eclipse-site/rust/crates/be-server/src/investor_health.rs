//! Native `GET /api/investor-eye/health` — Data Sources / Data Health.
//! Joins the `SourceRun` log with the declared source catalog and attributions.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

#[derive(Clone)]
struct InvestorHealthState {
    db: JddsDb,
}

pub fn build_investor_health_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/health", get(get_health))
        .with_state(InvestorHealthState { db })
}

struct SourceDef {
    id: &'static str,
    name: &'static str,
    capabilities: [&'static str; 1],
    requires_credentials: bool,
}

const SOURCES: [SourceDef; 5] = [
    SourceDef { id: "gdelt", name: "GDELT", capabilities: ["EVENTS"], requires_credentials: false },
    SourceDef { id: "usgs", name: "USGS (earthquakes)", capabilities: ["NATURAL_EVENTS"], requires_credentials: false },
    SourceDef { id: "news", name: "Market News (JDDS)", capabilities: ["EVENTS"], requires_credentials: false },
    SourceDef { id: "firms", name: "NASA FIRMS (fires)", capabilities: ["NATURAL_EVENTS"], requires_credentials: false },
    SourceDef { id: "eonet", name: "NASA EONET (natural events)", capabilities: ["NATURAL_EVENTS"], requires_credentials: false },
];

struct CatalogEntry {
    id: &'static str,
    provider: &'static str,
    category: &'static str,
    website: &'static str,
    license: &'static str,
    license_url: Option<&'static str>,
    terms_url: Option<&'static str>,
    commercial_use: &'static str,
    requires_api_key: bool,
    attribution_required: bool,
    attribution: Option<&'static str>,
    rate_limit: Option<&'static str>,
    data_freshness: &'static str,
    note: &'static str,
}

const CATALOG: [CatalogEntry; 5] = [
    CatalogEntry {
        id: "gdelt",
        provider: "The GDELT Project",
        category: "geopolitical",
        website: "https://www.gdeltproject.org/",
        license: "Open - unrestricted use, citation required",
        license_url: Some("https://www.gdeltproject.org/about.html"),
        terms_url: Some("https://www.gdeltproject.org/about.html"),
        commercial_use: "yes",
        requires_api_key: false,
        attribution_required: true,
        attribution: Some("GDELT Project - gdeltproject.org"),
        rate_limit: Some("Bulk 15-minute export: unlimited; DOC API: throttled (429)"),
        data_freshness: "minutes",
        note: "Machine-coded global news events (CAMEO), actors, Goldstein scores, exact action coordinates.",
    },
    CatalogEntry {
        id: "usgs",
        provider: "U.S. Geological Survey",
        category: "hazard",
        website: "https://earthquake.usgs.gov/",
        license: "Public domain (U.S. Government work)",
        license_url: Some("https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits"),
        terms_url: None,
        commercial_use: "yes",
        requires_api_key: false,
        attribution_required: false,
        attribution: Some("USGS Earthquake Hazards Program"),
        rate_limit: None,
        data_freshness: "minutes",
        note: "Geolocated seismic events with magnitude, depth and a per-quake feature id.",
    },
    CatalogEntry {
        id: "news",
        provider: "BlackEclipse RSS ingestion",
        category: "news",
        website: "https://github.com/anomalyco/opencode",
        license: "Local data - see each feed in Settings > News Feeds",
        license_url: None,
        terms_url: None,
        commercial_use: "unknown",
        requires_api_key: false,
        attribution_required: false,
        attribution: None,
        rate_limit: None,
        data_freshness: "minutes",
        note: "Turns the already-ingested RSS corpus into normalized macro/market events. No network call.",
    },
    CatalogEntry {
        id: "firms",
        provider: "NASA LANCE / FIRMS",
        category: "hazard",
        website: "https://firms.modaps.eosdis.nasa.gov/",
        license: "Open - NASA EOSDIS/LANCE, free and unrestricted",
        license_url: Some("https://www.earthdata.nasa.gov/data/projects/lance"),
        terms_url: Some("https://firms.modaps.eosdis.nasa.gov/"),
        commercial_use: "yes",
        requires_api_key: false,
        attribution_required: true,
        attribution: Some("NASA FIRMS - fire information for resource management system"),
        rate_limit: Some("Archive CSVs are unmetered; the Area API needs a free MAP_KEY (not used here)"),
        data_freshness: "hourly",
        note: "Near-real-time satellite fire/thermal hotspots (MODIS + VIIRS), aggregated into bounded clusters.",
    },
    CatalogEntry {
        id: "eonet",
        provider: "NASA Earth Observatory",
        category: "hazard",
        website: "https://eonet.gsfc.nasa.gov/",
        license: "Open - U.S. Government work / NASA data policy, citation appreciated",
        license_url: Some("https://www.nasa.gov/nasa-brand-center/imagery-guidelines/"),
        terms_url: Some("https://eonet.gsfc.nasa.gov/docs/v3"),
        commercial_use: "yes",
        requires_api_key: false,
        attribution_required: true,
        attribution: Some("NASA EONET - Earth Observatory Natural Event Tracker"),
        rate_limit: Some("Open v3 API; no key required. Requests are unbounded but cached by NASA."),
        data_freshness: "hourly",
        note: "Curated global natural events (storms, floods, volcanoes, droughts, ice, dust, landslides) with citing agencies.",
    },
];

fn catalog_for(id: &str) -> Option<&'static CatalogEntry> {
    CATALOG.iter().find(|e| e.id == id)
}

fn commercial_use_label(value: &str) -> &'static str {
    match value {
        "yes" => "Allowed",
        "no" => "Not permitted",
        _ => "Verify terms",
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn iso_from_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    format!(
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn iso_now() -> String {
    iso_from_ms(now_ms())
}

fn iso_z(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stem) = trimmed.strip_suffix("+00:00") {
        format!("{stem}Z")
    } else if trimmed.ends_with('Z') {
        trimmed.to_string()
    } else if trimmed.contains(' ') {
        format!("{}Z", trimmed.replacen(' ', "T", 1))
    } else {
        format!("{trimmed}Z")
    }
}

struct RunSummary {
    source: String,
    finished_at: String,
    duration_ms: i64,
    records_received: i64,
    records_accepted: i64,
    records_rejected: i64,
    error: Option<String>,
    status: String,
}

fn row_i64(row: &sqlx::sqlite::SqliteRow, col: &str) -> i64 {
    row.get::<Option<i64>, _>(col).unwrap_or(0)
}

async fn load_runs(pool: &sqlx::SqlitePool) -> Result<Vec<RunSummary>, sqlx::Error> {
    let rows = sqlx::query(
        r#"SELECT source, startedAt, finishedAt, latencyMs, recordsReceived, recordsAccepted,
                  recordsRejected, error, status
           FROM SourceRun ORDER BY startedAt DESC LIMIT 60"#,
    )
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|row| {
            let started_raw: String = row.get("startedAt");
            let started_at = iso_z(&started_raw);
            let finished_at = row
                .get::<Option<String>, _>("finishedAt")
                .map(|s| iso_z(&s))
                .unwrap_or_else(|| started_at.clone());
            RunSummary {
                source: row.get::<String, _>("source"),
                finished_at,
                duration_ms: row.get::<Option<i64>, _>("latencyMs").unwrap_or(0),
                records_received: row_i64(row, "recordsReceived"),
                records_accepted: row_i64(row, "recordsAccepted"),
                records_rejected: row_i64(row, "recordsRejected"),
                error: row
                    .get::<Option<String>, _>("error")
                    .filter(|s| !s.is_empty()),
                status: row.get::<Option<String>, _>("status").unwrap_or_default(),
            }
        })
        .collect())
}

fn unavailable_payload() -> Value {
    json!({"sources": [], "attributions": [], "generatedAt": iso_now()})
}

async fn get_health(State(state): State<InvestorHealthState>) -> Response {
    let pool = state.db.pool();
    let runs = match load_runs(pool).await {
        Ok(runs) => runs,
        Err(_) => return Json(unavailable_payload()).into_response(),
    };
    let mut sources = Vec::new();
    for source in &SOURCES {
        let source_runs: Vec<&RunSummary> = runs.iter().filter(|r| r.source == source.id).collect();
        let last = source_runs.first().copied();
        let last_ok = source_runs.iter().find(|r| r.error.is_none());
        let mut received = 0i64;
        let mut accepted = 0i64;
        let mut rejected = 0i64;
        for run in &source_runs {
            received += run.records_received;
            accepted += run.records_accepted;
            rejected += run.records_rejected.max(0);
        }
        let state_label = match last {
            Some(run) if run.status == "rate_limited" => "rate_limited",
            Some(run) if run.error.is_some() => "error",
            Some(_) => "healthy",
            None => "idle",
        };
        let catalog_value = catalog_for(source.id).map(|entry| {
            json!({
                "provider": entry.provider,
                "category": entry.category,
                "website": entry.website,
                "license": entry.license,
                "licenseUrl": entry.license_url,
                "termsUrl": entry.terms_url,
                "commercialUse": entry.commercial_use,
                "commercialUseLabel": commercial_use_label(entry.commercial_use),
                "requiresApiKey": entry.requires_api_key,
                "attributionRequired": entry.attribution_required,
                "attribution": entry.attribution,
                "rateLimit": entry.rate_limit,
                "dataFreshness": entry.data_freshness,
                "note": entry.note,
            })
        });
        let mut map = Map::new();
        map.insert("id".into(), json!(source.id));
        map.insert("name".into(), json!(source.name));
        map.insert("capabilities".into(), json!(source.capabilities));
        map.insert(
            "requiresCredentials".into(),
            json!(source.requires_credentials),
        );
        map.insert("state".into(), json!(state_label));
        map.insert(
            "lastRunAt".into(),
            last.map(|r| json!(r.finished_at)).unwrap_or(Value::Null),
        );
        map.insert(
            "lastError".into(),
            last.and_then(|r| r.error.clone())
                .map(|e| json!(e))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "lastSuccessAt".into(),
            last_ok
                .map(|r| json!(r.finished_at))
                .unwrap_or(Value::Null),
        );
        map.insert(
            "latencyMs".into(),
            last.map(|r| json!(r.duration_ms))
                .unwrap_or(Value::Null),
        );
        map.insert("runCount".into(), json!(source_runs.len()));
        map.insert(
            "totals".into(),
            json!({"received": received, "accepted": accepted, "rejected": rejected}),
        );
        map.insert(
            "catalog".into(),
            catalog_value.unwrap_or(Value::Null),
        );
        map.insert("hasCatalogEntry".into(), json!(catalog_for(source.id).is_some()));
        sources.push(Value::Object(map));
    }
    let mut seen = std::collections::HashSet::new();
    let mut attributions = Vec::new();
    for source in &SOURCES {
        if let Some(entry) = catalog_for(source.id) {
            if entry.attribution_required {
                if let Some(attr) = entry.attribution {
                    if seen.insert(attr) {
                        attributions.push(attr);
                    }
                }
            }
        }
    }
    Json(json!({
        "sources": sources,
        "attributions": attributions,
        "generatedAt": iso_now(),
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn health_joins_source_runs_and_catalog() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-health-test-{}-{}.db",
            std::process::id(),
            now_ms()
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            r#"CREATE TABLE SourceRun (id TEXT PRIMARY KEY, source TEXT NOT NULL,
               startedAt DATETIME NOT NULL, finishedAt DATETIME, status TEXT NOT NULL DEFAULT 'running',
               recordsReceived INTEGER NOT NULL DEFAULT 0, recordsAccepted INTEGER NOT NULL DEFAULT 0,
               recordsRejected INTEGER NOT NULL DEFAULT 0, error TEXT, latencyMs INTEGER)"#,
        )
        .execute(db.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO SourceRun (id, source, startedAt, finishedAt, status, recordsReceived, recordsAccepted, recordsRejected, error, latencyMs) VALUES ('r1','gdelt','2026-01-01T00:00:00.000+00:00','2026-01-01T00:00:01.000+00:00','ok',10,8,2,NULL,1000),('r2','usgs','2026-01-01T00:01:00.000+00:00','2026-01-01T00:01:02.000+00:00','error',5,0,5,'upstream down',2000)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_health_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body: Value = crate::safe_http::shared_client()
            .get(format!("http://{addr}/api/investor-eye/health"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let sources = body["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 5);
        let gdelt = sources.iter().find(|s| s["id"] == "gdelt").unwrap();
        assert_eq!(gdelt["state"], "healthy");
        assert_eq!(gdelt["totals"]["received"], 10);
        assert_eq!(gdelt["catalog"]["commercialUse"], "yes");
        let usgs = sources.iter().find(|s| s["id"] == "usgs").unwrap();
        assert_eq!(usgs["state"], "error");
        assert_eq!(usgs["lastError"], "upstream down");
        let news = sources.iter().find(|s| s["id"] == "news").unwrap();
        assert_eq!(news["state"], "idle");
        assert_eq!(body["attributions"].as_array().unwrap().len(), 3);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
