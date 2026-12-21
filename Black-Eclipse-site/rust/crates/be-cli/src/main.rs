//! Native Rust CLI for BlackEclipse (`be-cli`).
//!
//! Zero Node.js dependency — instant diagnostics reusing `be-core`, `be-db`,
//! `be-secrets`, and `be-supervisor`.
//!
//! Commands:
//!   be-cli channels   Print Stable/Dev channel port and path definitions
//!   be-cli doctor     Verify jdds.db, OS credential vault, and Python sidecar
//!   be-cli status     JSON snapshot of local config and runtime readiness
//!   be-cli help       Show usage

use std::path::PathBuf;
use std::time::Duration;

use be_core::{AppConfig, Channel};
use be_db::JddsDb;
use be_secrets::SecretVault;
use be_supervisor::{PythonSupervisor, RuntimeState, SupervisorConfig};
use serde_json::json;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("status");

    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let cfg = match AppConfig::from_env_with_root(&root) {
        Ok(c) => c,
        Err(err) => {
            eprintln!("[be-cli] config error: {err}");
            std::process::exit(1);
        }
    };

    match cmd {
        "channels" => {
            let out = json!({
                "stable": {
                    "id": Channel::Stable.id(),
                    "appPort": Channel::Stable.default_app_port(),
                    "harnessPort": Channel::Stable.default_harness_port(),
                    "shell": Channel::Stable.shell_name(),
                },
                "dev": {
                    "id": Channel::Dev.id(),
                    "appPort": Channel::Dev.default_app_port(),
                    "harnessPort": Channel::Dev.default_harness_port(),
                    "shell": Channel::Dev.shell_name(),
                },
            });
            println!("{}", serde_json::to_string_pretty(&out).unwrap());
        }
        "status" | "doctor" => {
            let db_ok = cfg.jdds_db_path.is_file();
            let db_stats = if db_ok {
                match JddsDb::open(&cfg.jdds_db_path, false).await {
                    Ok(db) => db.health_stats().await.ok(),
                    Err(_) => None,
                }
            } else {
                None
            };

            let vault = SecretVault::for_channel(cfg.channel);
            let configured_keys = vault
                .list_status()
                .map(|list| list.into_iter().filter(|k| k.has_key).count())
                .unwrap_or(0);

            let mut sup_cfg = SupervisorConfig::probe_only(cfg.harness.clone());
            sup_cfg.operator_token = cfg.operator_token.clone();
            sup_cfg.probe_timeout = Duration::from_millis(250);
            let py = PythonSupervisor::new(sup_cfg).status().await;

            if cmd == "doctor" {
                println!("BlackEclipse Rust Doctor ({})", cfg.channel.label());
                println!("  App port:       {}", cfg.app_port);
                println!("  Data dir:       {}", cfg.data_dir.display());
                println!(
                    "  JDdS database:  {} ({})",
                    cfg.jdds_db_path.display(),
                    match &db_stats {
                        Some(s) => format!(
                            "OK — {} markets, {} assets, {} prices",
                            s.markets, s.assets, s.prices
                        ),
                        None if db_ok => "ERROR — failed to open".to_string(),
                        None => "MISSING".to_string(),
                    }
                );
                println!("  Credential keys configured: {configured_keys}");
                println!(
                    "  Python harness: {} ({})",
                    cfg.harness.base_url,
                    if py.state == RuntimeState::Healthy {
                        "healthy"
                    } else {
                        "offline"
                    }
                );
            } else {
                let out = json!({
                    "channel": cfg.channel.id(),
                    "appPort": cfg.app_port,
                    "dataDir": cfg.data_dir,
                    "jddsDb": {
                        "path": cfg.jdds_db_path,
                        "present": db_ok,
                        "stats": db_stats,
                    },
                    "configuredKeys": configured_keys,
                    "python": py,
                });
                println!("{}", serde_json::to_string_pretty(&out).unwrap());
            }
        }
        "help" | "--help" | "-h" => {
            println!("be-cli — BlackEclipse native Rust CLI");
            println!("Usage: be-cli <channels|doctor|status|help>");
        }
        other => {
            eprintln!("[be-cli] unknown command: {other}");
            eprintln!("Usage: be-cli <channels|doctor|status|help>");
            std::process::exit(1);
        }
    }
}
