//! Native replacements for the background crons that used to live in the Next
//! `instrumentation.ts` startup pipeline: price refresh, daily universe sync,
//! dataset refresh, journal broker auto-sync and the rolling daily DB backup.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use be_db::JddsDb;
use sqlx::Row;

use crate::journal_broker_sync::sync_journal_broker;
use crate::journal_trades::{iso_from_ms, new_id, now_ms, parse_ms};
use crate::scraper_ops::{get_interval_minutes, get_price_scraper_config, run_universe_sync, trigger_scrape};

const PRICE_REFRESH_TYPE: &str = "price_refresh";
const UNIVERSE_SYNC_TYPE: &str = "universe_sync";
const DATASET_REFRESH_TYPE: &str = "dataset_refresh";

fn spawn_loop<F, Fut>(name: &'static str, initial_delay: Duration, every: Duration, mut tick: F)
where
    F: FnMut() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<(), String>> + Send + 'static,
{
    tokio::spawn(async move {
        if !initial_delay.is_zero() {
            tokio::time::sleep(initial_delay).await;
        }
        loop {
            if let Err(err) = tick().await {
                eprintln!("[be-server] {name} cycle failed: {err}");
            }
            tokio::time::sleep(every).await;
        }
    });
}

/* --------------------------------------------------------- price refresh */

pub fn spawn_price_scheduler(db: JddsDb) {
    spawn_loop(
        "price refresh",
        Duration::from_secs(45),
        Duration::from_secs(60),
        move || {
            let db = db.clone();
            async move { price_tick(&db).await }
        },
    );
}

async fn price_tick(db: &JddsDb) -> Result<(), String> {
    let pool = db.pool();
    let (mode, _) = get_price_scraper_config(pool).await;
    if mode == "off" || mode == "manual" {
        return Ok(());
    }
    let row = sqlx::query(
        "SELECT enabled, intervalMinutes, lastRunAt FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(PRICE_REFRESH_TYPE)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        let interval = get_interval_minutes(pool).await;
        let now = now_ms();
        let _ = sqlx::query(
            "INSERT INTO CronJob (id, type, intervalMinutes, lastRunAt, nextRunAt, enabled) \
             VALUES (?1, ?2, ?3, NULL, ?4, 1) ON CONFLICT(type) DO NOTHING",
        )
        .bind(new_id("cj"))
        .bind(PRICE_REFRESH_TYPE)
        .bind(interval)
        .bind(iso_from_ms(now + interval * 60_000))
        .execute(pool)
        .await;
        // Fresh row: due on the next minute tick (matches the old scheduler).
        return Ok(());
    };
    let enabled = row.try_get::<i64, _>("enabled").unwrap_or(1) != 0;
    if !enabled {
        return Ok(());
    }
    let interval = row
        .try_get::<i64, _>("intervalMinutes")
        .ok()
        .filter(|v| *v > 0)
        .unwrap_or_else(|| 15);
    let last = row
        .try_get::<Option<String>, _>("lastRunAt")
        .ok()
        .flatten()
        .and_then(|s| parse_ms(&s))
        .unwrap_or(0);
    if now_ms() - last < interval * 60_000 {
        return Ok(());
    }
    let _ = trigger_scrape(pool, None, None, None).await?;
    Ok(())
}

/* --------------------------------------------------------- universe sync */

pub fn spawn_universe_sync_scheduler(db: JddsDb) {
    span_loop_universe(db);
}

fn span_loop_universe(db: JddsDb) {
    spawn_loop(
        "universe sync",
        Duration::from_secs(5 * 60),
        Duration::from_secs(30 * 60),
        move || {
            let db = db.clone();
            async move { universe_tick(&db).await }
        },
    );
}

async fn universe_tick(db: &JddsDb) -> Result<(), String> {
    let pool = db.pool();
    let row = sqlx::query(
        "SELECT enabled, intervalMinutes, lastRunAt FROM CronJob WHERE type = ?1 LIMIT 1",
    )
    .bind(UNIVERSE_SYNC_TYPE)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?;
    let Some(row) = row else {
        let now = now_ms();
        let _ = sqlx::query(
            "INSERT INTO CronJob (id, type, intervalMinutes, lastRunAt, enabled) \
             VALUES (?1, ?2, 1440, NULL, 1) ON CONFLICT(type) DO NOTHING",
        )
        .bind(new_id("cj"))
        .bind(UNIVERSE_SYNC_TYPE)
        .execute(pool)
        .await;
        let _ = now;
        return Ok(());
    };
    let enabled = row.try_get::<i64, _>("enabled").unwrap_or(1) != 0;
    if !enabled {
        return Ok(());
    }
    let interval = row
        .try_get::<i64, _>("intervalMinutes")
        .ok()
        .filter(|v| *v > 0)
        .unwrap_or(1440);
    let last = row
        .try_get::<Option<String>, _>("lastRunAt")
        .ok()
        .flatten()
        .and_then(|s| parse_ms(&s))
        .unwrap_or(0);
    if now_ms() - last < interval * 60_000 {
        return Ok(());
    }
    let _ = run_universe_sync(pool).await;
    Ok(())
}

/* ------------------------------------------------------- dataset refresh */

pub fn spawn_dataset_refresh_scheduler(db: JddsDb) {
    spawn_loop(
        "dataset refresh",
        Duration::from_secs(90),
        Duration::from_secs(60),
        move || {
            let db = db.clone();
            async move { dataset_tick(&db).await }
        },
    );
}

async fn dataset_tick(db: &JddsDb) -> Result<(), String> {
    let pool = db.pool();
    let job = sqlx::query("SELECT enabled FROM CronJob WHERE type = ?1 LIMIT 1")
        .bind(DATASET_REFRESH_TYPE)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?;
    match job {
        Some(row) => {
            if row.try_get::<i64, _>("enabled").unwrap_or(1) == 0 {
                return Ok(());
            }
        }
        None => {
            let _ = sqlx::query(
                "INSERT INTO CronJob (id, type, intervalMinutes, enabled) VALUES (?1, ?2, 15, 1) \
                 ON CONFLICT(type) DO NOTHING",
            )
            .bind(new_id("cj"))
            .bind(DATASET_REFRESH_TYPE)
            .execute(pool)
            .await;
        }
    }
    let rows = sqlx::query(
        "SELECT id, refreshIntervalMin, lastRefreshAt FROM CustomDataset \
         WHERE refreshEnabled = 1 AND connectorId IS NOT NULL",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let mut refreshed = 0usize;
    let now = now_ms();
    for row in rows {
        let id: String = row.try_get("id").unwrap_or_default();
        if id.is_empty() {
            continue;
        }
        let interval_min = row
            .try_get::<i64, _>("refreshIntervalMin")
            .unwrap_or(60)
            .max(5);
        let last = row
            .try_get::<Option<String>, _>("lastRefreshAt")
            .ok()
            .flatten()
            .and_then(|s| parse_ms(&s))
            .unwrap_or(0);
        if now - last < interval_min * 60_000 {
            continue;
        }
        let _ = crate::datasets::pull_dataset(pool, &id, None).await;
        let next = now + interval_min * 60_000;
        let _ = sqlx::query(
            "UPDATE CustomDataset SET lastRefreshAt = ?1, nextRefreshAt = ?2 WHERE id = ?3",
        )
        .bind(iso_from_ms(now))
        .bind(iso_from_ms(next))
        .bind(&id)
        .execute(pool)
        .await;
        refreshed += 1;
    }
    if refreshed > 0 {
        let _ = sqlx::query(
            "INSERT INTO CronJob (id, type, intervalMinutes, lastRunAt, enabled) \
             VALUES (?1, ?2, 15, ?3, 1) \
             ON CONFLICT(type) DO UPDATE SET lastRunAt = excluded.lastRunAt, enabled = 1",
        )
        .bind(new_id("cj"))
        .bind(DATASET_REFRESH_TYPE)
        .bind(iso_from_ms(now_ms()))
        .execute(pool)
        .await;
    }
    Ok(())
}

/* ------------------------------------------------------ journal broker */

pub fn spawn_journal_broker_scheduler(db: JddsDb, python_base: String) {
    let seconds = std::env::var("JOURNAL_BROKER_SYNC_SECONDS")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .unwrap_or(300.0);
    if !seconds.is_finite() || seconds <= 0.0 {
        return;
    }
    let every_secs = seconds.round().max(60.0) as u64;
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let mut retry_at: HashMap<String, i64> = HashMap::new();
        loop {
            let _ = broker_tick(&db, &python_base, every_secs, &mut retry_at).await;
            tokio::time::sleep(Duration::from_secs(every_secs)).await;
        }
    });
}

