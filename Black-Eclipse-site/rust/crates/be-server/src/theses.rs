//! Native JDDS thesis ledger routes (`/api/theses`).
//!
//! Mirrors the former Next.js/Prisma routes: immutable revision snapshots on
//! create/update, deterministic evidence impact/health computation, and the
//! same JSON field names the UI consumes. Reads/writes `jdds.db` through the
//! Rust owner.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

const THESIS_STATUSES: [&str; 4] = ["active", "weakening", "broken", "closed"];
static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct ThesesState {
    db: JddsDb,
}

pub fn build_theses_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/theses", get(list_theses).post(create_thesis))
        .route(
            "/api/theses/{id}",
            get(get_thesis).patch(update_thesis).delete(delete_thesis),
        )
        .route("/api/theses/{id}/evidence", axum::routing::post(add_evidence))
        .route("/api/theses/{id}/revisions", get(list_revisions))
        .with_state(ThesesState { db })
}

fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{nanos:x}_{seq:x}")
}

fn parse_arr(raw: Option<String>) -> Vec<String> {
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_array().cloned())
        .map(|a| {
            a.into_iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn stringify_arr(value: Option<&Value>, fallback: &[String]) -> String {
    match value {
        Some(Value::Array(items)) => {
            let out: Vec<String> = items
                .iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            serde_json::to_string(&out).unwrap_or_else(|_| "[]".into())
        }
        Some(_) => "[]".into(),
        None => serde_json::to_string(fallback).unwrap_or_else(|_| "[]".into()),
    }
}

fn as_opt_string(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

#[derive(Debug, Deserialize)]
struct ListQuery {
    symbol: Option<String>,
    status: Option<String>,
}

#[derive(Debug, sqlx::FromRow)]
struct ThesisRow {
    id: String,
    symbol: String,
    #[sqlx(rename = "marketId")]
    market_id: String,
    #[sqlx(rename = "companyName")]
    company_name: Option<String>,
    title: String,
    hypothesis: String,
    status: String,
    assumptions: String,
    catalysts: String,
    risks: String,
    metrics: String,
    #[sqlx(rename = "reviewDate")]
    review_date: Option<String>,
    version: i64,
    #[sqlx(rename = "sourceArtifacts")]
    source_artifacts: String,
    #[sqlx(rename = "createdAt")]
    created_at: String,
    #[sqlx(rename = "updatedAt")]
    updated_at: String,
}

#[derive(Debug, sqlx::FromRow)]
struct EvidenceRow {
    id: String,
    stance: String,
    summary: String,
    #[sqlx(rename = "sourceUrl")]
    source_url: Option<String>,
    #[sqlx(rename = "sourceType")]
    source_type: Option<String>,
    #[sqlx(rename = "publishedAt")]
    published_at: Option<String>,
    #[sqlx(rename = "retrievedAt")]
    retrieved_at: String,
}

fn evidence_json(row: &EvidenceRow) -> Value {
    json!({
        "id": row.id,
        "stance": row.stance,
        "summary": row.summary,
        "sourceUrl": row.source_url,
        "sourceType": row.source_type,
        "publishedAt": row.published_at,
        "retrievedAt": row.retrieved_at,
    })
}

async fn load_evidence(db: &JddsDb, thesis_id: &str) -> Vec<Value> {
    let rows = sqlx::query_as::<_, EvidenceRow>(
        r#"SELECT id, stance, summary, sourceUrl, sourceType, publishedAt, retrievedAt
           FROM ThesisEvidence WHERE thesisId = ?1
           ORDER BY createdAt DESC"#,
    )
    .bind(thesis_id)
    .fetch_all(db.pool())
    .await
    .unwrap_or_default();
    rows.iter().map(evidence_json).collect()
}

fn thesis_json(row: &ThesisRow, evidence: Vec<Value>) -> Value {
    json!({
        "id": row.id,
        "symbol": row.symbol,
        "marketId": row.market_id,
        "companyName": row.company_name,
        "title": row.title,
        "hypothesis": row.hypothesis,
        "status": row.status,
        "assumptions": parse_arr(Some(row.assumptions.clone())),
        "catalysts": parse_arr(Some(row.catalysts.clone())),
        "risks": parse_arr(Some(row.risks.clone())),
        "metrics": parse_arr(Some(row.metrics.clone())),
        "reviewDate": row.review_date,
        "version": row.version,
        "sourceArtifacts": parse_arr(Some(row.source_artifacts.clone())),
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
        "evidence": evidence,
    })
}

async fn load_thesis(db: &JddsDb, id: &str) -> Option<(ThesisRow, Vec<Value>)> {
    let row = sqlx::query_as::<_, ThesisRow>(
        r#"SELECT id, symbol, marketId, companyName, title, hypothesis, status,
                  assumptions, catalysts, risks, metrics, reviewDate, version,
                  sourceArtifacts, createdAt, updatedAt
           FROM Thesis WHERE id = ?1"#,
    )
    .bind(id)
    .fetch_optional(db.pool())
    .await
    .ok()
    .flatten()?;
    let evidence = load_evidence(db, id).await;
    Some((row, evidence))
}

async fn list_theses(
    State(state): State<ThesesState>,
    Query(query): Query<ListQuery>,
) -> impl IntoResponse {
    let symbol = query
        .symbol
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());
    let status = query.status.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let rows = sqlx::query_as::<_, ThesisRow>(
        r#"SELECT id, symbol, marketId, companyName, title, hypothesis, status,
                  assumptions, catalysts, risks, metrics, reviewDate, version,
                  sourceArtifacts, createdAt, updatedAt
           FROM Thesis
           WHERE (?1 IS NULL OR symbol = ?1) AND (?2 IS NULL OR status = ?2)
           ORDER BY updatedAt DESC"#,
    )
    .bind(symbol)
    .bind(status)
    .fetch_all(state.db.pool())
    .await;
    match rows {
        Ok(rows) => {
            let mut theses = Vec::with_capacity(rows.len());
            for row in &rows {
                let evidence = load_evidence(&state.db, &row.id).await;
                theses.push(thesis_json(row, evidence));
            }
            (StatusCode::OK, Json(json!({ "theses": theses }))).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "theses": [] })),
        )
            .into_response(),
    }
}

