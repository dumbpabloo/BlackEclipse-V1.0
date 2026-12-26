//! Native workflow schedule routes:
//! - `GET/POST /api/workflows/{id}/schedules`
//! - `PATCH/DELETE /api/workflow-schedules/{sid}`
//! - `POST /api/workflow-schedules/{sid}/run`
//! - `POST /api/workflow-schedules/tick`
//!
//! Mirrors `schedule-store.ts`, `schedule-tick.ts`, `cron.ts` and the former
//! Next routes: cron expression + IANA timezone precomputed into `nextRunAt`,
//! CAS-claimed due fires, missed-fire coalesce/skip policy and run outcome
//! reconciliation.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use be_db::JddsDb;
use be_supervisor::PythonSupervisor;
use serde_json::{json, Map, Value};
use sqlx::{Row, SqlitePool};

use crate::cron_time::{is_valid_cron, next_run_ms, validate_timezone};
use crate::guard;
use crate::journal_trades::{iso_from_ms, iso_now, new_id, now_ms, parse_ms};
use crate::model_settings::ModelSettingsService;
use crate::workflow_runs::{
    load_workflow, start_test_run, WorkflowRunsState,
};

const SCHEDULE_SELECT: &str = "SELECT id, workflowId, nodeId, name, cron, timezone, enabled, catchUp, version, lastRunAt, lastRunId, lastStatus, lastError, nextRunAt, createdAt, updatedAt FROM WorkflowSchedule";
const GRACE_MS: i64 = 120_000;

#[derive(Clone)]
struct SchedulesState {
    db: JddsDb,
    python_base: String,
    service: ModelSettingsService,
    supervisor: PythonSupervisor,
}

impl SchedulesState {
    fn runs_state(&self) -> WorkflowRunsState {
        WorkflowRunsState {
            db: self.db.clone(),
            python_base: self.python_base.clone(),
            service: self.service.clone(),
            supervisor: self.supervisor.clone(),
        }
    }
}

pub fn build_workflow_schedules_router(
    db: JddsDb,
    python_base: String,
    service: ModelSettingsService,
    supervisor: PythonSupervisor,
) -> Router {
    Router::new()
        .route(
            "/api/workflows/{id}/schedules",
            axum::routing::get(list_schedules_route).post(create_schedule_route),
        )
        .route(
            "/api/workflow-schedules/{sid}",
            axum::routing::patch(update_schedule_route).delete(delete_schedule_route),
        )
        .route(
            "/api/workflow-schedules/{sid}/run",
            post(run_schedule_route),
        )
        .route("/api/workflow-schedules/tick", post(tick_route))
        .with_state(SchedulesState {
            db,
            python_base,
            service,
            supervisor,
        })
}

/// Native 60-second schedule ticker (replaces the Next instrumentation timer).
pub fn spawn_schedule_scheduler(
    db: JddsDb,
    python_base: String,
    service: ModelSettingsService,
    supervisor: PythonSupervisor,
) {
    let state = SchedulesState {
        db,
        python_base,
        service,
        supervisor,
    };
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            if let Ok(outcomes) = run_due_schedules(&state, now_ms()).await {
                if !outcomes.is_empty() {
                    eprintln!("[be-server] workflow schedules ticked: {}", outcomes.len());
                }
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

#[derive(Clone, Debug)]
struct ScheduleRecord {
    id: String,
    workflow_id: String,
    node_id: Option<String>,
    name: String,
    cron: String,
    timezone: String,
    enabled: bool,
    catch_up: String,
    version: Option<i64>,
    last_run_at: Option<String>,
    last_run_id: Option<String>,
    last_status: Option<String>,
    last_error: Option<String>,
    next_run_at: Option<String>,
    created_at: String,
    updated_at: String,
}

fn norm_iso(raw: Option<String>) -> Option<String> {
    raw.map(|s| {
        if let Some(ms) = parse_ms(&s) {
            iso_from_ms(ms)
        } else {
            s
        }
    })
}

fn row_to_record(row: &sqlx::sqlite::SqliteRow) -> ScheduleRecord {
    ScheduleRecord {
        id: row.get("id"),
        workflow_id: row.get("workflowId"),
        node_id: row.get("nodeId"),
        name: row.get("name"),
        cron: row.get("cron"),
        timezone: row.get("timezone"),
        enabled: row.get::<i64, _>("enabled") != 0,
        catch_up: row.get("catchUp"),
        version: row.get("version"),
        last_run_at: norm_iso(row.get("lastRunAt")),
        last_run_id: row.get("lastRunId"),
        last_status: row.get("lastStatus"),
        last_error: row.get("lastError"),
        next_run_at: norm_iso(row.get("nextRunAt")),
        created_at: norm_iso(Some(row.get("createdAt"))).unwrap_or_default(),
        updated_at: norm_iso(Some(row.get("updatedAt"))).unwrap_or_default(),
    }
}

impl ScheduleRecord {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "workflowId": self.workflow_id,
            "nodeId": self.node_id,
            "name": self.name,
            "cron": self.cron,
            "timezone": self.timezone,
            "enabled": self.enabled,
            "catchUp": if self.catch_up == "coalesce" { "coalesce" } else { "skip" },
            "version": self.version,
            "lastRunAt": self.last_run_at,
            "lastRunId": self.last_run_id,
            "lastStatus": self.last_status,
            "lastError": self.last_error,
            "nextRunAt": self.next_run_at,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        })
    }
}

