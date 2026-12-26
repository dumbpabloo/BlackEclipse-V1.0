//! Native custom dataset routes (`GET/POST/PUT/DELETE /api/datasets`) and the
//! scraper collection sink (`POST /api/scraper/datasets`).
//!
//! Mirrors `src/lib/connectors/mapping.ts`, the dataset half of
//! `src/lib/connectors/store.ts`, `src/lib/connectors/refresh.ts`, and
//! `src/app/api/{datasets,scraper/datasets}/route.ts`. Writes only touch
//! `CustomDataset*` tables; canonical market tables are never modified.

use std::collections::HashMap;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::connector_runtime::{fetch_for_dataset, fetch_ohlcv_via_connector};
use crate::guard;
use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};

const FIELD_TYPES: [&str; 5] = ["string", "number", "boolean", "datetime", "json"];
const MIN_REFRESH_MIN: f64 = 5.0;
const MAX_REFRESH_MIN: f64 = 24.0 * 60.0;
const MAX_VALUES_PER_PULL: usize = 25;
const INTER_REQUEST_DELAY_MS: u64 = 250;
const SCRAPER_MAX_ROWS: usize = 5_000;
const SCRAPER_MAX_COLUMNS: usize = 64;
const SCRAPER_MAX_NAME_CHARS: usize = 64;
const SCRAPER_MAX_CELL_CHARS: usize = 2_000;
const RECORD_KEY_FIELD: &str = "record_key";
const SCRAPER_PROVENANCE: &str = "SCRAPER";

#[derive(Clone)]
struct DatasetsState {
    db: JddsDb,
}

pub fn build_datasets_router(db: JddsDb) -> Router {
    Router::new()
        .route(
            "/api/datasets",
            get(get_datasets)
                .post(post_dataset)
                .put(put_dataset)
                .delete(delete_dataset_route),
        )
        .route("/api/scraper/datasets", axum::routing::post(post_scraper_dataset))
        .with_state(DatasetsState { db })
}

/* ------------------------------------------------------------ mapping */