async fn create_thesis(
    State(state): State<ThesesState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let obj = body.as_object().cloned().unwrap_or_default();
    let symbol = as_opt_string(obj.get("symbol"));
    let market_id = as_opt_string(obj.get("marketId"));
    let title = as_opt_string(obj.get("title"));
    let hypothesis = as_opt_string(obj.get("hypothesis"));
    let (Some(symbol), Some(market_id), Some(title), Some(hypothesis)) =
        (symbol, market_id, title, hypothesis)
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "symbol, marketId, title and hypothesis are required" })),
        )
            .into_response();
    };
    let status = as_opt_string(obj.get("status")).unwrap_or_else(|| "active".into());
    if !THESIS_STATUSES.contains(&status.as_str()) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid status" }))).into_response();
    }
    let id = new_id("thesis");
    let company_name = as_opt_string(obj.get("companyName"));
    let review_date = as_opt_string(obj.get("reviewDate"));
    let assumptions = stringify_arr(obj.get("assumptions"), &[]);
    let catalysts = stringify_arr(obj.get("catalysts"), &[]);
    let risks = stringify_arr(obj.get("risks"), &[]);
    let metrics = stringify_arr(obj.get("metrics"), &[]);
    let artifacts = stringify_arr(obj.get("sourceArtifacts"), &[]);
    let mut tx = match state.db.pool().begin().await {
        Ok(tx) => tx,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to create thesis" })),
            )
                .into_response();
        }
    };
    let insert = sqlx::query(
        r#"INSERT INTO Thesis
             (id, symbol, marketId, companyName, title, hypothesis, status,
              assumptions, catalysts, risks, metrics, reviewDate, version,
              sourceArtifacts, createdAt, updatedAt)
           VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,1,?13,
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(&id)
    .bind(symbol.trim().to_uppercase())
    .bind(market_id.trim().to_uppercase())
    .bind(&company_name)
    .bind(&title)
    .bind(&hypothesis)
    .bind(&status)
    .bind(&assumptions)
    .bind(&catalysts)
    .bind(&risks)
    .bind(&metrics)
    .bind(&review_date)
    .bind(&artifacts)
    .execute(&mut *tx)
    .await;
    if insert.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to create thesis" })),
        )
            .into_response();
    }
    let snap = json!({
        "title": title,
        "hypothesis": hypothesis,
        "status": status,
        "assumptions": parse_arr(Some(assumptions)),
        "catalysts": parse_arr(Some(catalysts)),
        "risks": parse_arr(Some(risks)),
        "metrics": parse_arr(Some(metrics)),
        "reviewDate": review_date,
        "version": 1,
    });
    let rev = sqlx::query(
        r#"INSERT INTO ThesisRevision (id, thesisId, version, snapshot, note, createdAt)
           VALUES (?1, ?2, 1, ?3, 'Initial thesis', strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(new_id("tr"))
    .bind(&id)
    .bind(snap.to_string())
    .execute(&mut *tx)
    .await;
    if rev.is_err() || tx.commit().await.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to create thesis" })),
        )
            .into_response();
    }
    let (row, evidence) = load_thesis(&state.db, &id).await.expect("created thesis");
    (
        StatusCode::CREATED,
        Json(json!({ "success": true, "thesis": thesis_json(&row, evidence) })),
    )
        .into_response()
}