async fn load_schedule(pool: &SqlitePool, id: &str) -> Result<Option<ScheduleRecord>, String> {
    let row = sqlx::query(&format!("{SCHEDULE_SELECT} WHERE id = ?1 LIMIT 1"))
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(row.as_ref().map(row_to_record))
}

async fn list_schedules_db(
    pool: &SqlitePool,
    workflow_id: &str,
) -> Result<Vec<ScheduleRecord>, String> {
    let rows = sqlx::query(&format!(
        "{SCHEDULE_SELECT} WHERE workflowId = ?1 ORDER BY createdAt ASC LIMIT 200"
    ))
    .bind(workflow_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows.iter().map(row_to_record).collect())
}

struct CreateScheduleInput {
    workflow_id: String,
    node_id: Option<String>,
    name: String,
    cron: String,
    timezone: Option<String>,
    catch_up: Option<String>,
    version: Option<i64>,
    enabled: Option<bool>,
}

async fn create_schedule(
    pool: &SqlitePool,
    input: CreateScheduleInput,
) -> Result<ScheduleRecord, String> {
    if !is_valid_cron(&input.cron) {
        return Err(format!("Invalid cron expression: {}", input.cron));
    }
    let timezone = input.timezone.unwrap_or_else(|| "UTC".to_string());
    if !validate_timezone(&timezone).await {
        return Err(format!("Unknown timezone: {timezone}"));
    }
    let now_ms_v = now_ms();
    let Some(next_ms) = next_run_ms(&input.cron, &timezone, now_ms_v)
        .await
        .map_err(|e| format!("cron: {e}"))?
    else {
        return Err(
            "That expression never matches — use one that fires within 40 days.".to_string(),
        );
    };
    let id = new_id("sched");
    let now = iso_from_ms(now_ms_v);
    let next_iso = iso_from_ms(next_ms);
    let enabled = input.enabled.unwrap_or(true);
    let catch_up = if input.catch_up.as_deref() == Some("coalesce") {
        "coalesce"
    } else {
        "skip"
    };
    sqlx::query(
        r#"INSERT INTO WorkflowSchedule
           (id, workflowId, nodeId, name, cron, timezone, enabled, catchUp, version,
            lastRunAt, lastRunId, lastStatus, lastError, nextRunAt, createdAt, updatedAt)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, NULL, NULL, NULL, ?10, ?11, ?11)"#,
    )
    .bind(&id)
    .bind(&input.workflow_id)
    .bind(&input.node_id)
    .bind(&input.name)
    .bind(input.cron.trim())
    .bind(&timezone)
    .bind(if enabled { 1_i64 } else { 0_i64 })
    .bind(catch_up)
    .bind(input.version)
    .bind(if enabled { Some(next_iso) } else { None })
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    load_schedule(pool, &id)
        .await?
        .ok_or_else(|| "Schedule could not be loaded".to_string())
}

