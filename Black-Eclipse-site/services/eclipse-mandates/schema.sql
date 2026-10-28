PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS risk_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  preset TEXT NOT NULL,
  max_position_pct INTEGER NOT NULL,
  max_drawdown_bps INTEGER NOT NULL,
  per_trade_cap INTEGER NOT NULL,
  daily_cap INTEGER NOT NULL,
  weekly_cap INTEGER NOT NULL,
  max_leverage_bps INTEGER NOT NULL,
  min_cash_buffer INTEGER NOT NULL,
  stop_loss_bps INTEGER NOT NULL,
  max_spread_bps INTEGER NOT NULL DEFAULT 100,
  max_slippage_bps INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mandates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  automation_level TEXT NOT NULL,
  risk_profile_id TEXT NOT NULL REFERENCES risk_profiles(id),
  venue TEXT NOT NULL,
  asset_allowlist TEXT NOT NULL,
  budget_total_notional INTEGER NOT NULL,
  budget_per_trade_cap INTEGER NOT NULL,
  budget_daily_cap INTEGER NOT NULL,
  budget_weekly_cap INTEGER NOT NULL,
  budget_max_open_positions INTEGER NOT NULL,
  flatten_on_pause INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  mandate_id TEXT NOT NULL REFERENCES mandates(id),
  mandate_version INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  automation_level TEXT NOT NULL,
  orders_json TEXT NOT NULL,
  rationale TEXT NOT NULL,
  reserved_notional INTEGER NOT NULL,
  est_cost INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES proposals(id),
  mandate_id TEXT NOT NULL REFERENCES mandates(id),
  order_ref TEXT NOT NULL,
  client_order_id TEXT NOT NULL DEFAULT '',
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  notional INTEGER NOT NULL,
  fees INTEGER NOT NULL,
  price INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  status TEXT NOT NULL,
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS positions (
  id TEXT PRIMARY KEY,
  mandate_id TEXT NOT NULL REFERENCES mandates(id),
  symbol TEXT NOT NULL,
  qty INTEGER NOT NULL,
  notional INTEGER NOT NULL,
  mark_price INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (mandate_id, symbol)
);

CREATE TABLE IF NOT EXISTS market_prices (
  symbol TEXT NOT NULL,
  ts TEXT NOT NULL,
  price INTEGER NOT NULL,
  PRIMARY KEY (symbol, ts)
);

CREATE TABLE IF NOT EXISTS market_quotes (
  symbol TEXT PRIMARY KEY,
  bid INTEGER NOT NULL,
  ask INTEGER NOT NULL,
  bid_size INTEGER NOT NULL,
  ask_size INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mandate_id TEXT NOT NULL REFERENCES mandates(id),
  proposal_id TEXT,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mandate_accounts (
  mandate_id TEXT PRIMARY KEY REFERENCES mandates(id),
  equity INTEGER NOT NULL,
  cash INTEGER NOT NULL,
  peak_equity INTEGER NOT NULL,
  drawdown_bps INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mandate_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mandate_id TEXT NOT NULL REFERENCES mandates(id),
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  ts TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mandates_status ON mandates(status);
CREATE INDEX IF NOT EXISTS idx_proposals_mandate_status ON proposals(mandate_id, status);
CREATE INDEX IF NOT EXISTS idx_proposals_expiry ON proposals(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_executions_mandate_ts ON executions(mandate_id, ts);
CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_client
  ON executions(client_order_id) WHERE client_order_id <> '';
CREATE INDEX IF NOT EXISTS idx_events_mandate ON mandate_events(mandate_id, id);

INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('version', '4');