async fn get_thesis(State(state): State<ThesesState>, Path(id): Path<String>) -> impl IntoResponse {
    match load_thesis(&state.db, &id).await {
        Some((row, evidence)) => (StatusCode::OK, Json(json!({ "thesis": thesis_json(&row, evidence) }))).into_response(),
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": "Thesis not found" }))).into_response(),
    }
}

async fn update_thesis(
    State(state): State<ThesesState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let Some((existing, _)) = load_thesis(&state.db, &id).await else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "Thesis not found" }))).into_response();
    };
    let obj = body.as_object().cloned().unwrap_or_default();
    if let Some(status) = as_opt_string(obj.get("status")) {
        if !THESIS_STATUSES.contains(&status.as_str()) {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid status" }))).into_response();
        }
    }
    let next_version = existing.version + 1;
    let title = as_opt_string(obj.get("title")).unwrap_or(existing.title.clone());
    let hypothesis = as_opt_string(obj.get("hypothesis")).unwrap_or(existing.hypothesis.clone());
    let status = as_opt_string(obj.get("status")).unwrap_or(existing.status.clone());
    let assumptions = stringify_arr(obj.get("assumptions"), &parse_arr(Some(existing.assumptions.clone())));
    let catalysts = stringify_arr(obj.get("catalysts"), &parse_arr(Some(existing.catalysts.clone())));
    let risks = stringify_arr(obj.get("risks"), &parse_arr(Some(existing.risks.clone())));
    let metrics = stringify_arr(obj.get("metrics"), &parse_arr(Some(existing.metrics.clone())));
    let review_date = if obj.contains_key("reviewDate") {
        as_opt_string(obj.get("reviewDate"))
    } else {
        existing.review_date.clone()
    };
    let note = as_opt_string(obj.get("note"));
    let updated = sqlx::query(
        r#"UPDATE Thesis SET title=?2, hypothesis=?3, status=?4, assumptions=?5,
                  catalysts=?6, risks=?7, metrics=?8, reviewDate=?9, version=?10,
                  updatedAt=strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id=?1"#,
    )
    .bind(&id)
    .bind(&title)
    .bind(&hypothesis)
    .bind(&status)
    .bind(&assumptions)
    .bind(&catalysts)
    .bind(&risks)
    .bind(&metrics)
    .bind(&review_date)
    .bind(next_version)
    .execute(state.db.pool())
    .await;
    if updated.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to update thesis" })),
        )
            .into_response();
    }
    let snap = json!({
        "title": title,
        "hypothesis": hypothesis,
        "status": status,
        "assumptions": parse_arr(Some(assumptions)),
        "catalysts": parse_arr(Some(catalysts)),
        "risks": parse_arr(Some(risks)),
        "metrics": parse_arr(Some(metrics)),
        "reviewDate": review_date,
        "version": next_version,
    });
    let _ = sqlx::query(
        r#"INSERT INTO ThesisRevision (id, thesisId, version, snapshot, note, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(new_id("tr"))
    .bind(&id)
    .bind(next_version)
    .bind(snap.to_string())
    .bind(&note)
    .execute(state.db.pool())
    .await;
    let (row, evidence) = load_thesis(&state.db, &id).await.expect("updated thesis");
    (
        StatusCode::OK,
        Json(json!({ "success": true, "thesis": thesis_json(&row, evidence) })),
    )
        .into_response()
}