async fn update_schedule(
    pool: &SqlitePool,
    id: &str,
    body: &Map<String, Value>,
) -> Result<Option<ScheduleRecord>, String> {
    let Some(existing) = load_schedule(pool, id).await? else {
        return Ok(None);
    };
    let cron_patch = body.get("cron").and_then(Value::as_str);
    let timezone_patch = body.get("timezone").and_then(Value::as_str);
    let enabled_patch = body.get("enabled").and_then(Value::as_bool);
    let cron = cron_patch
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| existing.cron.clone());
    let timezone = timezone_patch
        .map(str::to_string)
        .unwrap_or_else(|| existing.timezone.clone());
    if cron_patch.is_some() && !is_valid_cron(&cron) {
        return Err(format!("Invalid cron expression: {cron}"));
    }
    if !validate_timezone(&timezone).await {
        return Err(format!("Unknown timezone: {timezone}"));
    }
    let enabled = enabled_patch.unwrap_or(existing.enabled);
    let recompute = cron_patch.is_some() || timezone_patch.is_some() || enabled_patch.is_some();
    let next_run_at: Option<String> = if recompute {
        if enabled {
            let Some(next_ms) = next_run_ms(&cron, &timezone, now_ms())
                .await
                .map_err(|e| format!("cron: {e}"))?
            else {
                return Err(
                    "That expression never matches — use one that fires within 40 days."
                        .to_string(),
                );
            };
            Some(iso_from_ms(next_ms))
        } else {
            None
        }
    } else {
        existing.next_run_at.clone()
    };
    let node_id = body
        .get("nodeId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(existing.node_id.clone());
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or(existing.name.clone());
    let catch_up = match body.get("catchUp").and_then(Value::as_str) {
        Some("coalesce") => "coalesce",
        Some("skip") => "skip",
        _ => existing.catch_up.as_str(),
    };
    let version: Option<i64> = match body.get("version") {
        None => existing.version,
        Some(Value::Null) => None,
        Some(v) => v.as_i64().or_else(|| existing.version),
    };
    let now = iso_now();
    sqlx::query(
        r#"UPDATE WorkflowSchedule SET
             nodeId = ?1, name = ?2, cron = ?3, timezone = ?4, enabled = ?5,
             catchUp = ?6, version = ?7, nextRunAt = ?8, updatedAt = ?9
           WHERE id = ?10"#,
    )
    .bind(&node_id)
    .bind(&name)
    .bind(&cron)
    .bind(&timezone)
    .bind(if enabled { 1_i64 } else { 0_i64 })
    .bind(catch_up)
    .bind(version)
    .bind(&next_run_at)
    .bind(&now)
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    load_schedule(pool, id).await
}

async fn delete_schedule(pool: &SqlitePool, id: &str) -> bool {
    sqlx::query("DELETE FROM WorkflowSchedule WHERE id = ?1")
        .bind(id)
        .execute(pool)
        .await
        .map(|r| r.rows_affected() > 0)
        .unwrap_or(false)
}

async fn due_schedules(pool: &SqlitePool, now_iso: &str) -> Result<Vec<ScheduleRecord>, String> {
    let rows = sqlx::query(&format!(
        "{SCHEDULE_SELECT} WHERE enabled = 1 AND nextRunAt IS NOT NULL AND nextRunAt <= ?1 ORDER BY nextRunAt ASC LIMIT 50"
    ))
    .bind(now_iso)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows.iter().map(row_to_record).collect())
}

async fn claim_schedule_fire(
    pool: &SqlitePool,
    id: &str,
    scheduled_for_ms: i64,
    now_ms_v: i64,
) -> bool {
    let Some(existing) = load_schedule(pool, id).await.ok().flatten() else {
        return false;
    };
    if !existing.enabled {
        return false;
    }
    let Some(existing_next_ms) = existing.next_run_at.as_deref().and_then(parse_ms) else {
        return false;
    };
    if existing_next_ms != scheduled_for_ms {
        return false;
    }
    let next = next_run_ms(&existing.cron, &existing.timezone, now_ms_v)
        .await
        .ok()
        .flatten()
        .map(iso_from_ms);
    let stored_next = existing.next_run_at.unwrap_or_default();
    sqlx::query(
        "UPDATE WorkflowSchedule SET nextRunAt = ?1, updatedAt = ?2 WHERE id = ?3 AND enabled = 1 AND nextRunAt = ?4",
    )
    .bind(&next)
    .bind(iso_from_ms(now_ms_v))
    .bind(id)
    .bind(&stored_next)
    .execute(pool)
    .await
    .map(|r| r.rows_affected() == 1)
    .unwrap_or(false)
}

