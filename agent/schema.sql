-- QAgent daemon schema (Cloudflare D1 / SQLite). Safe to run again on every deploy.

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per invoice the agent has been given.
-- status: queued -> submitting -> paid | awaiting_approval -> paid | rejected
--         queued -> blocked (the vault's check() said no) ; submitting -> failed
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,           -- the invoice number as written on the invoice
  ref_hash TEXT NOT NULL,             -- bytes32 sent on-chain
  payee_name TEXT NOT NULL,
  payee_address TEXT NOT NULL,
  amount TEXT NOT NULL,               -- tUSD8 base units (6 decimals), as a decimal string
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual', -- manual | ai | rules
  raw_text TEXT NOT NULL DEFAULT '',
  tx_hash TEXT,
  request_id INTEGER,
  digest TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invoices_due ON invoices (status, due_at);

-- Every decision, approved or not. This is the audit trail.
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,                 -- TICK | READ | POLICY | BLOCK | SIGN | EXEC | APPROVAL | ERROR | CONFIG
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  invoice_id INTEGER,
  tx_hash TEXT
);
CREATE INDEX IF NOT EXISTS log_ts ON log (ts DESC);

-- One row per daemon cycle, so "is it really running?" is answerable from outside.
CREATE TABLE IF NOT EXISTS ticks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  source TEXT NOT NULL,
  ms INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ticks_ts ON ticks (ts DESC);

-- Merchant lines the owner asked the agent to look after (POST /api/lines).
CREATE TABLE IF NOT EXISTS line_targets (
  merchant TEXT PRIMARY KEY,          -- lower-case address
  issuer TEXT NOT NULL,               -- rider key the lines are bound to
  label TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL,               -- tUSD8 base units that should be available
  refill_below TEXT NOT NULL,         -- top up when what's left drops below this
  duration INTEGER NOT NULL,          -- seconds a line should last
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Voucher redemptions seen on-chain, for burst alerts and the evidence bundle.
-- Keyed by voucher, not transaction: one redeemBatch transaction settles many vouchers.
-- (Replaces the old `redemptions` table, which was keyed by tx_hash.)
CREATE TABLE IF NOT EXISTS voucher_redemptions (
  merchant TEXT NOT NULL,
  voucher_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  line_id INTEGER NOT NULL,
  amount TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (merchant, voucher_id)
);
CREATE INDEX IF NOT EXISTS voucher_redemptions_ts ON voucher_redemptions (ts DESC);

-- Phones the owner turned approval alerts on for (Web Push). Only the owner can add one (signed).
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  owner TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