async fn delete_thesis(State(state): State<ThesesState>, Path(id): Path<String>) -> impl IntoResponse {
    match sqlx::query("DELETE FROM Thesis WHERE id = ?1")
        .bind(&id)
        .execute(state.db.pool())
        .await
    {
        Ok(done) if done.rows_affected() > 0 => {
            (StatusCode::OK, Json(json!({ "success": true }))).into_response()
        }
        Ok(_) => (StatusCode::NOT_FOUND, Json(json!({ "error": "Thesis not found" }))).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to delete thesis" })),
        )
            .into_response(),
    }
}

const STOPWORDS: [&str; 21] = [
    "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "are",
    "be", "will", "its", "it", "by", "as", "at", "from",
];

fn tokens(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();
    for ch in text.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            current.push(ch);
        } else if !current.is_empty() {
            let token = std::mem::take(&mut current);
            if token.len() >= 3 && !STOPWORDS.contains(&token.as_str()) && token != "that" && token != "this" {
                out.push(token);
            }
        }
    }
    if !current.is_empty()
        && current.len() >= 3
        && !STOPWORDS.contains(&current.as_str())
        && current != "that"
        && current != "this"
    {
        out.push(current);
    }
    out
}

fn overlap_count(assumption: &str, summary: &str) -> usize {
    let a: std::collections::HashSet<String> = tokens(assumption).into_iter().collect();
    if a.is_empty() {
        return 0;
    }
    let s: std::collections::HashSet<String> = tokens(summary).into_iter().collect();
    s.intersection(&a).count()
}

fn impacts(assumptions: &[String], evidence: &[Value]) -> Vec<Value> {
    assumptions
        .iter()
        .map(|assumption| {
            let mut supporting = 0;
            let mut contradicting = 0;
            for ev in evidence {
                let summary = ev.get("summary").and_then(Value::as_str).unwrap_or("");
                if overlap_count(assumption, summary) == 0 {
                    continue;
                }
                if ev.get("stance").and_then(Value::as_str) == Some("supporting") {
                    supporting += 1;
                } else {
                    contradicting += 1;
                }
            }
            let verdict = if contradicting > supporting {
                "contradicted"
            } else if contradicting > 0 {
                "weakened"
            } else if supporting > 0 {
                "supported"
            } else {
                "unmentioned"
            };
            json!({
                "assumption": assumption,
                "supporting": supporting,
                "contradicting": contradicting,
                "verdict": verdict,
            })
        })
        .collect()
}