#[derive(Clone, Debug)]
pub(crate) struct DatasetField {
    name: String,
    field_type: String,
    source_path: String,
    required: bool,
    identity: bool,
    unit: Option<String>,
    description: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct DatasetSchema {
    dataset: String,
    description: Option<String>,
    record_path: String,
    timestamp_field: Option<String>,
    fields: Vec<DatasetField>,
}

impl DatasetField {
    fn to_json(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("name".into(), json!(self.name));
        obj.insert("type".into(), json!(self.field_type));
        obj.insert("sourcePath".into(), json!(self.source_path));
        obj.insert("required".into(), json!(self.required));
        obj.insert("identity".into(), json!(self.identity));
        if let Some(unit) = &self.unit {
            obj.insert("unit".into(), json!(unit));
        }
        if let Some(desc) = &self.description {
            obj.insert("description".into(), json!(desc));
        }
        Value::Object(obj)
    }
}

fn parse_path(path: &str) -> Vec<String> {
    if path == "$" || path.trim().is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for raw in path.split('.') {
        let seg = raw.trim();
        if seg.is_empty() {
            continue;
        }
        if let Some(head) = seg.strip_suffix("[*]") {
            if !head.is_empty() {
                out.push(head.to_string());
            }
            out.push("*".to_string());
        } else {
            out.push(seg.to_string());
        }
    }
    out
}

fn get_path(root: &Value, path: &str) -> Option<Value> {
    let segments = parse_path(path);
    let mut current = root;
    for segment in segments {
        if segment == "*" {
            if current.is_array() {
                continue;
            }
            return None;
        }
        let obj = current.as_object()?;
        current = obj.get(&segment)?;
    }
    Some(current.clone())
}

fn extract_records(root: &Value, record_path: &str) -> Vec<Value> {
    if record_path == "$" || record_path.trim().is_empty() {
        return vec![root.clone()];
    }
    let segments = parse_path(record_path);
    let wants_every = segments.last().map(|s| s == "*").unwrap_or(false);
    if !wants_every {
        return match get_path(root, record_path) {
            Some(Value::Array(arr)) => arr,
            Some(value) => vec![value],
            None => Vec::new(),
        };
    }
    let container_path = segments[..segments.len() - 1].join(".");
    match get_path(root, &container_path) {
        Some(Value::Array(arr)) => arr,
        Some(value) => vec![value],
        None => Vec::new(),
    }
}

fn js_string_opt(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else {
                n.as_f64()
                    .map(|f| {
                        if f.fract() == 0.0 && f.abs() < 1e15 {
                            format!("{}", f as i64)
                        } else {
                            format!("{f}")
                        }
                    })
                    .unwrap_or_else(|| "NaN".to_string())
            }
        }
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string_opt(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

fn json_number(value: f64) -> Option<Value> {
    if !value.is_finite() {
        return None;
    }
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        return Some(json!(value as i64));
    }
    serde_json::Number::from_f64(value).map(Value::Number)
}

fn coerce(value: &Value, field_type: &str) -> Option<Value> {
    if value.is_null() {
        return None;
    }
    match field_type {
        "string" => match value {
            Value::String(s) => Some(Value::String(s.clone())),
            Value::Object(_) | Value::Array(_) => {
                Some(Value::String(serde_json::to_string(value).ok()?))
            }
            other => Some(Value::String(js_string_opt(Some(other)))),
        },
        "number" => match value {
            Value::Number(n) => n.as_f64().filter(|f| f.is_finite()).and_then(json_number),
            Value::String(s) => {
                let cleaned: String = s.chars().filter(|c| *c != ',').collect();
                let trimmed = cleaned.trim();
                let n = if trimmed.is_empty() {
                    0.0
                } else {
                    trimmed.parse::<f64>().ok()?
                };
                json_number(n)
            }
            Value::Bool(b) => json_number(if *b { 1.0 } else { 0.0 }),
            Value::Null => None,
            Value::Array(_) | Value::Object(_) => None,
        },
        "boolean" => match value {
            Value::Bool(b) => Some(Value::Bool(*b)),
            Value::String(s) => match s.to_lowercase().as_str() {
                "true" | "1" | "yes" | "y" => Some(Value::Bool(true)),
                "false" | "0" | "no" | "n" => Some(Value::Bool(false)),
                _ => None,
            },
            Value::Number(n) => {
                let f = n.as_f64()?;
                if f == 1.0 {
                    Some(Value::Bool(true))
                } else if f == 0.0 {
                    Some(Value::Bool(false))
                } else {
                    None
                }
            }
            _ => None,
        },
        "datetime" => {
            let raw = match value {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.as_f64()?.to_string(),
                _ => return None,
            };
            parse_ms(&raw).map(|ms| Value::String(iso_from_ms(ms)))
        }
        "json" => match value {
            Value::String(s) => Some(Value::String(s.clone())),
            other => Some(Value::String(serde_json::to_string(other).ok()?)),
        },
        _ => None,
    }
}

fn compute_record_key(values: &Map<String, Value>, fields: &[DatasetField]) -> Option<String> {
    let mut identity: Vec<&str> = fields
        .iter()
        .filter(|f| f.identity)
        .map(|f| f.name.as_str())
        .collect();
    if identity.is_empty() {
        identity = fields
            .iter()
            .filter(|f| f.name == "symbol" || f.name == "timestamp")
            .map(|f| f.name.as_str())
            .collect();
    }
    if identity.is_empty() {
        return None;
    }
    let mut parts = Vec::with_capacity(identity.len());
    for name in identity {
        match values.get(name) {
            None | Some(Value::Null) => return None,
            Some(Value::String(s)) if s.is_empty() => return None,
            Some(other) => parts.push(js_string_opt(Some(other))),
        }
    }
    Some(parts.join("|"))
}

struct MappedRecord {
    record_key: String,
    values: Map<String, Value>,
}

struct MapOutcome {
    records: Vec<MappedRecord>,
    extracted: usize,
    rejected_required: usize,
    rejected_identity: usize,
    deduped: usize,
}

fn map_response_detailed(root: &Value, schema: &DatasetSchema) -> MapOutcome {
    let raw_records = extract_records(root, &schema.record_path);
    let mut by_key: HashMap<String, MappedRecord> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut rejected_required = 0usize;
    let mut rejected_identity = 0usize;
    let mut deduped = 0usize;

    for raw in &raw_records {
        let mut values = Map::new();
        let mut missing_required = false;
        for field in &schema.fields {
            let found = get_path(raw, &field.source_path);
            let coerced = found.as_ref().and_then(|v| coerce(v, &field.field_type));
            match coerced {
                Some(value) => {
                    values.insert(field.name.clone(), value);
                }
                None => {
                    if field.required {
                        missing_required = true;
                        break;
                    }
                }
            }
        }
        if missing_required {
            rejected_required += 1;
            continue;
        }
        let Some(record_key) = compute_record_key(&values, &schema.fields) else {
            rejected_identity += 1;
            continue;
        };
        if by_key.contains_key(&record_key) {
            deduped += 1;
        } else {
            order.push(record_key.clone());
        }
        by_key.insert(
            record_key.clone(),
            MappedRecord {
                record_key,
                values,
            },
        );
    }

    let records = order
        .into_iter()
        .filter_map(|key| by_key.remove(&key))
        .collect();
    MapOutcome {
        records,
        extracted: raw_records.len(),
        rejected_required,
        rejected_identity,
        deduped,
    }
}

/* ------------------------------------------------------------ store */

fn opt_iso(raw: Option<String>) -> Value {
    match raw {
        Some(s) if !s.trim().is_empty() => {
            let trimmed = s.trim();
            if let Some(stem) = trimmed.strip_suffix("+00:00") {
                json!(format!("{stem}Z"))
            } else if trimmed.ends_with('Z') {
                json!(trimmed)
            } else if trimmed.contains(' ') {
                json!(format!("{}Z", trimmed.replacen(' ', "T", 1)))
            } else {
                json!(format!("{trimmed}Z"))
            }
        }
        _ => Value::Null,
    }
}

fn parse_field_row(row: &sqlx::sqlite::SqliteRow) -> DatasetField {
    let field_type: String = row
        .try_get("fieldType")
        .unwrap_or_else(|_| "string".to_string());
    let required: i64 = row.try_get("required").unwrap_or(0);
    let identity: i64 = row.try_get("identity").unwrap_or(0);
    DatasetField {
        name: row.try_get("name").unwrap_or_default(),
        field_type,
        source_path: row.try_get("sourcePath").unwrap_or_default(),
        required: required != 0,
        identity: identity != 0,
        unit: row.try_get("unit").ok().flatten(),
        description: row.try_get("description").ok().flatten(),
    }
}

async fn load_dataset(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<(sqlx::sqlite::SqliteRow, DatasetSchema)>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, connectorId, name, description, recordPath, timestampField \
         FROM CustomDataset WHERE id = ?1 LIMIT 1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let fields = sqlx::query(
        "SELECT name, fieldType, sourcePath, required, identity, unit, description \
         FROM CustomDatasetField WHERE datasetId = ?1 ORDER BY position ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?
    .iter()
    .map(parse_field_row)
    .collect::<Vec<_>>();
    let schema = DatasetSchema {
        dataset: row.try_get("name").unwrap_or_default(),
        description: row.try_get("description").ok().flatten(),
        record_path: row
            .try_get("recordPath")
            .unwrap_or_else(|_| "$".to_string()),
        timestamp_field: row.try_get("timestampField").ok().flatten(),
        fields,
    };
    Ok(Some((row, schema)))
}

fn schema_to_json(id: &str, connector_id: Option<String>, schema: &DatasetSchema) -> Value {
    let mut obj = Map::new();
    obj.insert("id".into(), json!(id));
    obj.insert("connectorId".into(), json!(connector_id));
    obj.insert("dataset".into(), json!(schema.dataset));
    if let Some(desc) = &schema.description {
        obj.insert("description".into(), json!(desc));
    }
    obj.insert("recordPath".into(), json!(schema.record_path));
    if let Some(ts) = &schema.timestamp_field {
        obj.insert("timestampField".into(), json!(ts));
    }
    obj.insert(
        "fields".into(),
        Value::Array(schema.fields.iter().map(DatasetField::to_json).collect()),
    );
    Value::Object(obj)
}

async fn get_dataset_schema(
    pool: &SqlitePool,
    dataset_id: &str,
) -> Result<Option<Value>, sqlx::Error> {
    let Some((row, schema)) = load_dataset(pool, dataset_id).await? else {
        return Ok(None);
    };
    let connector_id: Option<String> = row.try_get("connectorId").ok().flatten();
    Ok(Some(schema_to_json(dataset_id, connector_id, &schema)))
}

struct SaveDatasetInput {
    name: String,
    description: Option<String>,
    connector_id: Option<String>,
    schema: DatasetSchema,
    pull_params: Option<Value>,
    refresh_enabled: Option<bool>,
    refresh_interval_min: Option<f64>,
}

async fn save_dataset(
    pool: &SqlitePool,
    input: &SaveDatasetInput,
) -> Result<(String, String), sqlx::Error> {
    let now = iso_from_ms(now_ms());
    let refresh_interval = input
        .refresh_interval_min
        .map(|raw| raw.round().clamp(MIN_REFRESH_MIN, MAX_REFRESH_MIN));
    let existing = sqlx::query(
        "SELECT id, pullParams, refreshEnabled, refreshIntervalMin \
         FROM CustomDataset WHERE name = ?1 LIMIT 1",
    )
    .bind(&input.name)
    .fetch_optional(pool)
    .await?;

    let dataset_id = if let Some(row) = existing {
        let id: String = row.get("id");
        let existing_pull: String = row
            .try_get("pullParams")
            .unwrap_or_else(|_| "{}".to_string());
        let existing_enabled: i64 = row.try_get("refreshEnabled").unwrap_or(0);
        let existing_interval: i64 = row.try_get("refreshIntervalMin").unwrap_or(60);
        let pull_params = match &input.pull_params {
            Some(value) => serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string()),
            None => existing_pull,
        };
        let enabled = input
            .refresh_enabled
            .map(|b| if b { 1_i64 } else { 0_i64 })
            .unwrap_or(existing_enabled);
        let interval = refresh_interval
            .map(|v| v as i64)
            .unwrap_or(existing_interval);
        sqlx::query(
            "UPDATE CustomDataset SET description = ?1, connectorId = ?2, recordPath = ?3, \
             timestampField = ?4, pullParams = ?5, refreshEnabled = ?6, refreshIntervalMin = ?7, \
             updatedAt = ?8 WHERE id = ?9",
        )
        .bind(&input.description)
        .bind(&input.connector_id)
        .bind(&input.schema.record_path)
        .bind(&input.schema.timestamp_field)
        .bind(&pull_params)
        .bind(enabled)
        .bind(interval)
        .bind(&now)
        .bind(&id)
        .execute(pool)
        .await?;
        id
    } else {
        let id = new_id("ds");
        let pull_params = match &input.pull_params {
            Some(value) => serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string()),
            None => "{}".to_string(),
        };
        let enabled = if input.refresh_enabled.unwrap_or(false) {
            1_i64
        } else {
            0_i64
        };
        let interval = refresh_interval.unwrap_or(60.0) as i64;
        sqlx::query(
            "INSERT INTO CustomDataset (id, connectorId, name, description, recordPath, timestampField, \
             pullParams, refreshEnabled, refreshIntervalMin, lastRefreshAt, nextRefreshAt, createdAt, updatedAt) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, NULL, ?10, ?10)",
        )
        .bind(&id)
        .bind(&input.connector_id)
        .bind(&input.name)
        .bind(&input.description)
        .bind(&input.schema.record_path)
        .bind(&input.schema.timestamp_field)
        .bind(&pull_params)
        .bind(enabled)
        .bind(interval)
        .bind(&now)
        .execute(pool)
        .await?;
        id
    };

