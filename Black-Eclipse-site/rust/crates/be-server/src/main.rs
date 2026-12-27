//! BlackEclipse unified native loopback server (`be-server`).

use std::path::PathBuf;
use std::time::Duration;

use be_core::AppConfig;
use be_db::JddsDb;
use be_secrets::SecretVault;
use be_server::{build_app, ServerDeps};
use be_supervisor::{PythonSupervisor, SupervisorConfig};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() {
    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let cfg = AppConfig::from_env_with_root(&root).unwrap_or_else(|err| {
        eprintln!("[be-server] configuration error: {err}");
        std::process::exit(1);
    });

    let db = if cfg.jdds_db_path.is_file() {
        match JddsDb::open(&cfg.jdds_db_path, false).await {
            Ok(db) => {
                eprintln!("[be-server] opened JDdS at {}", cfg.jdds_db_path.display());
                Some(db)
            }
            Err(err) => {
                eprintln!("[be-server] warning: failed to open JDdS ({err})");
                None
            }
        }
    } else {
        eprintln!(
            "[be-server] JDdS not found at {} — starting without /api/db routes",
            cfg.jdds_db_path.display()
        );
        None
    };

    let vault = SecretVault::for_channel(cfg.channel);
    let vault_env = vault.export_for_sidecar().unwrap_or_default();
    if !vault_env.is_empty() {
        eprintln!(
            "[be-server] loaded {} provider key(s) from OS credential vault",
            vault_env.len()
        );
    }

    let auto_spawn = std::env::var("BE_AUTO_SPAWN_PYTHON")
        .ok()
        .map(|v| matches!(v.trim(), "1" | "true" | "TRUE"))
        .unwrap_or(false);

    let mut sup_cfg = SupervisorConfig::probe_only(cfg.harness.clone());
    sup_cfg.operator_token = cfg.operator_token.clone();
    // Loopback probe timeout: 2 s avoids false-unhealthy flips during busy
    // Python GC / prompt-serialization ticks while staying snappy when offline.
    sup_cfg.probe_timeout = Duration::from_secs(2);
    if auto_spawn && cfg.harness.should_spawn_local() {
        sup_cfg.launch = be_supervisor::discovery::build_uvicorn_launch_spec(&root, &cfg, vault_env);
        if sup_cfg.launch.is_some() {
            eprintln!("[be-server] Python sidecar auto-spawn enabled (Windows Job Object)");
        }
    }
    let supervisor = PythonSupervisor::new(sup_cfg);

    let fallback_base_url = std::env::var("BE_FALLBACK_URL")
        .ok()
        .filter(|s| !s.trim().is_empty());

    let spa_dir = std::env::var("BE_SPA_DIR")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(|| {
            let default = root.join("dist-spa");
            default.is_dir().then_some(default)
        });

    if let Some(db) = &db {
        be_server::news_ingest::spawn_news_refresh_scheduler(db.clone());
        be_server::investor_ingest::spawn_investor_ingest_scheduler(db.clone());
        be_server::background_tasks::spawn_price_scheduler(db.clone());
        be_server::background_tasks::spawn_universe_sync_scheduler(db.clone());
        be_server::background_tasks::spawn_dataset_refresh_scheduler(db.clone());
        be_server::background_tasks::spawn_journal_broker_scheduler(
            db.clone(),
            supervisor.target().base_url.clone(),
        );
        be_server::background_tasks::spawn_daily_backup(db.clone(), cfg.jdds_db_path.clone());
        be_server::alert_engine::resume_active_watches(db.clone());
        let service = be_server::model_settings::ModelSettingsService::new(
            db.clone(),
            vault.clone(),
        );
        be_server::workflow_schedules::spawn_schedule_scheduler(
            db.clone(),
            supervisor.target().base_url.clone(),
            service,
            supervisor.clone(),
        );
    }

    let warm_db = db.clone();
    let warm_vault = vault.clone();
    let warm_py_base = supervisor.target().base_url.clone();
    let warm_sup = supervisor.clone();
    let should_prewarm_python = auto_spawn && cfg.harness.should_spawn_local();

    let bind_addr = cfg.app_bind_addr();
    let app = build_app(ServerDeps {
        db,
        vault,
        supervisor: supervisor.clone(),
        operator_token: cfg.operator_token.clone(),
        fallback_base_url,
        spa_dir,
        workspace_root: Some(root),
    });

    let listener = TcpListener::bind(&bind_addr).await.unwrap_or_else(|err| {
        eprintln!("[be-server] failed to bind {bind_addr}: {err}");
        std::process::exit(1);
    });

    // Non-blocking startup warm-up: hydrate in-memory caches from SQLite and
    // start booting the Python sidecar in parallel while the window renders.
    if let Some(wdb) = warm_db {
        tokio::spawn(async move {
            be_server::econ_calendar::warm_calendar_from_db(wdb.pool()).await;
            be_server::economics::warm_snapshot_from_db(wdb.pool()).await;
            be_server::public_data::warm_public_data_from_db(wdb.pool()).await;
            be_server::global_overview::warm_overview_from_db(&wdb).await;
            be_server::harness_chat_models::warm_chat_models(wdb, warm_py_base, warm_vault).await;
        });
    }
    if should_prewarm_python {
        tokio::spawn(async move {
            if let Err(err) = warm_sup.ensure().await {
                eprintln!("[be-server] Python sidecar pre-warm failed: {err}");
            }
        });
    }

    eprintln!(
        "[be-server] listening on http://{bind_addr} (channel={}, python={})",
        cfg.channel.id(),
        cfg.harness.base_url
    );
    // Notify the Tauri desktop shell splash screen that the server is ready.
    if std::env::var("BE_DESKTOP_SHELL").ok().as_deref() == Some("1") {
        println!("@@BE:READY@@");
        let _ = std::io::Write::flush(&mut std::io::stdout());
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            eprintln!("[be-server] shutting down...");
            supervisor.shutdown().await;
        })
        .await
        .unwrap_or_else(|err| {
            eprintln!("[be-server] server error: {err}");
            std::process::exit(1);
        });
}
