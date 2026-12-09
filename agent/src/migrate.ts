/**
 * Tables added after the first deploy. Running schema.sql again would also work, but a deploy
 * shouldn't depend on someone remembering to: each isolate makes sure these exist once.
 * Keep in step with schema.sql (every statement here is IF NOT EXISTS, so it's harmless to repeat).
 */
const LATER = [
  `CREATE TABLE IF NOT EXISTS voucher_redemptions (
    merchant TEXT NOT NULL, voucher_id TEXT NOT NULL, tx_hash TEXT NOT NULL,
    line_id INTEGER NOT NULL, amount TEXT NOT NULL, ts INTEGER NOT NULL,
    PRIMARY KEY (merchant, voucher_id))`,
  "CREATE INDEX IF NOT EXISTS voucher_redemptions_ts ON voucher_redemptions (ts DESC)",
  "CREATE TABLE IF NOT EXISTS reads (ip TEXT NOT NULL, ts INTEGER NOT NULL)",
  `CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
    owner TEXT NOT NULL, created_at INTEGER NOT NULL)`,
];

import type { Database } from "./db";

let done: Promise<void> | null = null;

export function ensureSchema(db: Database): Promise<void> {
  if (!done) {
    done = (async () => {
      for (const sql of LATER) await db.prepare(sql).run();
    })().catch((e: unknown) => {
      done = null; // try again next time
      throw e;
    });
  }
  return done;
}