    sqlx::query("DELETE FROM CustomDatasetField WHERE datasetId = ?1")
        .bind(&dataset_id)
        .execute(pool)
        .await?;
    for (index, field) in input.schema.fields.iter().enumerate() {
        sqlx::query(
            "INSERT INTO CustomDatasetField (id, datasetId, name, fieldType, sourcePath, required, \
             identity, unit, description, position) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .bind(new_id("dsf"))
        .bind(&dataset_id)
        .bind(&field.name)
        .bind(&field.field_type)
        .bind(&field.source_path)
        .bind(if field.required { 1_i64 } else { 0_i64 })
        .bind(if field.identity { 1_i64 } else { 0_i64 })
        .bind(&field.unit)
        .bind(&field.description)
        .bind(index as i64)
        .execute(pool)
        .await?;
    }
    Ok((dataset_id, input.name.clone()))
}

async fn list_datasets_json(pool: &SqlitePool) -> Result<Value, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT d.id, d.name, d.description, d.connectorId, d.recordPath, d.pullParams, \
         d.refreshEnabled, d.refreshIntervalMin, d.lastRefreshAt, d.nextRefreshAt, d.updatedAt, \
         (SELECT COUNT(*) FROM CustomDatasetRecord r WHERE r.datasetId = d.id) AS recordCount, \
         (SELECT COUNT(*) FROM CustomDatasetField f WHERE f.datasetId = d.id) AS fieldCount \
         FROM CustomDataset d ORDER BY d.createdAt DESC",
    )
    .fetch_all(pool)
    .await?;
    let datasets = rows
        .iter()
        .map(|row| {
            let pull_raw: String = row
                .try_get("pullParams")
                .unwrap_or_else(|_| "{}".to_string());
            let pull_params: Value =
                serde_json::from_str(if pull_raw.is_empty() { "{}" } else { &pull_raw })
                    .unwrap_or_else(|_| json!({}));
            let enabled: i64 = row.try_get("refreshEnabled").unwrap_or(0);
            let last_refresh: Option<String> = row.try_get("lastRefreshAt").ok().flatten();
            let next_refresh: Option<String> = row.try_get("nextRefreshAt").ok().flatten();
            let updated_at: Option<String> = row.try_get("updatedAt").ok().flatten();
            json!({
                "id": row.try_get::<String, _>("id").unwrap_or_default(),
                "name": row.try_get::<String, _>("name").unwrap_or_default(),
                "description": row.try_get::<Option<String>, _>("description").ok().flatten(),
                "connectorId": row.try_get::<Option<String>, _>("connectorId").ok().flatten(),
                "recordPath": row.try_get::<String, _>("recordPath").unwrap_or_else(|_| "$".to_string()),
                "fieldCount": row.try_get::<i64, _>("fieldCount").unwrap_or(0),
                "recordCount": row.try_get::<i64, _>("recordCount").unwrap_or(0),
                "pullParams": pull_params,
                "refreshEnabled": enabled != 0,
                "refreshIntervalMin": row.try_get::<i64, _>("refreshIntervalMin").unwrap_or(60),
                "lastRefreshAt": opt_iso(last_refresh),
                "nextRefreshAt": opt_iso(next_refresh),
                "updatedAt": opt_iso(updated_at),
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({ "datasets": datasets }))
}

async fn list_records_json(pool: &SqlitePool, dataset_id: &str) -> Result<Value, String> {
    let rows = sqlx::query(
        "SELECT id, recordKey, \"values\", provenance, retrievedAt FROM CustomDatasetRecord \
         WHERE datasetId = ?1 ORDER BY retrievedAt DESC LIMIT 200",
    )
    .bind(dataset_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut records = Vec::with_capacity(rows.len());
    for row in &rows {
        let raw_values: String = row
            .try_get("values")
            .unwrap_or_else(|_| "null".to_string());
        let values: Value = serde_json::from_str(&raw_values).map_err(|e| e.to_string())?;
        let retrieved_at: Option<String> = row.try_get("retrievedAt").ok().flatten();
        let mut obj = Map::new();
        obj.insert(
            "id".into(),
            json!(row.try_get::<String, _>("id").unwrap_or_default()),
        );
        obj.insert(
            "recordKey".into(),
            json!(row.try_get::<String, _>("recordKey").unwrap_or_default()),
        );
        obj.insert("values".into(), values);
        obj.insert(
            "provenance".into(),
            json!(row
                .try_get::<String, _>("provenance")
                .unwrap_or_else(|_| "CUSTOM".to_string())),
        );
        obj.insert("retrievedAt".into(), opt_iso(retrieved_at));
        records.push(Value::Object(obj));
    }
    Ok(Value::Array(records))
}

fn dataset_unavailable(class: &str, message: impl Into<String>) -> Value {
    json!({
        "status": "UNAVAILABLE",
        "failureClass": class,
        "error": message.into(),
    })
}

fn flat_dataset_values(params: &Map<String, Value>) -> Result<HashMap<String, String>, String> {
    let mut out = HashMap::new();
    match params.get("values") {
        None | Some(Value::Null) => return Ok(out),
        Some(Value::Object(map)) => {
            if map.len() > MAX_VALUES_PER_PULL {
                return Err("values holds too many entries".to_string());
            }
            for (key, value) in map {
                if key.trim().is_empty() {
                    return Err("values keys must be non-empty".to_string());
                }
                match value {
                    Value::Null => {}
                    Value::Object(_) | Value::Array(_) => {
                        return Err(
                            "values must be a flat map of parameter name to value".to_string()
                        )
                    }
                    other => {
                        out.insert(key.clone(), js_string_opt(Some(other)));
                    }
                }
            }
            Ok(out)
        }
        Some(Value::String(raw)) => {
            if raw.trim().is_empty() {
                return Ok(out);
            }
            let parsed: Value = serde_json::from_str(raw)
                .map_err(|_| "values must be a flat map of parameter name to value".to_string())?;
            match parsed {
                Value::Object(map) => {
                    for (key, value) in map {
                        if value.is_null() {
                            continue;
                        }
                        if value.is_object() || value.is_array() {
                            return Err(
                                "values must be a flat map of parameter name to value".to_string()
                            );
                        }
                        out.insert(key, js_string_opt(Some(&value)));
                    }
                    Ok(out)
                }
                _ => Err("values must be a flat map of parameter name to value".to_string()),
            }
        }
        Some(_) => Err("values must be a flat map of parameter name to value".to_string()),
    }
}

/// Bridge capability `custom_dataset_records`: read records from an operator
/// declared dataset by name. If no saved `CustomDataset` matches, an installed
/// OHLCV connector (for example the London Strategic Edge preset) can be used
/// directly by name/id and returns its canonical OHLCV bars.
pub(crate) async fn custom_dataset_records(pool: &SqlitePool, params: &Map<String, Value>) -> Value {
    let name = params
        .get("dataset")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if name.is_empty() {
        return dataset_unavailable("invalid_request", "dataset is required");
    }
    let values = match flat_dataset_values(params) {
        Ok(values) => values,
        Err(message) => return dataset_unavailable("invalid_request", message),
    };

    let existing = sqlx::query("SELECT id FROM CustomDataset WHERE name = ?1 LIMIT 1")
        .bind(&name)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    if let Some(ds_row) = existing {
        let id: String = ds_row.try_get("id").unwrap_or_default();
        let Some((row, schema)) = load_dataset(pool, &id).await.ok().flatten() else {
            return dataset_unavailable("not_found", format!("dataset \"{name}\" could not be loaded"));
        };
        let connector_id: Option<String> = row.try_get("connectorId").ok().flatten();
        let Some(connector_id) = connector_id.filter(|c| !c.trim().is_empty()) else {
            return dataset_unavailable(
                "incomplete",
                format!("dataset \"{name}\" has no connector attached (Settings -> Data Sources)"),
            );
        };
        return match fetch_for_dataset(pool, &connector_id, &values).await {
            Ok(fetch) if fetch.ok => {
                let data = fetch.data.unwrap_or(Value::Null);
                let outcome = map_response_detailed(&data, &schema);
                let records: Vec<Value> = outcome
                    .records
                    .iter()
                    .take(2_000)
                    .map(|record| {
                        json!({
                            "recordKey": record.record_key,
                            "values": record.values.clone(),
                        })
                    })
                    .collect();
                json!({
                    "status": "OK",
                    "dataset": { "id": id, "name": name },
                    "connector": { "id": connector_id, "name": connector_id },
                    "provenance": fetch.provenance,
                    "fields": schema.fields.iter().map(|f| f.name.clone()).collect::<Vec<_>>(),
                    "retrievedAt": iso_from_ms(now_ms()),
                    "extracted": outcome.extracted,
                    "rejectedRequired": outcome.rejected_required,
                    "rejectedIdentity": outcome.rejected_identity,
                    "deduped": outcome.deduped,
                    "count": records.len(),
                    "truncated": outcome.records.len() > records.len(),
                    "records": records,
                })
            }
            Ok(fetch) => dataset_unavailable(
                "source_failure",
                fetch
                    .error_message
                    .unwrap_or_else(|| "the connector fetch failed".to_string()),
            ),
            Err(message) => dataset_unavailable("source_failure", message),
        };
    }

    // No declared CustomDataset: resolve an installed OHLCV connector by name or
    // preset alias. The bars returned are the connector's real OHLCV rows.
    let selector = name.to_lowercase();
    let alias = selector == "lse"
        || selector == "lse-data"
        || selector.contains("london strategic edge");
    let rows = sqlx::query("SELECT id, name, capabilities, enabled FROM DataConnector ORDER BY id ASC")
        .fetch_all(pool)
        .await
        .unwrap_or_default();
    let mut connector_id: Option<String> = None;
    let mut connector_name: Option<String> = None;
    for row in &rows {
        let enabled: i64 = row.try_get("enabled").unwrap_or(0);
        if enabled == 0 {
            continue;
        }
        let caps_raw: String = row.try_get("capabilities").unwrap_or_default();
        let caps: Vec<String> = serde_json::from_str::<Value>(&caps_raw)
            .ok()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect();
        if !caps.iter().any(|c| c == "OHLCV" || c == "CUSTOM_DATASET") {
            continue;
        }
        let id: String = row.try_get("id").unwrap_or_default();
        let cname: String = row.try_get("name").unwrap_or_default();
        let id_lower = id.to_lowercase();
        let name_lower = cname.to_lowercase();
        if id_lower == selector
            || name_lower == selector
            || format!("custom:{}", id_lower) == selector
            || format!("custom:{}", name_lower) == selector
            || (alias && name_lower.contains("london strategic edge"))
        {
            connector_id = Some(id);
            connector_name = Some(cname);
            break;
        }
    }
    let Some(connector_id) = connector_id else {
        return dataset_unavailable(
            "not_found",
            format!("no connected dataset named \"{name}\""),
        );
    };
    let cname = connector_name.unwrap_or_else(|| connector_id.clone());
    let mut query = values;
    // The custom-source adapter sends symbol/interval/timeframe/start/from/end/to;
    // make sure the common timeframe spelling is always present.
    if !query.contains_key("timeframe") {
        if let Some(interval) = query.get("interval").cloned() {
            query.insert("timeframe".to_string(), interval);
        }
    }
    let outcome = match fetch_ohlcv_via_connector(pool, Some(&connector_id), query, "OHLCV").await {
        Ok(outcome) => outcome,
        Err(message) => return dataset_unavailable("source_failure", message),
    };
    if !outcome.ok {
        return dataset_unavailable(
            "source_failure",
            outcome
                .error_message
                .unwrap_or_else(|| "the connector returned no OHLCV data".to_string()),
        );
    }
    let records: Vec<Value> = outcome
        .bars
        .iter()
        .filter_map(|bar| {
            let timestamp = bar.get("timestamp").and_then(Value::as_str)?;
            let values = json!({
                "timestamp": timestamp,
                "open": bar.get("open").cloned().unwrap_or(Value::Null),
                "high": bar.get("high").cloned().unwrap_or(Value::Null),
                "low": bar.get("low").cloned().unwrap_or(Value::Null),
                "close": bar.get("close").cloned().unwrap_or(Value::Null),
                "volume": bar.get("volume").cloned().unwrap_or(Value::Null),
            });
            Some(json!({
                "recordKey": timestamp,
                "values": values,
            }))
        })
        .collect();
    if records.is_empty() {
        return dataset_unavailable(
            "source_failure",
            format!("connector \"{cname}\" returned no usable OHLCV rows"),
        );
    }
    json!({
        "status": "OK",
        "dataset": { "id": connector_id, "name": name },
        "connector": { "id": connector_id, "name": cname },
        "provenance": outcome.provenance,
        "fields": ["timestamp", "open", "high", "low", "close", "volume"],
        "retrievedAt": outcome.retrieved_at,
        "extracted": records.len(),
        "rejectedRequired": 0,
        "rejectedIdentity": 0,
        "deduped": 0,
        "count": records.len(),
        "truncated": false,
        "records": records,
    })
}

async fn delete_dataset(pool: &SqlitePool, dataset_id: &str) -> Result<(), String> {
    let result = sqlx::query("DELETE FROM CustomDataset WHERE id = ?1")
        .bind(dataset_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
    if result.rows_affected() == 0 {
        return Err(format!("CustomDataset not found: {dataset_id}"));
    }
    let _ = sqlx::query("DELETE FROM CustomDatasetField WHERE datasetId = ?1")
        .bind(dataset_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM CustomDatasetRecord WHERE datasetId = ?1")
        .bind(dataset_id)
        .execute(pool)
        .await;
    Ok(())
}

struct IngestOutcome {
    written: usize,
    extracted: usize,
    rejected_required: usize,
    rejected_identity: usize,
    deduped: usize,
}

impl IngestOutcome {
    fn rejected(&self) -> usize {
        self.rejected_required + self.rejected_identity
    }

    fn to_json(&self) -> Value {
        json!({
            "written": self.written,
            "extracted": self.extracted,
            "rejected": self.rejected(),
            "rejectedRequired": self.rejected_required,
            "rejectedIdentity": self.rejected_identity,
            "deduped": self.deduped,
        })
    }
}

async fn ingest_records(
    pool: &SqlitePool,
    dataset_id: &str,
    raw: &Value,
    provenance: &str,
) -> Result<IngestOutcome, String> {
    let Some((_, schema)) = load_dataset(pool, dataset_id)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Err(format!("Unknown dataset: {dataset_id}"));
    };
    let outcome = map_response_detailed(raw, &schema);
    let now = iso_from_ms(now_ms());
    let mut written = 0usize;
    for record in &outcome.records {
        let values = Value::Object(record.values.clone());
        let values_json = serde_json::to_string(&values).map_err(|e| e.to_string())?;
        sqlx::query(
            "INSERT INTO CustomDatasetRecord (id, datasetId, recordKey, \"values\", provenance, retrievedAt, updatedAt) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) \
             ON CONFLICT(datasetId, recordKey) DO UPDATE SET \
               \"values\" = excluded.\"values\", provenance = excluded.provenance, \
               retrievedAt = excluded.retrievedAt, updatedAt = excluded.updatedAt",
        )
        .bind(new_id("dsr"))
        .bind(dataset_id)
        .bind(&record.record_key)
        .bind(&values_json)
        .bind(provenance)
        .bind(&now)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        written += 1;
    }
    Ok(IngestOutcome {
        written,
        extracted: outcome.extracted,
        rejected_required: outcome.rejected_required,
        rejected_identity: outcome.rejected_identity,
        deduped: outcome.deduped,
    })
}

/* ------------------------------------------------------------ refresh */

fn expand_values(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .collect()
}

fn is_template_value(value: &str) -> bool {
    if let Some(rest) = value.strip_prefix("{{") {
        if let Some(inner) = rest.strip_suffix("}}") {
            return !inner.is_empty()
                && inner
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_');
        }
    }
    false
}

fn values_for(param_value: &str, provided: Option<&String>) -> Vec<String> {
    if let Some(provided) = provided {
        if !provided.trim().is_empty() {
            return expand_values(provided);
        }
    }
    if is_template_value(param_value) {
        return Vec::new();
    }
    vec![param_value.to_string()]
}

async fn declared_parameters(pool: &SqlitePool, connector_id: &str) -> Vec<(String, String)> {
    let raw_id = connector_id.strip_prefix("custom:").unwrap_or(connector_id);
    let row = sqlx::query("SELECT params FROM DataConnector WHERE id = ?1 LIMIT 1")
        .bind(raw_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();
    let Some(row) = row else {
        return Vec::new();
    };
    let raw: String = row.try_get("params").unwrap_or_else(|_| "[]".to_string());
    let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let name = obj.get("name")?.as_str()?.to_string();
            let value = obj
                .get("value")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            Some((name, value))
        })
        .collect()
}

fn supplied_values(value: Option<&Value>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(Value::Object(map)) = value {
        for (k, v) in map {
            out.insert(k.clone(), js_string_opt(Some(v)));
        }
    }
    out
}

pub(crate) async fn pull_dataset(
    pool: &SqlitePool,
    dataset_id: &str,
    values: Option<&Value>,
) -> Result<Value, String> {
    let row = sqlx::query(
        "SELECT id, connectorId, name, pullParams FROM CustomDataset WHERE id = ?1 LIMIT 1",
    )
    .bind(dataset_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        return Err(format!("Unknown dataset: {dataset_id}"));
    };
    let name: String = row.try_get("name").unwrap_or_default();
    let connector_id: Option<String> = row.try_get("connectorId").ok().flatten();
    let Some(connector_id) = connector_id.filter(|c| !c.is_empty()) else {
        return Err(format!("Dataset \"{name}\" has no connector attached"));
    };

    let declared_raw: String = row
        .try_get("pullParams")
        .unwrap_or_else(|_| "{}".to_string());
    let declared = supplied_values(Some(
        &serde_json::from_str::<Value>(if declared_raw.is_empty() {
            "{}"
        } else {
            &declared_raw
        })
        .unwrap_or_else(|_| json!({})),
    ));
    let supplied = match values {
        Some(v) => supplied_values(Some(v)),
        None => declared,
    };

    let declared_params = declared_parameters(pool, &connector_id).await;
    let mut plan: Vec<(String, Vec<String>)> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for (param_name, param_value) in &declared_params {
        let provided = supplied.get(param_name);
        let list = values_for(param_value, provided);
        if list.is_empty() {
            missing.push(param_name.clone());
            continue;
        }
        plan.push((param_name.clone(), list));
    }
    if !missing.is_empty() {
        return Err(format!(
            "Missing value for parameter(s): {}",
            missing.join(", ")
        ));
    }

    let per_value = if plan.is_empty() {
        1
    } else {
        plan.iter().map(|(_, v)| v.len()).max().unwrap_or(1).max(1)
    };
    let truncated = per_value > MAX_VALUES_PER_PULL;
    let cycles = per_value.min(MAX_VALUES_PER_PULL);

    let mut results: Vec<Value> = Vec::new();
    let mut written = 0usize;
    let mut extracted = 0usize;
    let mut rejected = 0usize;
    let mut provenance = "CUSTOM".to_string();

    for i in 0..cycles {
        let mut params: HashMap<String, String> = HashMap::new();
        let mut label: Vec<String> = Vec::new();
        for (param_name, list) in &plan {
            let value = if list.len() == 1 {
                list[0].clone()
            } else {
                list.get(i)
                    .cloned()
                    .unwrap_or_else(|| list[list.len() - 1].clone())
            };
            params.insert(param_name.clone(), value.clone());
            label.push(value);
        }
        let label_text = if label.is_empty() {
            "(no params)".to_string()
        } else {
            label.join("|")
        };

        match fetch_for_dataset(pool, &connector_id, &params).await {
            Ok(fetch) if fetch.ok => {
                let data = fetch.data.unwrap_or(Value::Null);
                provenance = fetch.provenance.to_string();
                let outcome = ingest_records(pool, dataset_id, &data, &provenance).await?;
                written += outcome.written;
                extracted += outcome.extracted;
                rejected += outcome.rejected();
                results.push(json!({
                    "value": label_text,
                    "ok": true,
                    "written": outcome.written,
                    "extracted": outcome.extracted,
                    "rejected": outcome.rejected(),
                    "deduped": outcome.deduped,
                }));
            }
            Ok(fetch) => {
                results.push(json!({
                    "value": label_text,
                    "ok": false,
                    "written": 0,
                    "extracted": 0,
                    "rejected": 0,
                    "deduped": 0,
                    "error": fetch.error_message.unwrap_or_else(|| "Fetch failed".to_string()),
                }));
            }
            Err(message) => {
                results.push(json!({
                    "value": label_text,
                    "ok": false,
                    "written": 0,
                    "extracted": 0,
                    "rejected": 0,
                    "deduped": 0,
                    "error": message,
                }));
            }
        }
        if i + 1 < cycles {
            tokio::time::sleep(Duration::from_millis(INTER_REQUEST_DELAY_MS)).await;
        }
    }

    let succeeded = results
        .iter()
        .filter(|r| r.get("ok").and_then(Value::as_bool).unwrap_or(false))
        .count();
    let attempted = results.len();
    Ok(json!({
        "requested": per_value,
        "attempted": attempted,
        "succeeded": succeeded,
        "failed": attempted - succeeded,
        "written": written,
        "extracted": extracted,
        "rejected": rejected,
        "overflow": per_value.saturating_sub(cycles),
        "truncated": truncated,
        "provenance": provenance,
        "results": results,
    }))
}

/* ------------------------------------------------------------ validation */

fn validate_schema(schema: Option<&Value>) -> Result<DatasetSchema, String> {
    let Some(Value::Object(s)) = schema else {
        return Err("schema is required".to_string());
    };
    let record_path = match s.get("recordPath").and_then(Value::as_str) {
        Some(p) if !p.trim().is_empty() => p.to_string(),
        _ => return Err("recordPath is required".to_string()),
    };
    let raw_fields = match s.get("fields").and_then(Value::as_array) {
        Some(arr) if !arr.is_empty() => arr,
        _ => return Err("At least one field mapping is required".to_string()),
    };
    let mut fields: Vec<DatasetField> = Vec::new();
    for raw in raw_fields {
        let Some(obj) = raw.as_object() else {
            continue;
        };
        let field_type = match obj.get("type").and_then(Value::as_str) {
            Some(t) if FIELD_TYPES.contains(&t) => t.to_string(),
            _ => "string".to_string(),
        };
        let name = match obj.get("name") {
            None | Some(Value::Null) => String::new(),
            Some(v) => js_string_opt(Some(v)),
        };
        let source_path = match obj.get("sourcePath") {
            None | Some(Value::Null) => String::new(),
            Some(v) => js_string_opt(Some(v)),
        };
        let required = obj.get("required").map(js_truthy).unwrap_or(false);
        let identity = obj.get("identity").map(js_truthy).unwrap_or(false);
        let unit = obj.get("unit").and_then(Value::as_str).map(str::to_string);
        let description = obj
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_string);
        fields.push(DatasetField {
            name,
            field_type,
            source_path,
            required,
            identity,
            unit,
            description,
        });
    }
    if fields
        .iter()
        .any(|f| f.name.is_empty() || f.source_path.is_empty())
    {
        return Err("Every field needs a name and a source path".to_string());
    }
    if !fields.iter().any(|f| f.identity) {
        return Err(
            "Mark at least one field as the record identity (for deduplication)".to_string(),
        );
    }
    let dataset = s
        .get("dataset")
        .and_then(Value::as_str)
        .unwrap_or("dataset")
        .to_string();
    let description = s
        .get("description")
        .and_then(Value::as_str)
        .map(str::to_string);
    let timestamp_field = s
        .get("timestampField")
        .and_then(Value::as_str)
        .map(str::to_string);
    Ok(DatasetSchema {
        dataset,
        description,
        record_path,
        timestamp_field,
        fields,
    })
}

fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn body_string(body: &Value, key: &str) -> Option<String> {
    let value = body.get(key)?;
    if value.is_null() {
        return None;
    }
    Some(js_string_opt(Some(value)))
}

/* ------------------------------------------------------------ handlers */

fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

async fn get_datasets(
    State(state): State<DatasetsState>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let pool = state.db.pool();
    if let Some(id) = query.get("id").filter(|id| !id.is_empty()) {
        let schema = match get_dataset_schema(pool, id).await {
            Ok(Some(schema)) => schema,
            Ok(None) => return error_response(StatusCode::NOT_FOUND, "Dataset not found"),
            Err(_) => {
                return error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed to load datasets",
                )
            }
        };
        let records = match list_records_json(pool, id).await {
            Ok(records) => records,
            Err(_) => {
                return error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed to load datasets",
                )
            }
        };
        return Json(json!({ "dataset": schema, "records": records })).into_response();
    }
    match list_datasets_json(pool).await {
        Ok(value) => Json(value).into_response(),
        Err(_) => error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to load datasets"),
    }
}