async fn broker_tick(
    db: &JddsDb,
    python_base: &str,
    interval_secs: u64,
    retry_at: &mut HashMap<String, i64>,
) -> Result<(), String> {
    let pool = db.pool();
    let rows = sqlx::query(
        "SELECT profileId, connectionId, lastSyncedAt FROM JournalBrokerLink \
         WHERE enabled = 1 AND autoSync = 1",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;
    let now = now_ms();
    for row in rows {
        let profile_id: String = row.try_get("profileId").unwrap_or_default();
        let connection_id: String = row.try_get("connectionId").unwrap_or_default();
        if profile_id.is_empty() || connection_id.is_empty() {
            continue;
        }
        let last = row
            .try_get::<Option<String>, _>("lastSyncedAt")
            .ok()
            .flatten()
            .and_then(|s| parse_ms(&s));
        let due = match last {
            Some(ts) => now - ts >= interval_secs as i64 * 1000,
            None => true,
        };
        if !due || now < retry_at.get(&connection_id).copied().unwrap_or(0) {
            continue;
        }
        let result = sync_journal_broker(pool, python_base, &profile_id, &connection_id, false).await;
        match result {
            Ok(summary) => {
                let ok = summary.get("ok").and_then(serde_json::Value::as_bool).unwrap_or(false);
                if ok {
                    retry_at.remove(&connection_id);
                } else {
                    retry_at.insert(connection_id, now + 5 * 60_000);
                }
            }
            Err(_) => {
                retry_at.insert(connection_id, now + 5 * 60_000);
            }
        }
    }
    Ok(())
}

/* ---------------------------------------------------------- daily backup */

pub fn spawn_daily_backup(db: JddsDb, db_path: PathBuf) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2 * 60)).await;
        loop {
            if let Err(err) = backup_if_due(&db, &db_path).await {
                eprintln!("[be-server] daily backup failed: {err}");
            }
            tokio::time::sleep(Duration::from_secs(6 * 60 * 60)).await;
        }
    });
}