fn health(evidence: &[Value]) -> Value {
    let supporting = evidence
        .iter()
        .filter(|e| e.get("stance").and_then(Value::as_str) == Some("supporting"))
        .count() as i64;
    let contradicting = evidence
        .iter()
        .filter(|e| e.get("stance").and_then(Value::as_str) == Some("contradicting"))
        .count() as i64;
    let net = supporting - contradicting;
    let total = supporting + contradicting;
    let coverage = if total == 0 {
        "no-evidence"
    } else if net > 0 {
        "well-supported"
    } else if net == 0 {
        "mixed"
    } else {
        "poorly-supported"
    };
    let suggested = if total > 0 && contradicting > supporting * 2 {
        "broken"
    } else if contradicting > supporting {
        "weakening"
    } else {
        "active"
    };
    json!({
        "supporting": supporting,
        "contradicting": contradicting,
        "netScore": net,
        "coverage": coverage,
        "suggestedStatus": suggested,
    })
}

async fn add_evidence(
    State(state): State<ThesesState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let obj = body.as_object().cloned().unwrap_or_default();
    let stance = as_opt_string(obj.get("stance")).unwrap_or_default();
    let summary = as_opt_string(obj.get("summary")).unwrap_or_default();
    if (stance != "supporting" && stance != "contradicting") || summary.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "stance (supporting|contradicting) and summary are required" })),
        )
            .into_response();
    }
    let Some((thesis, _)) = load_thesis(&state.db, &id).await else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "Thesis not found" }))).into_response();
    };
    let ev_id = new_id("tev");
    let inserted = sqlx::query(
        r#"INSERT INTO ThesisEvidence
             (id, thesisId, stance, summary, sourceUrl, sourceType, publishedAt, retrievedAt, createdAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'),
                   strftime('%Y-%m-%dT%H:%M:%fZ','now'))"#,
    )
    .bind(&ev_id)
    .bind(&id)
    .bind(&stance)
    .bind(&summary)
    .bind(as_opt_string(obj.get("sourceUrl")))
    .bind(as_opt_string(obj.get("sourceType")))
    .bind(as_opt_string(obj.get("publishedAt")))
    .execute(state.db.pool())
    .await;
    if inserted.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Failed to add evidence" })),
        )
            .into_response();
    }
    let (_, evidence) = load_thesis(&state.db, &id).await.expect("thesis exists");
    let added = evidence
        .iter()
        .find(|e| e.get("id").and_then(Value::as_str) == Some(ev_id.as_str()))
        .cloned()
        .unwrap_or(Value::Null);
    let assumptions = parse_arr(Some(thesis.assumptions.clone()));
    (
        StatusCode::CREATED,
        Json(json!({
            "success": true,
            "evidence": added,
            "health": health(&evidence),
            "impact": impacts(&assumptions, &evidence),
        })),
    )
        .into_response()
}