async fn post_dataset(
    State(state): State<DatasetsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(_) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save dataset"),
    };
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "Dataset name is required");
    }
    let mut schema = match validate_schema(body.get("schema")) {
        Ok(schema) => schema,
        Err(message) => return error_response(StatusCode::BAD_REQUEST, &message),
    };
    schema.dataset = name.clone();
    let input = SaveDatasetInput {
        name,
        description: body
            .get("description")
            .and_then(Value::as_str)
            .map(str::to_string),
        connector_id: body
            .get("connectorId")
            .and_then(Value::as_str)
            .map(str::to_string),
        schema,
        pull_params: body.get("pullParams").filter(|v| !v.is_null()).cloned(),
        refresh_enabled: body.get("refreshEnabled").and_then(Value::as_bool),
        refresh_interval_min: body.get("refreshIntervalMin").and_then(Value::as_f64),
    };
    match save_dataset(state.db.pool(), &input).await {
        Ok((id, name)) => (
            StatusCode::CREATED,
            Json(json!({ "dataset": { "id": id, "name": name } })),
        )
            .into_response(),
        Err(_) => error_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to save dataset"),
    }
}

async fn put_dataset(
    State(state): State<DatasetsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(_) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to ingest records",
            )
        }
    };
    let dataset_id = match body.get("datasetId").and_then(Value::as_str) {
        Some(id) if !id.is_empty() => id.to_string(),
        _ => return error_response(StatusCode::BAD_REQUEST, "datasetId is required"),
    };
    let pool = state.db.pool();
    if let Some(payload) = body.get("payload") {
        return match ingest_records(pool, &dataset_id, payload, "CUSTOM").await {
            Ok(outcome) => {
                let mut obj = Map::new();
                obj.insert("ok".into(), json!(true));
                if let Value::Object(fields) = outcome.to_json() {
                    for (k, v) in fields {
                        obj.insert(k, v);
                    }
                }
                obj.insert("provenance".into(), json!("CUSTOM"));
                Json(Value::Object(obj)).into_response()
            }
            Err(_) => error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to ingest records",
            ),
        };
    }
    let values = body.get("params");
    match pull_dataset(pool, &dataset_id, values).await {
        Ok(summary) => {
            let failed = summary.get("failed").and_then(Value::as_u64).unwrap_or(0);
            let ok = failed == 0;
            let provenance = summary
                .get("provenance")
                .cloned()
                .unwrap_or_else(|| json!("CUSTOM"));
            let mut obj = Map::new();
            obj.insert("ok".into(), json!(ok));
            if let Value::Object(fields) = summary {
                for (k, v) in fields {
                    obj.insert(k, v);
                }
            }
            obj.insert("provenance".into(), provenance);
            let status = if ok {
                StatusCode::OK
            } else {
                StatusCode::MULTI_STATUS
            };
            (status, Json(Value::Object(obj))).into_response()
        }
        Err(message) => {
            let lower = message.to_lowercase();
            let is_client_error = lower.contains("missing value")
                || lower.contains("no connector attached")
                || lower.contains("unknown dataset");
            let status = if is_client_error {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::BAD_GATEWAY
            };
            let code = if is_client_error {
                "invalid_config"
            } else {
                "network"
            };
            (status, Json(json!({ "error": message, "code": code }))).into_response()
        }
    }
}