fn newest_backup_age_ms(dir: &Path) -> Option<i64> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut newest: Option<i64> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("jdds-") || !name.ends_with(".db") {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);
        if let Some(m) = modified {
            if newest.map(|n| m > n).unwrap_or(true) {
                newest = Some(m);
            }
        }
    }
    newest.map(|ts| (now_ms() - ts).max(0))
}

async fn backup_if_due(db: &JddsDb, db_path: &Path) -> Result<(), String> {
    let Some(parent) = db_path.parent() else {
        return Ok(());
    };
    let backups = parent.join("backups");
    // Keep jdds.db-wal bounded so page-cache/disk overhead stays lean.
    let _ = sqlx::query("PRAGMA wal_checkpoint(PASSIVE)")
        .execute(db.pool())
        .await;
    if newest_backup_age_ms(&backups)
        .map(|age| age < 20 * 60 * 60 * 1000)
        .unwrap_or(false)
    {
        return Ok(());
    }
    std::fs::create_dir_all(&backups).map_err(|e| e.to_string())?;
    let iso = iso_from_ms(now_ms());
    let stamp = format!(
        "{}-{}-{}-{}{}{}",
        &iso[0..4],
        &iso[5..7],
        &iso[8..10],
        &iso[11..13],
        &iso[14..16],
        &iso[17..19]
    );
    let file = backups.join(format!("jdds-{stamp}.db"));
    let escaped = file.to_string_lossy().replace('\'', "''");
    sqlx::query(&format!("VACUUM INTO '{escaped}'"))
        .execute(db.pool())
        .await
        .map_err(|e| e.to_string())?;
    prune_backups(&backups, 5);
    Ok(())
}

fn prune_backups(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(i64, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("jdds-") || !name.ends_with(".db") {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            Some((modified, entry.path()))
        })
        .collect();
    files.sort_by_key(|(m, _)| *m);
    while files.len() > keep {
        if let Some((_, path)) = files.first() {
            let _ = std::fs::remove_file(path);
        }
        files.remove(0);
    }
}
