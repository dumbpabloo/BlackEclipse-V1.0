//! Process supervisor for the BlackEclipse Python FastAPI harness sidecar.
//!
//! Responsibilities:
//! - Honor the `HARNESS_PY_URL` remote split-brain guard (never spawn locally
//!   when the operator explicitly configured a remote target).
//! - Coalesce concurrent `ensure()` calls onto a single health probe / spawn.
//! - On Windows, attach the spawned Python process to a `JobObject` configured
//!   with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so orphans cannot linger and
//!   hold ports `8767`/`8768` or lock `agent-memory.db`.
//! - Fail honestly (`SupervisorError::RuntimeUnavailable`) — never simulate an agent.

pub mod discovery;
pub mod job;

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use be_core::HarnessTarget;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use crate::job::JobObject;

/// Configuration for supervising the Python harness sidecar.
#[derive(Debug, Clone)]
pub struct SupervisorConfig {
    pub target: HarnessTarget,
    /// Optional command + args to launch uvicorn (e.g. `python.exe -m uvicorn ...`).
    /// When `None`, the supervisor only probes health and refuses to spawn.
    pub launch: Option<LaunchSpec>,
    /// Optional `X-Harness-Operator` header value for protected health endpoints.
    pub operator_token: Option<String>,
    /// Short TTL cache so bursts of requests share one health probe.
    pub health_cache_ttl: Duration,
    /// Timeout for an individual `/health` HTTP request.
    pub probe_timeout: Duration,
    /// Maximum time to wait for a newly spawned sidecar to answer `/health`.
    pub start_timeout: Duration,
}

#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub working_dir: PathBuf,
    pub env: Vec<(String, String)>,
}

