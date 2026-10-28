import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { PRESETS } from './presets.js';

for (const [id, preset] of Object.entries(PRESETS)) {
  for (const [key, value] of Object.entries(preset)) {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`preset ${id}.${key} is not an integer`);
    }
  }
}

const schemaPath = fileURLToPath(new URL('../schema.sql', import.meta.url));

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(readFileSync(schemaPath, 'utf8'));
  migrate(db);
  seedPresets(db);
  return db;
}

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
}

function migrate(db) {
  if (!hasColumn(db, 'positions', 'mark_price')) {
    db.exec('ALTER TABLE positions ADD COLUMN mark_price INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn(db, 'risk_profiles', 'max_spread_bps')) {
    db.exec('ALTER TABLE risk_profiles ADD COLUMN max_spread_bps INTEGER NOT NULL DEFAULT 100');
  }
  if (!hasColumn(db, 'risk_profiles', 'max_slippage_bps')) {
    db.exec('ALTER TABLE risk_profiles ADD COLUMN max_slippage_bps INTEGER NOT NULL DEFAULT 100');
  }
  if (!hasColumn(db, 'executions', 'client_order_id')) {
    db.exec("ALTER TABLE executions ADD COLUMN client_order_id TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_client
    ON executions(client_order_id) WHERE client_order_id <> ''`);
  db.prepare(`INSERT INTO schema_meta (key, value) VALUES ('version', '4')
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run();
}

function seedPresets(db) {
  const insert = db.prepare(`
    INSERT OR IGNORE INTO risk_profiles
      (id, name, preset, max_position_pct, max_drawdown_bps, per_trade_cap,
       daily_cap, weekly_cap, max_leverage_bps, min_cash_buffer, stop_loss_bps,
       max_spread_bps, max_slippage_bps, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ts = new Date().toISOString();
  for (const [id, preset] of Object.entries(PRESETS)) {
    insert.run(
      id,
      id.charAt(0).toUpperCase() + id.slice(1),
      id,
      preset.maxPositionPct,
      preset.maxDrawdownBps,
      preset.perTradeCap,
      preset.dailyCap,
      preset.weeklyCap,
      preset.maxLeverageBps,
      preset.minCashBuffer,
      preset.stopLossBps,
      preset.maxSpreadBps,
      preset.maxSlippageBps,
      ts,
    );
  }
}

export function withTx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function newId() {
  return randomUUID();
}