async fn record_schedule_fire(
    pool: &SqlitePool,
    id: &str,
    run_id: Option<&str>,
    status: &str,
    error: Option<&str>,
    fired_at_ms: i64,
) -> Result<(), String> {
    let fired_iso = iso_from_ms(fired_at_ms);
    sqlx::query(
        "UPDATE WorkflowSchedule SET lastRunAt = ?1, lastRunId = ?2, lastStatus = ?3, lastError = ?4, updatedAt = ?1 WHERE id = ?5",
    )
    .bind(&fired_iso)
    .bind(run_id)
    .bind(status)
    .bind(error)
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn pause_schedule(pool: &SqlitePool, id: &str, reason: &str) -> Result<(), String> {
    sqlx::query(
        "UPDATE WorkflowSchedule SET enabled = 0, nextRunAt = NULL, lastStatus = 'error', lastError = ?1, updatedAt = ?2 WHERE id = ?3",
    )
    .bind(reason)
    .bind(iso_now())
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn record_schedule_skip(
    pool: &SqlitePool,
    id: &str,
    status: &str,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE WorkflowSchedule SET lastStatus = ?1, lastError = NULL, updatedAt = ?2 WHERE id = ?3",
    )
    .bind(status)
    .bind(iso_now())
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn record_schedule_outcome(
    pool: &SqlitePool,
    id: &str,
    status: &str,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE WorkflowSchedule SET lastStatus = ?1, lastError = NULL, updatedAt = ?2 WHERE id = ?3",
    )
    .bind(status)
    .bind(iso_now())
    .bind(id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

async fn pending_schedule_runs(
    pool: &SqlitePool,
    older_than_ms: i64,
    limit: i64,
    now_ms_v: i64,
) -> Result<Vec<ScheduleRecord>, String> {
    let threshold = iso_from_ms(now_ms_v - older_than_ms);
    let rows = sqlx::query(&format!(
        "{SCHEDULE_SELECT} WHERE lastStatus = 'started' AND lastRunId IS NOT NULL AND lastRunAt <= ?1 ORDER BY lastRunAt ASC LIMIT ?2"
    ))
    .bind(&threshold)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows.iter().map(row_to_record).collect())
}

/* ------------------------------------------------------------ tick */

fn ticking_flag() -> &'static AtomicBool {
    static FLAG: AtomicBool = AtomicBool::new(false);
    &FLAG
}

fn percent_encode(input: &str) -> String {
    let mut out = String::new();
    for b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn runtime_run_status(state: &SchedulesState, run_id: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    let url = format!(
        "{}/graphs/runs/{}",
        state.python_base.trim_end_matches('/'),
        percent_encode(run_id)
    );
    let mut req = client.get(&url);
    if let Some(token) = guard::operator_token() {
        req = req.header("X-Harness-Operator", token);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data: Value = resp.json().await.ok()?;
    data.get("run")
        .and_then(|r| r.get("status"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

async fn reconcile_outcomes(state: &SchedulesState) {
    let pool = state.db.pool();
    let Ok(pending) = pending_schedule_runs(pool, 30_000, 20, now_ms()).await else {
        return;
    };
    for schedule in pending {
        let Some(run_id) = schedule.last_run_id.as_deref() else {
            continue;
        };
        if let Some(status) = runtime_run_status(state, run_id).await {
            if matches!(status.as_str(), "succeeded" | "failed" | "cancelled") {
                let _ = record_schedule_outcome(pool, &schedule.id, &status).await;
            }
        }
    }
}

fn outcome(schedule_id: &str, workflow_id: &str, action: &str, run_id: Option<&str>, error: Option<&str>) -> Value {
    let mut obj = Map::new();
    obj.insert("scheduleId".into(), json!(schedule_id));
    obj.insert("workflowId".into(), json!(workflow_id));
    obj.insert("action".into(), json!(action));
    if let Some(run_id) = run_id {
        obj.insert("runId".into(), json!(run_id));
    }
    if let Some(error) = error {
        obj.insert("error".into(), json!(error));
    }
    Value::Object(obj)
}

async fn run_due_schedules(state: &SchedulesState, now_ms_v: i64) -> Result<Vec<Value>, String> {
    if ticking_flag().swap(true, Ordering::SeqCst) {
        return Ok(Vec::new());
    }
    struct Reset<'a>(&'a AtomicBool);
    impl Drop for Reset<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _reset = Reset(ticking_flag());
    reconcile_outcomes(state).await;
    let pool = state.db.pool();
    let now_iso = iso_from_ms(now_ms_v);
    let due = due_schedules(pool, &now_iso).await?;
    let mut outcomes = Vec::new();
    let runs_state = state.runs_state();
    for schedule in due {
        let Some(scheduled_for_ms) = schedule.next_run_at.as_deref().and_then(parse_ms) else {
            continue;
        };
        if let Some(node_id) = schedule.node_id.as_deref() {
            let workflow = match load_workflow(pool, &schedule.workflow_id, None).await {
                Ok(w) => w,
                Err(_) => {
                    outcomes.push(outcome(
                        &schedule.id,
                        &schedule.workflow_id,
                        "error",
                        None,
                        Some("Workflow could not be read; will retry next tick."),
                    ));
                    continue;
                }
            };
            let trigger_exists = workflow
                .as_ref()
                .map(|w| {
                    w.ir.get("nodes")
                        .and_then(Value::as_array)
                        .map(|nodes| {
                            nodes.iter().any(|node| {
                                node.get("id").and_then(Value::as_str) == Some(node_id)
                                    && node.get("type").and_then(Value::as_str)
                                        == Some("trigger.schedule")
                            })
                        })
                        .unwrap_or(false)
                })
                .unwrap_or(false);
            if workflow.is_none() || !trigger_exists {
                let error = "The linked trigger.schedule node was removed; schedule paused.";
                let _ = pause_schedule(pool, &schedule.id, error).await;
                outcomes.push(outcome(
                    &schedule.id,
                    &schedule.workflow_id,
                    "error",
                    None,
                    Some(error),
                ));
                continue;
            }
        }
        let claimed =
            claim_schedule_fire(pool, &schedule.id, scheduled_for_ms, now_ms_v).await;
        if !claimed {
            continue;
        }
        let late = now_ms_v - scheduled_for_ms > GRACE_MS;
        if late && schedule.catch_up.as_str() != "coalesce" {
            let _ = record_schedule_skip(pool, &schedule.id, "skipped-missed").await;
            outcomes.push(outcome(
                &schedule.id,
                &schedule.workflow_id,
                "skipped-missed",
                None,
                None,
            ));
            continue;
        }
        let result = start_test_run(
            &runs_state,
            &schedule.workflow_id,
            schedule.version,
            None,
        )
        .await;
        if result.ok {
            let run_id = result
                .run
                .as_ref()
                .and_then(|r| r.get("id"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let _ = record_schedule_fire(
                pool,
                &schedule.id,
                run_id.as_deref(),
                "started",
                None,
                now_ms_v,
            )
            .await;
            outcomes.push(outcome(
                &schedule.id,
                &schedule.workflow_id,
                "started",
                run_id.as_deref(),
                None,
            ));
        } else {
            let error = result
                .error
                .unwrap_or_else(|| "schedule fire failed".to_string());
            let _ = record_schedule_fire(
                pool,
                &schedule.id,
                None,
                "error",
                Some(&error),
                now_ms_v,
            )
            .await;
            outcomes.push(outcome(
                &schedule.id,
                &schedule.workflow_id,
                "error",
                None,
                Some(&error),
            ));
        }
    }
    Ok(outcomes)
}

async fn run_schedule_now(
    state: &SchedulesState,
    schedule_id: &str,
) -> Result<Value, String> {
    let pool = state.db.pool();
    let Some(schedule) = load_schedule(pool, schedule_id).await? else {
        return Ok(outcome(
            schedule_id,
            "",
            "error",
            None,
            Some("Schedule not found"),
        ));
    };
    let runs_state = state.runs_state();
    let result = start_test_run(
        &runs_state,
        &schedule.workflow_id,
        schedule.version,
        None,
    )
    .await;
    let now = now_ms();
    if !result.ok {
        let error = result
            .error
            .unwrap_or_else(|| "schedule fire failed".to_string());
        record_schedule_fire(pool, &schedule.id, None, "error", Some(&error), now).await?;
        return Ok(outcome(
            &schedule.id,
            &schedule.workflow_id,
            "error",
            None,
            Some(&error),
        ));
    }
    let run_id = result
        .run
        .as_ref()
        .and_then(|r| r.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string);
    record_schedule_fire(
        pool,
        &schedule.id,
        run_id.as_deref(),
        "started",
        None,
        now,
    )
    .await?;
    Ok(outcome(
        &schedule.id,
        &schedule.workflow_id,
        "started",
        run_id.as_deref(),
        None,
    ))
}

/* ------------------------------------------------------------ routes */

fn parse_body(bytes: &Bytes) -> Map<String, Value> {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

async fn list_schedules_route(
    State(state): State<SchedulesState>,
    Path(id): Path<String>,
) -> Response {
    match list_schedules_db(state.db.pool(), &id).await {
        Ok(list) => {
            let schedules: Vec<Value> = list.iter().map(ScheduleRecord::to_json).collect();
            Json(json!({ "schedules": schedules })).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Failed to list schedules"})),
        )
            .into_response(),
    }
}

async fn create_schedule_route(
    State(state): State<SchedulesState>,
    Path(workflow_id): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let cron = body
        .get("cron")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (Some(name), Some(cron)) = (name, cron) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "name and cron are required"})),
        )
            .into_response();
    };
    match load_workflow(state.db.pool(), &workflow_id, None).await {
        Ok(Some(_)) => {}
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Workflow not found"})),
            )
                .into_response();
        }
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": err})),
            )
                .into_response();
        }
    }
    let node_id = body
        .get("nodeId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let version = body.get("version").and_then(Value::as_i64);
    let enabled = body.get("enabled").and_then(Value::as_bool);
    let input = CreateScheduleInput {
        workflow_id,
        node_id,
        name,
        cron,
        timezone: body
            .get("timezone")
            .and_then(Value::as_str)
            .map(str::to_string),
        catch_up: body
            .get("catchUp")
            .and_then(Value::as_str)
            .map(str::to_string),
        version,
        enabled,
    };
    match create_schedule(state.db.pool(), input).await {
        Ok(record) => (
            StatusCode::CREATED,
            Json(json!({"schedule": record.to_json()})),
        )
            .into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    }
}