impl SupervisorConfig {
    pub fn probe_only(target: HarnessTarget) -> Self {
        Self {
            target,
            launch: None,
            operator_token: None,
            health_cache_ttl: Duration::from_secs(5),
            probe_timeout: Duration::from_secs(3),
            start_timeout: Duration::from_secs(30),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeState {
    Healthy,
    Unavailable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthSnapshot {
    pub state: RuntimeState,
    pub base_url: String,
    pub remote: bool,
    pub managed_pid: Option<u32>,
    pub detail: Option<String>,
}

#[derive(Debug, Error)]
pub enum SupervisorError {
    #[error("python runtime unavailable at {url}: {reason}")]
    RuntimeUnavailable { url: String, reason: String },
    #[error("failed to spawn python runtime: {0}")]
    SpawnFailed(#[from] std::io::Error),
}

struct ManagedChild {
    child: Child,
    pid: Option<u32>,
    // Dropping this JobObject terminates the entire process tree on Windows.
    _job: JobObject,
}

struct InnerState {
    managed: Option<ManagedChild>,
    last_healthy: Option<Instant>,
}

/// Thread-safe, coalescing supervisor for the Python harness sidecar.
#[derive(Clone)]
pub struct PythonSupervisor {
    config: Arc<SupervisorConfig>,
    client: reqwest::Client,
    state: Arc<Mutex<InnerState>>,
}

impl PythonSupervisor {
    pub fn new(config: SupervisorConfig) -> Self {
        let client = reqwest::Client::builder()
            .timeout(config.probe_timeout)
            .build()
            .expect("reqwest client builder");
        Self {
            config: Arc::new(config),
            client,
            state: Arc::new(Mutex::new(InnerState {
                managed: None,
                last_healthy: None,
            })),
        }
    }

    pub fn target(&self) -> &HarnessTarget {
        &self.config.target
    }

    /// Ensure the Python harness is healthy, spawning it once if configured
    /// and local. Concurrent callers coalesce on the internal mutex.
    pub async fn ensure(&self) -> Result<HealthSnapshot, SupervisorError> {
        let mut guard = self.state.lock().await;

        if let Some(last) = guard.last_healthy {
            if last.elapsed() < self.config.health_cache_ttl {
                return Ok(HealthSnapshot {
                    state: RuntimeState::Healthy,
                    base_url: self.config.target.base_url.clone(),
                    remote: self.config.target.remote,
                    managed_pid: guard.managed.as_ref().and_then(|m| m.pid),
                    detail: Some("cached".to_string()),
                });
            }
        }

        if self.probe_health().await {
            guard.last_healthy = Some(Instant::now());
            return Ok(HealthSnapshot {
                state: RuntimeState::Healthy,
                base_url: self.config.target.base_url.clone(),
                remote: self.config.target.remote,
                managed_pid: guard.managed.as_ref().and_then(|m| m.pid),
                detail: Some("probed".to_string()),
            });
        }

        // Split-brain guard: never spawn a local sidecar for an explicit remote URL.
        if !self.config.target.should_spawn_local() {
            guard.last_healthy = None;
            return Err(SupervisorError::RuntimeUnavailable {
                url: self.config.target.base_url.clone(),
                reason: "remote HARNESS_PY_URL did not answer /health (local spawn disabled)"
                    .to_string(),
            });
        }

        let Some(spec) = self.config.launch.as_ref() else {
            guard.last_healthy = None;
            return Err(SupervisorError::RuntimeUnavailable {
                url: self.config.target.base_url.clone(),
                reason: "no launch command configured and /health did not respond".to_string(),
            });
        };

        // Reap any previous dead child before spawning a replacement.
        if let Some(prev) = guard.managed.as_mut() {
            if let Ok(Some(status)) = prev.child.try_wait() {
                tracing::warn!(
                    pid = ?prev.pid,
                    status = %status,
                    "managed python harness sidecar exited unexpectedly; respawning"
                );
                guard.managed = None;
            }
        }

        if guard.managed.is_none() {
            let spawned = spawn_with_job(spec)?;
            tracing::info!(
                pid = ?spawned.pid,
                url = %self.config.target.base_url,
                "spawned managed python harness sidecar"
            );
            guard.managed = Some(spawned);
        }

        let deadline = Instant::now() + self.config.start_timeout;
        while Instant::now() < deadline {
            if let Some(m) = guard.managed.as_mut() {
                if let Ok(Some(status)) = m.child.try_wait() {
                    guard.managed = None;
                    guard.last_healthy = None;
                    return Err(SupervisorError::RuntimeUnavailable {
                        url: self.config.target.base_url.clone(),
                        reason: format!("python sidecar exited early with status {status}"),
                    });
                }
            }

            if self.probe_health().await {
                guard.last_healthy = Some(Instant::now());
                return Ok(HealthSnapshot {
                    state: RuntimeState::Healthy,
                    base_url: self.config.target.base_url.clone(),
                    remote: false,
                    managed_pid: guard.managed.as_ref().and_then(|m| m.pid),
                    detail: Some("started".to_string()),
                });
            }

            tokio::time::sleep(Duration::from_millis(150)).await;
        }

        guard.last_healthy = None;
        Err(SupervisorError::RuntimeUnavailable {
            url: self.config.target.base_url.clone(),
            reason: format!(
                "timed out after {:?} waiting for /health",
                self.config.start_timeout
            ),
        })
    }

    /// Perform a single non-spawning health probe.
    pub async fn status(&self) -> HealthSnapshot {
        let managed_pid = {
            let guard = self.state.lock().await;
            guard.managed.as_ref().and_then(|m| m.pid)
        };
        if self.probe_health().await {
            HealthSnapshot {
                state: RuntimeState::Healthy,
                base_url: self.config.target.base_url.clone(),
                remote: self.config.target.remote,
                managed_pid,
                detail: Some("probed".to_string()),
            }
        } else {
            HealthSnapshot {
                state: RuntimeState::Unavailable,
                base_url: self.config.target.base_url.clone(),
                remote: self.config.target.remote,
                managed_pid,
                detail: Some("unreachable".to_string()),
            }
        }
    }

    /// Gracefully terminate any managed Python sidecar and drop its Job Object.
    pub async fn shutdown(&self) {
        let mut guard = self.state.lock().await;
        guard.last_healthy = None;
        if let Some(mut managed) = guard.managed.take() {
            let _ = managed.child.kill().await;
            let _ = managed.child.wait().await;
            // `_job` drops here, closing the Windows Job Object handle.
        }
    }

    async fn probe_health(&self) -> bool {
        // `/health/live` is the constant-time readiness probe; `/health` is a
        // diagnostic document that probes providers/code-intel/security and can
        // take seconds on a cold or large install (which caused false 503s).
        let url = format!("{}/health/live", self.config.target.base_url.trim_end_matches('/'));
        let mut req = self.client.get(url);
        if let Some(tok) = self.config.operator_token.as_deref() {
            req = req.header("X-Harness-Operator", tok);
        }
        matches!(req.send().await, Ok(resp) if resp.status().is_success())
    }
}

fn open_sidecar_log(spec: &LaunchSpec) -> Option<(Stdio, Stdio)> {
    let base = spec
        .env
        .iter()
        .find(|(k, _)| k == "BE_DATA_DIR")
        .map(|(_, v)| PathBuf::from(v))
        .unwrap_or_else(|| spec.working_dir.clone());
    let logs_dir = base.join("logs");
    std::fs::create_dir_all(&logs_dir).ok()?;
    let log_path = logs_dir.join("python-harness.log");
    // Rotate if log exceeds 10 MB so disk usage stays bounded.
    if let Ok(meta) = std::fs::metadata(&log_path) {
        if meta.len() > 10 * 1024 * 1024 {
            let prev_path = logs_dir.join("python-harness.prev.log");
            let _ = std::fs::rename(&log_path, &prev_path);
        }
    }
    let stdout_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .ok()?;
    let stderr_file = stdout_file.try_clone().ok()?;
    Some((Stdio::from(stdout_file), Stdio::from(stderr_file)))
}

fn spawn_with_job(spec: &LaunchSpec) -> Result<ManagedChild, SupervisorError> {
    let job = JobObject::new_kill_on_close()?;
    let (stdout_io, stderr_io) =
        open_sidecar_log(spec).unwrap_or_else(|| (Stdio::null(), Stdio::null()));
    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args)
        .current_dir(&spec.working_dir)
        .stdin(Stdio::null())
        .stdout(stdout_io)
        .stderr(stderr_io)
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW prevents a flashing console window on desktop boot.
        cmd.creation_flags(0x0800_0000);
    }

    #[cfg(unix)]
    {
        // Place the sidecar in its own process group so JobObject::drop can
        // terminate the whole tree cleanly without leaving orphaned workers.
        cmd.process_group(0);
    }

    for (k, v) in &spec.env {
        cmd.env(k, v);
    }

    let child = cmd.spawn()?;
    let pid = child.id();
    if let Some(raw_pid) = pid {
        job.assign_pid(raw_pid)?;
    }

    Ok(ManagedChild {
        child,
        pid,
        _job: job,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::get, Json, Router};
    use serde_json::json;
    use tokio::net::TcpListener;

    async fn spawn_mock_health() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = Router::new().route("/health/live", get(|| async { Json(json!({"status": "ok"})) }));
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn probes_healthy_server_and_caches_result() {
        let url = spawn_mock_health().await;
        let target = HarnessTarget::from_explicit_url(&url).unwrap();
        let sup = PythonSupervisor::new(SupervisorConfig::probe_only(target));

        let first = sup.ensure().await.unwrap();
        assert_eq!(first.state, RuntimeState::Healthy);
        assert_eq!(first.detail.as_deref(), Some("probed"));

        let second = sup.ensure().await.unwrap();
        assert_eq!(second.state, RuntimeState::Healthy);
        assert_eq!(second.detail.as_deref(), Some("cached"));
    }

    #[tokio::test]
    async fn remote_target_never_spawns_local_process() {
        let target = HarnessTarget::from_explicit_url("http://127.0.0.1:1").unwrap();
        let mut cfg = SupervisorConfig::probe_only(target);
        cfg.probe_timeout = Duration::from_millis(200);
        let sup = PythonSupervisor::new(cfg);

        let err = sup.ensure().await.unwrap_err();
        assert!(err.to_string().contains("local spawn disabled"));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_job_object_terminates_child_on_drop() {
        let job = JobObject::new_kill_on_close().unwrap();
        let mut child = Command::new("cmd")
            .args(["/C", "timeout /T 30 /NOBREAK >NUL"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let pid = child.id().unwrap();
        job.assign_pid(pid).unwrap();

        // Dropping the job object must terminate the assigned child process.
        drop(job);

        let status = tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .expect("child should exit when job object closes")
            .unwrap();
        assert!(!status.success() || status.code().is_some());
    }
}