async fn delete_dataset_route(
    State(state): State<DatasetsState>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let Some(id) = query.get("id").filter(|id| !id.is_empty()) else {
        return error_response(StatusCode::BAD_REQUEST, "id is required");
    };
    match delete_dataset(state.db.pool(), id).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(_) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to delete dataset",
        ),
    }
}

/* ------------------------------------------------------------ scraper sink */

fn scraper_slug(raw: &str) -> String {
    let lower = raw.to_lowercase();
    let mut out = String::new();
    let mut last_underscore = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
            last_underscore = false;
        } else if !last_underscore {
            out.push('_');
            last_underscore = true;
        }
    }
    out.trim_matches('_').chars().take(SCRAPER_MAX_NAME_CHARS).collect()
}

fn bounded_cell(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return String::new();
    };
    if value.is_null() {
        return String::new();
    }
    let text = match value {
        Value::String(s) => s.clone(),
        other => js_string_opt(Some(other)),
    };
    text.chars().take(SCRAPER_MAX_CELL_CHARS).collect()
}

fn scratch_content_key(values: &Map<String, Value>) -> String {
    let mut keys: Vec<&String> = values.keys().collect();
    keys.sort();
    let joined = keys
        .iter()
        .map(|key| {
            format!(
                "{}={}",
                key,
                values
                    .get(*key)
                    .map(|v| js_string_opt(Some(v)))
                    .unwrap_or_default()
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let mut hash: u32 = 0x811c_9dc5;
    for unit in joined.encode_utf16() {
        hash ^= unit as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("r{hash:08x}")
}

async fn post_scraper_dataset(
    State(state): State<DatasetsState>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body: Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(_) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to store the collected rows",
            )
        }
    };
    let raw_name = body_string(&body, "name").unwrap_or_default();
    let name = scraper_slug(raw_name.trim());
    if name.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "A dataset name is required");
    }
    let Some(raw_columns) = body.get("columns").and_then(Value::as_array) else {
        return error_response(StatusCode::BAD_REQUEST, "At least one column is required");
    };
    if raw_columns.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "At least one column is required");
    }
    let Some(raw_rows) = body.get("rows").and_then(Value::as_array) else {
        return error_response(StatusCode::BAD_REQUEST, "rows must be a list");
    };
    if raw_rows.len() > SCRAPER_MAX_ROWS {
        return error_response(
            StatusCode::BAD_REQUEST,
            &format!("At most {SCRAPER_MAX_ROWS} rows can be stored in one collection"),
        );
    }
    let mut columns: Vec<String> = Vec::new();
    for raw in raw_columns {
        let column = match raw {
            Value::Null => String::new(),
            other => js_string_opt(Some(other)),
        }
        .trim()
        .to_string();
        if column.is_empty() || column == RECORD_KEY_FIELD || columns.contains(&column) {
            continue;
        }
        if columns.len() >= SCRAPER_MAX_COLUMNS {
            break;
        }
        columns.push(column);
    }
    if columns.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "No usable columns");
    }

    let mut mapped_rows: Vec<Value> = Vec::with_capacity(raw_rows.len());
    for raw_row in raw_rows {
        let mut values = Map::new();
        for column in &columns {
            let cell = raw_row.get(column).and_then(|v| {
                if v.is_null() {
                    None
                } else {
                    Some(v)
                }
            });
            values.insert(column.clone(), json!(bounded_cell(cell)));
        }
        let key = scratch_content_key(&values);
        values.insert(RECORD_KEY_FIELD.to_string(), json!(key));
        mapped_rows.push(Value::Object(values));
    }

    let dataset_name = format!("scraped_{name}");
    let description_parts: Vec<String> = vec![
        body_string(&body, "description")
            .unwrap_or_default()
            .trim()
            .to_string(),
        match body.get("sourceUrl") {
            Some(v) if js_truthy(v) => format!("source: {}", js_string_opt(Some(v))),
            _ => String::new(),
        },
        match body.get("purpose") {
            Some(v) if js_truthy(v) => format!("purpose: {}", js_string_opt(Some(v))),
            _ => String::new(),
        },
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let description: String = description_parts
        .join(" \u{2014} ")
        .chars()
        .take(600)
        .collect();

    let mut fields = vec![DatasetField {
        name: RECORD_KEY_FIELD.to_string(),
        field_type: "string".to_string(),
        source_path: RECORD_KEY_FIELD.to_string(),
        required: false,
        identity: true,
        unit: None,
        description: None,
    }];
    for column in &columns {
        fields.push(DatasetField {
            name: column.clone(),
            field_type: "string".to_string(),
            source_path: column.clone(),
            required: false,
            identity: false,
            unit: None,
            description: None,
        });
    }
    let schema = DatasetSchema {
        dataset: dataset_name.clone(),
        description: if description.is_empty() {
            None
        } else {
            Some(description.clone())
        },
        record_path: "rows[*]".to_string(),
        timestamp_field: None,
        fields,
    };
    let input = SaveDatasetInput {
        name: dataset_name,
        description: Some(description),
        connector_id: None,
        schema,
        pull_params: None,
        refresh_enabled: None,
        refresh_interval_min: None,
    };
    let pool = state.db.pool();
    let (dataset_id, saved_name) = match save_dataset(pool, &input).await {
        Ok(saved) => saved,
        Err(_) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Failed to store the collected rows",
            )
        }
    };
    let payload = json!({ "rows": mapped_rows });
    match ingest_records(pool, &dataset_id, &payload, SCRAPER_PROVENANCE).await {
        Ok(outcome) => {
            let mut obj = Map::new();
            obj.insert("ok".into(), json!(true));
            obj.insert(
                "dataset".into(),
                json!({ "id": dataset_id, "name": saved_name }),
            );
            obj.insert("provenance".into(), json!(SCRAPER_PROVENANCE));
            if let Value::Object(fields) = outcome.to_json() {
                for (k, v) in fields {
                    obj.insert(k, v);
                }
            }
            Json(Value::Object(obj)).into_response()
        }
        Err(_) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to store the collected rows",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    async fn setup_db() -> (JddsDb, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "be-datasets-test-{}-{}-{}.db",
            std::process::id(),
            now_ms(),
            new_id("x")
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        for sql in [
            "CREATE TABLE CustomDataset (id TEXT PRIMARY KEY, connectorId TEXT, name TEXT UNIQUE, description TEXT, recordPath TEXT DEFAULT '$', timestampField TEXT, pullParams TEXT DEFAULT '{}', refreshEnabled INTEGER DEFAULT 0, refreshIntervalMin INTEGER DEFAULT 60, lastRefreshAt TEXT, nextRefreshAt TEXT, createdAt TEXT, updatedAt TEXT)",
            "CREATE TABLE CustomDatasetField (id TEXT PRIMARY KEY, datasetId TEXT, name TEXT, fieldType TEXT, sourcePath TEXT, required INTEGER DEFAULT 0, identity INTEGER DEFAULT 0, unit TEXT, description TEXT, position INTEGER DEFAULT 0, UNIQUE(datasetId, name))",
            "CREATE TABLE CustomDatasetRecord (id TEXT PRIMARY KEY, datasetId TEXT, recordKey TEXT, \"values\" TEXT, provenance TEXT DEFAULT 'CUSTOM', retrievedAt TEXT, updatedAt TEXT, UNIQUE(datasetId, recordKey))",
            "CREATE TABLE DataConnector (id TEXT PRIMARY KEY, name TEXT, baseUrl TEXT, path TEXT, capabilities TEXT, params TEXT, headers TEXT, authScheme TEXT, authHeader TEXT, authUsername TEXT, secretEncrypted TEXT, enabled INTEGER DEFAULT 1)",
        ] {
            sqlx::query(sql).execute(db.pool()).await.unwrap();
        }
        (db, path)
    }

    async fn body_json(resp: Response) -> Value {
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn mapping_paths_coercion_and_identity() {
        let root = json!({
            "results": [
                {"sym": "AAPL", "price": "1,234.50", "ok": "yes", "when": "2026-01-02T03:04:05Z", "ignored": 1},
                {"sym": "MSFT", "price": "nope", "ok": true, "when": "2026-01-02"},
                {"sym": "AAPL", "price": "9", "ok": false, "when": "2026-01-03"}
            ]
        });
        let schema = DatasetSchema {
            dataset: "d".into(),
            description: None,
            record_path: "results[*]".into(),
            timestamp_field: None,
            fields: vec![
                DatasetField {
                    name: "symbol".into(),
                    field_type: "string".into(),
                    source_path: "sym".into(),
                    required: true,
                    identity: true,
                    unit: None,
                    description: None,
                },
                DatasetField {
                    name: "price".into(),
                    field_type: "number".into(),
                    source_path: "price".into(),
                    required: true,
                    identity: false,
                    unit: None,
                    description: None,
                },
                DatasetField {
                    name: "ok".into(),
                    field_type: "boolean".into(),
                    source_path: "ok".into(),
                    required: false,
                    identity: false,
                    unit: None,
                    description: None,
                },
                DatasetField {
                    name: "ts".into(),
                    field_type: "datetime".into(),
                    source_path: "when".into(),
                    required: false,
                    identity: false,
                    unit: None,
                    description: None,
                },
            ],
        };
        let outcome = map_response_detailed(&root, &schema);
        // Second record rejected (price "nope"); third dedupes first by symbol.
        assert_eq!(outcome.extracted, 3);
        assert_eq!(outcome.rejected_required, 1);
        assert_eq!(outcome.rejected_identity, 0);
        assert_eq!(outcome.deduped, 1);
        assert_eq!(outcome.records.len(), 1);
        let record = &outcome.records[0];
        assert_eq!(record.record_key, "AAPL");
        assert_eq!(record.values.get("price"), Some(&json!(9)));
        assert_eq!(record.values.get("ok"), Some(&json!(false)));
        assert_eq!(
            record.values.get("ts"),
            Some(&json!("2026-01-03T00:00:00.000Z"))
        );
        let extracted = extract_records(&json!({"a": {"b": 1}}), "$");
        assert_eq!(extracted.len(), 1);
        let extracted_single = extract_records(&json!({"item": {"x": 1}}), "item");
        assert_eq!(extracted_single, vec![json!({"x": 1})]);
        assert_eq!(parse_path("results[*]"), vec!["results", "*"]);
    }

    #[test]
    fn scraper_slug_and_content_key_are_stable() {
        assert_eq!(scraper_slug(" My Table / 2026! "), "my_table_2026");
        let mut values = Map::new();
        values.insert("b".into(), json!("2"));
        values.insert("a".into(), json!("1"));
        let key1 = scratch_content_key(&values);
        let key2 = scratch_content_key(&values);
        assert_eq!(key1, key2);
        assert!(key1.starts_with('r') && key1.len() == 9);
    }

    #[tokio::test]
    async fn dataset_crud_mapping_ingest_and_delete() {
        let (db, path) = setup_db().await;
        let state = DatasetsState { db: db.clone() };
        let mut headers = HeaderMap::new();
        headers.insert("host", HeaderValue::from_static("localhost:3100"));

        // Create.
        let create_body = json!({
            "name": " Prices ",
            "description": "sample set",
            "pullParams": {"symbol": "AAPL"},
            "refreshEnabled": true,
            "refreshIntervalMin": 2,
            "schema": {
                "recordPath": "results[*]",
                "fields": [
                    {"name": "symbol", "type": "string", "sourcePath": "sym", "identity": true, "required": true},
                    {"name": "price", "type": "number", "sourcePath": "price"},
                    {"name": "ts", "type": "datetime", "sourcePath": "ts"}
                ]
            }
        });
        let resp = post_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(create_body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::CREATED);
        let created = body_json(resp).await;
        let dataset_id = created["dataset"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["dataset"]["name"], "Prices");

        // List contains clamped refreshInterval and fieldCount.
        let resp = get_datasets(State(state.clone()), Query(HashMap::new())).await;
        let listed = body_json(resp).await;
        assert_eq!(listed["datasets"][0]["refreshIntervalMin"], 5);
        assert_eq!(listed["datasets"][0]["fieldCount"], 3);
        assert_eq!(listed["datasets"][0]["recordCount"], 0);

        // Inline payload ingest.
        let put_body = json!({
            "datasetId": dataset_id,
            "payload": {
                "results": [
                    {"sym": "AAPL", "price": "10.5", "ts": "2026-01-02T00:00:00Z"},
                    {"sym": "MSFT", "price": "20", "ts": "2026-01-02"},
                    {"sym": "AAPL", "price": "10.5", "ts": "2026-01-02T00:00:00Z"}
                ]
            }
        });
        let resp = put_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(put_body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let ingested = body_json(resp).await;
        assert_eq!(ingested["ok"], true);
        assert_eq!(ingested["written"], 2);
        assert_eq!(ingested["deduped"], 1);
        assert_eq!(ingested["provenance"], "CUSTOM");

        // Re-ingest same payload: upsert, not duplicate.
        let resp = put_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(put_body.to_string()),
        )
        .await;
        let ingested2 = body_json(resp).await;
        assert_eq!(ingested2["written"], 2);

        // Fetch dataset + records.
        let mut query = HashMap::new();
        query.insert("id".to_string(), dataset_id.clone());
        let resp = get_datasets(State(state.clone()), Query(query.clone())).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let fetched = body_json(resp).await;
        assert_eq!(fetched["dataset"]["dataset"], "Prices");
        assert_eq!(fetched["dataset"]["fields"].as_array().unwrap().len(), 3);
        let records = fetched["records"].as_array().unwrap();
        assert_eq!(records.len(), 2);
        let msft = records.iter().find(|r| r["recordKey"] == "MSFT").unwrap();
        assert_eq!(msft["values"]["price"], 20);

        // Connector pull errors: no connector attached -> 400 invalid_config.
        let pull_body = json!({"datasetId": dataset_id});
        let resp = put_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(pull_body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let err = body_json(resp).await;
        assert_eq!(err["code"], "invalid_config");
        assert!(err["error"]
            .as_str()
            .unwrap()
            .contains("no connector attached"));

        // Unknown dataset inline -> 500 (matches TS outer catch).
        let resp = put_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"datasetId": "nope", "payload": {}}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        // Bad schema -> 400.
        let resp = post_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(
                json!({"name": "x", "schema": {"recordPath": "a[*]", "fields": [{"name": "a", "sourcePath": "a"}]}})
                    .to_string(),
            ),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            body_json(resp).await["error"],
            "Mark at least one field as the record identity (for deduplication)"
        );

        // Missing dataset -> 404.
        let resp = get_datasets(
            State(state.clone()),
            Query(HashMap::from([("id".to_string(), "missing".into())])),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // Delete.
        let resp =
            delete_dataset_route(State(state.clone()), headers.clone(), Query(query.clone())).await;
        assert_eq!(resp.status(), StatusCode::OK);
        let resp = get_datasets(State(state.clone()), Query(query)).await;
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        // Deleting again -> 500 (Prisma throws on missing).
        let mut q = HashMap::new();
        q.insert("id".to_string(), dataset_id.clone());
        let resp = delete_dataset_route(State(state.clone()), headers.clone(), Query(q)).await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);

        // Scraper sink: validates, stores with SCRAPER provenance, stable keys.
        let resp = post_scraper_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(json!({"name": "not here"}).to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let scrape_body = json!({
            "name": "My Table",
            "description": "quarterly",
            "sourceUrl": "https://example.com/table",
            "columns": ["Symbol", "Value", "record_key", "Symbol", ""],
            "rows": [
                {"Symbol": "AAPL", "Value": "10", "record_key": "hack"},
                {"Symbol": "MSFT", "Value": "20"}
            ]
        });
        let resp = post_scraper_dataset(
            State(state.clone()),
            headers.clone(),
            Bytes::from(scrape_body.to_string()),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let scraped = body_json(resp).await;
        assert_eq!(scraped["ok"], true);
        assert_eq!(scraped["dataset"]["name"], "scraped_my_table");
        assert_eq!(scraped["provenance"], "SCRAPER");
        assert_eq!(scraped["written"], 2);
        let scraped_id = scraped["dataset"]["id"].as_str().unwrap().to_string();
        let mut q2 = HashMap::new();
        q2.insert("id".to_string(), scraped_id);
        let resp = get_datasets(State(state.clone()), Query(q2)).await;
        let fetched = body_json(resp).await;
        assert_eq!(
            fetched["dataset"]["description"],
            "quarterly — source: https://example.com/table"
        );
        let records = fetched["records"].as_array().unwrap();
        assert_eq!(records.len(), 2);
        assert!(records.iter().all(|r| r["provenance"] == "SCRAPER"));
        assert!(records
            .iter()
            .all(|r| r["values"]["record_key"].as_str().unwrap().starts_with('r')));
        assert!(records
            .iter()
            .all(|r| r["values"].get("record_key") != Some(&json!("hack"))));

        db.pool().close().await;
        let _ = std::fs::remove_file(path);
    }
}
