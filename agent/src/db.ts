/** The slice of Cloudflare D1 the agent uses. A node:sqlite adapter implements it for tests. */
export interface Statement {
  bind(...values: unknown[]): Statement;
  run(): Promise<{ meta: { last_row_id: number; changes: number } }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface Database {
  prepare(sql: string): Statement;
}

export type InvoiceStatus =
  | "queued"
  | "submitting"
  | "paid"
  | "awaiting_approval"
  | "rejected"
  | "blocked"
  | "failed";

export interface InvoiceRow {
  id: number;
  ref: string;
  ref_hash: string;
  payee_name: string;
  payee_address: string;
  amount: string;
  due_at: number;
  status: InvoiceStatus;
  reason: string;
  source: string;
  raw_text: string;
  tx_hash: string | null;
  request_id: number | null;
  digest: string | null;
  created_at: number;
  updated_at: number;
}

export type LogKind = "TICK" | "READ" | "POLICY" | "BLOCK" | "SIGN" | "EXEC" | "APPROVAL" | "ERROR" | "CONFIG" | "LINE" | "ALERT";

export async function log(
  db: Database,
  now: number,
  kind: LogKind,
  title: string,
  detail = "",
  invoiceId: number | null = null,
  txHash: string | null = null,
): Promise<void> {
  await db
    .prepare("INSERT INTO log (ts, kind, title, detail, invoice_id, tx_hash) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(now, kind, title, detail, invoiceId, txHash)
    .run();
}

export async function setStatus(
  db: Database,
  now: number,
  id: number,
  status: InvoiceStatus,
  extra: { reason?: string; tx_hash?: string | null; request_id?: number | null; digest?: string | null } = {},
): Promise<void> {
  const sets = ["status = ?", "updated_at = ?"];
  const vals: unknown[] = [status, now];
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    vals.push(v);
  }
  await db.prepare(`UPDATE invoices SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id).run();
}