async fn list_revisions(State(state): State<ThesesState>, Path(id): Path<String>) -> impl IntoResponse {
    let rows = sqlx::query(
        r#"SELECT id, version, note, snapshot, createdAt
           FROM ThesisRevision WHERE thesisId = ?1 ORDER BY version DESC"#,
    )
    .bind(&id)
    .fetch_all(state.db.pool())
    .await
    .unwrap_or_default();
    let revisions: Vec<Value> = rows
        .iter()
        .map(|row| {
            let snapshot = row
                .try_get::<String, _>("snapshot")
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .unwrap_or(Value::Null);
            json!({
                "id": row.try_get::<String, _>("id").unwrap_or_default(),
                "version": row.try_get::<i64, _>("version").unwrap_or_default(),
                "note": row.try_get::<Option<String>, _>("note").ok().flatten(),
                "snapshot": snapshot,
                "createdAt": row.try_get::<String, _>("createdAt").unwrap_or_default(),
            })
        })
        .collect();
    Json(json!({ "revisions": revisions }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn temp_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-theses-test-{}-{}.db",
            std::process::id(),
            ID_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            r#"CREATE TABLE Thesis (
                id TEXT PRIMARY KEY, symbol TEXT NOT NULL, marketId TEXT NOT NULL,
                companyName TEXT, title TEXT NOT NULL, hypothesis TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active', assumptions TEXT NOT NULL DEFAULT '[]',
                catalysts TEXT NOT NULL DEFAULT '[]', risks TEXT NOT NULL DEFAULT '[]',
                metrics TEXT NOT NULL DEFAULT '[]', reviewDate DATETIME, version INTEGER NOT NULL DEFAULT 1,
                sourceArtifacts TEXT NOT NULL DEFAULT '[]', createdAt DATETIME NOT NULL,
                updatedAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE ThesisEvidence (
                id TEXT PRIMARY KEY, thesisId TEXT NOT NULL, stance TEXT NOT NULL,
                summary TEXT NOT NULL, sourceUrl TEXT, sourceType TEXT,
                publishedAt DATETIME, retrievedAt DATETIME NOT NULL, createdAt DATETIME NOT NULL)"#,
            r#"CREATE TABLE ThesisRevision (
                id TEXT PRIMARY KEY, thesisId TEXT NOT NULL, version INTEGER NOT NULL,
                snapshot TEXT NOT NULL, note TEXT, createdAt DATETIME NOT NULL)"#,
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn start(app: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    async fn call(
        client: &reqwest::Client,
        base: &str,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut req = match method {
            "GET" => client.get(format!("{base}{uri}")),
            "POST" => client.post(format!("{base}{uri}")),
            "PATCH" => client.patch(format!("{base}{uri}")),
            "DELETE" => client.delete(format!("{base}{uri}")),
            _ => unreachable!(),
        };
        if let Some(body) = body {
            req = req.json(&body);
        }
        let resp = req.send().await.unwrap();
        let status = StatusCode::from_u16(resp.status().as_u16()).unwrap();
        let value = resp.json::<Value>().await.unwrap_or(Value::Null);
        (status, value)
    }

    #[tokio::test]
    async fn thesis_crud_evidence_revisions_round_trip() {
        let (db, path) = temp_db().await;
        let base = start(build_theses_router(db.clone())).await;
        let client = crate::safe_http::shared_client();
        let (status, created) = call(
            &client,
            &base,
            "POST",
            "/api/theses",
            Some(json!({
                "symbol": "aapl", "marketId": "us", "title": "Compounder",
                "hypothesis": "Services growth", "assumptions": ["margin expansion"],
                "catalysts": ["new product"], "reviewDate": "2027-01-01"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        let id = created["thesis"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["thesis"]["symbol"], "AAPL");
        assert_eq!(created["thesis"]["assumptions"][0], "margin expansion");

        let (status, got) = call(&client, &base, "GET", &format!("/api/theses/{id}"), None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(got["thesis"]["version"], 1);

        let (status, patched) = call(
            &client,
            &base,
            "PATCH",
            &format!("/api/theses/{id}"),
            Some(json!({"title": "Updated", "status": "weakening"})),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(patched["thesis"]["version"], 2);

        let (status, evidence) = call(
            &client,
            &base,
            "POST",
            &format!("/api/theses/{id}/evidence"),
            Some(json!({"stance": "contradicting", "summary": "Margin expansion stalled"})),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(evidence["health"]["suggestedStatus"], "broken");
        assert_eq!(evidence["impact"][0]["verdict"], "contradicted");

        let (status, revisions) =
            call(&client, &base, "GET", &format!("/api/theses/{id}/revisions"), None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(revisions["revisions"].as_array().unwrap().len(), 2);
        assert_eq!(revisions["revisions"][0]["version"], 2);

        let (_, listed) = call(&client, &base, "GET", "/api/theses?symbol=AAPL", None).await;
        assert_eq!(listed["theses"].as_array().unwrap().len(), 1);

        let (status, _) = call(&client, &base, "DELETE", &format!("/api/theses/{id}"), None).await;
        assert_eq!(status, StatusCode::OK);
        let (status, _) = call(&client, &base, "GET", &format!("/api/theses/{id}"), None).await;
        assert_eq!(status, StatusCode::NOT_FOUND);

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }
}