async fn update_schedule_route(
    State(state): State<SchedulesState>,
    Path(sid): Path<String>,
    headers: HeaderMap,
    bytes: Bytes,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    let body = parse_body(&bytes);
    match update_schedule(state.db.pool(), &sid, &body).await {
        Ok(Some(record)) => Json(json!({"schedule": record.to_json()})).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Schedule not found"})),
        )
            .into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({"error": err}))).into_response(),
    }
}

async fn delete_schedule_route(
    State(state): State<SchedulesState>,
    Path(sid): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    if delete_schedule(state.db.pool(), &sid).await {
        Json(json!({"success": true})).into_response()
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(json!({"error": "Schedule not found"})),
        )
            .into_response()
    }
}

async fn run_schedule_route(
    State(state): State<SchedulesState>,
    Path(sid): Path<String>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    match run_schedule_now(&state, &sid).await {
        Ok(outcome_value) => {
            if outcome_value.get("action").and_then(Value::as_str) == Some("error") {
                let error = outcome_value
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("The run did not start");
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error": error})),
                )
                    .into_response()
            } else {
                (
                    StatusCode::CREATED,
                    Json(json!({"outcome": outcome_value})),
                )
                    .into_response()
            }
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": err})),
        )
            .into_response(),
    }
}

async fn tick_route(
    State(state): State<SchedulesState>,
    headers: HeaderMap,
) -> Response {
    if let Err((status, body)) = guard::mutation_allowed(&headers) {
        return (status, body).into_response();
    }
    match run_due_schedules(&state, now_ms()).await {
        Ok(outcomes) => Json(json!({"outcomes": outcomes})).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": "Tick failed"})),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn creates_updates_deletes_and_claims_schedules() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let path = std::env::temp_dir().join(format!(
            "be-workflow-schedules-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query("CREATE TABLE WorkflowSchedule (id TEXT PRIMARY KEY, workflowId TEXT, nodeId TEXT, name TEXT, cron TEXT, timezone TEXT, enabled INTEGER, catchUp TEXT, version INTEGER, lastRunAt TEXT, lastRunId TEXT, lastStatus TEXT, lastError TEXT, nextRunAt TEXT, createdAt TEXT, updatedAt TEXT)")
            .execute(db.pool())
            .await
            .unwrap();
        let pool = db.pool();
        let invalid = create_schedule(
            pool,
            CreateScheduleInput {
                workflow_id: "wf".into(),
                node_id: None,
                name: "bad".into(),
                cron: "not cron".into(),
                timezone: None,
                catch_up: None,
                version: None,
                enabled: None,
            },
        )
        .await
        .unwrap_err();
        assert!(invalid.contains("Invalid cron expression"));
        let bad_tz = create_schedule(
            pool,
            CreateScheduleInput {
                workflow_id: "wf".into(),
                node_id: None,
                name: "bad tz".into(),
                cron: "* * * * *".into(),
                timezone: Some("Not/AZone".into()),
                catch_up: None,
                version: None,
                enabled: None,
            },
        )
        .await
        .unwrap_err();
        assert!(bad_tz.contains("Unknown timezone"));

        let created = create_schedule(
            pool,
            CreateScheduleInput {
                workflow_id: "wf".into(),
                node_id: Some("n1".into()),
                name: "Every minute".into(),
                cron: " * * * * * ".into(),
                timezone: Some("UTC".into()),
                catch_up: Some("coalesce".into()),
                version: Some(2),
                enabled: Some(true),
            },
        )
        .await
        .unwrap();
        assert_eq!(created.name, "Every minute");
        assert_eq!(created.cron, "* * * * *");
        assert_eq!(created.catch_up, "coalesce");
        assert!(created.next_run_at.is_some());
        let list = list_schedules_db(pool, "wf").await.unwrap();
        assert_eq!(list.len(), 1);

        // Due now -> claim advances nextRunAt exactly once.
        let schedule_id = created.id.clone();
        let scheduled_ms = parse_ms(created.next_run_at.as_deref().unwrap()).unwrap();
        sqlx::query("UPDATE WorkflowSchedule SET nextRunAt = ?1 WHERE id = ?2")
            .bind(iso_from_ms(0))
            .bind(&schedule_id)
            .execute(pool)
            .await
            .unwrap();
        let due = due_schedules(pool, &iso_now()).await.unwrap();
        assert_eq!(due.len(), 1);
        assert!(claim_schedule_fire(pool, &schedule_id, 0, now_ms()).await);
        assert!(!claim_schedule_fire(pool, &schedule_id, 0, now_ms()).await);
        let after = load_schedule(pool, &schedule_id).await.unwrap().unwrap();
        assert!(after.next_run_at.is_some());

        // Update name + disable clears nextRunAt.
        let updated = update_schedule(
            pool,
            &schedule_id,
            &json!({"name": "Renamed", "enabled": false, "version": null})
                .as_object()
                .unwrap()
                .clone(),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(updated.name, "Renamed");
        assert_eq!(updated.enabled, false);
        assert!(updated.next_run_at.is_none());
        assert!(updated.version.is_none());

        // Missing update returns None; delete returns true then false.
        assert!(update_schedule(pool, "missing", &Map::new()).await.unwrap().is_none());
        assert!(delete_schedule(pool, &schedule_id).await);
        assert!(!delete_schedule(pool, &schedule_id).await);
        let _ = scheduled_ms;

        pool.close().await;
        drop(db);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn schedule_record_and_outcome_shapes_match_contract() {
        let record = ScheduleRecord {
            id: "s1".into(),
            workflow_id: "wf".into(),
            node_id: None,
            name: "Nightly".into(),
            cron: "0 2 * * *".into(),
            timezone: "UTC".into(),
            enabled: true,
            catch_up: "weird".into(),
            version: None,
            last_run_at: None,
            last_run_id: None,
            last_status: None,
            last_error: None,
            next_run_at: None,
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        };
        let json = record.to_json();
        assert_eq!(json["catchUp"], "skip");
        assert_eq!(json["nodeId"], Value::Null);
        let started = outcome("s1", "wf", "started", Some("run1"), None);
        assert_eq!(started["action"], "started");
        assert_eq!(started["runId"], "run1");
        assert!(started.get("error").is_none());
        let err = outcome("s1", "wf", "error", None, Some("boom"));
        assert_eq!(err["error"], "boom");
        assert!(err.get("runId").is_none());
    }
}
