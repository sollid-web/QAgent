// QAgent daemon engine.
//
// Runs once per cron tick (or POST /api/tick). For each due invoice it:
//   1. asks the vault's check() whether the payment is allowed (a free dry run),
//   2. records a fingerprint of the exact call it approved,
//   3. has the separate signer sign that call (the signer re-checks the fingerprint),
//   4. broadcasts it, waits for the receipt and records the outcome.
// It also follows up on payments waiting for the owner's approval, and runs the line manager
// (lines.ts), which keeps approved merchants' voucher lines open and topped up.
//
// Nothing is kept in memory between ticks: every decision is a row in the database.

import { humanError } from "./humanize";
import {
  decodeEventLog,
  encodeFunctionData,
  formatUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { APPROVAL_TTL_SECONDS, payeeNameHash, qagentVaultAbi, REQUEST_STATUS, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { log, setStatus, type Database, type InvoiceRow } from "./db";
import { manageLines, type LineTickResult } from "./lines";
import { payDigest, type Signer } from "./signer";

export interface EngineDeps {
  db: Database;
  client: PublicClient;
  signer: Signer;
  vault: Address;
  chainId: number;
  now: () => number;
  /** Invoices handled per tick, so one tick stays well inside the Worker's time limit. */
  batch?: number;
}

export interface TickResult {
  outcome: string;
  lines?: LineTickResult;
  paid: number;
  queuedForApproval: number;
  blocked: number;
  failed: number;
}

const LOCK_TTL = 50;
const STUCK_AFTER = 180;

const fmt = (units: string | bigint) => `${formatUnits(BigInt(units), TUSD8_DECIMALS)} tUSD8`;

async function takeLock(db: Database, now: number): Promise<string | null> {
  const token = crypto.randomUUID();
  const r = await db
    .prepare(
      `INSERT INTO config (key, value, updated_at) VALUES ('lock', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
       WHERE config.updated_at < ?`,
    )
    .bind(token, now, now - LOCK_TTL)
    .run();
  return r.meta.changes > 0 ? token : null;
}

async function releaseLock(db: Database, token: string) {
  await db.prepare("UPDATE config SET updated_at = 0 WHERE key = 'lock' AND value = ?").bind(token).run();
}

export async function tick(deps: EngineDeps, source = "cron"): Promise<TickResult> {
  const { db } = deps;
  const started = Date.now();
  const now = deps.now();
  const result: TickResult = { outcome: "", paid: 0, queuedForApproval: 0, blocked: 0, failed: 0 };

  const lock = await takeLock(db, now);
  if (!lock) {
    result.outcome = "skipped: another tick is running";
    return result;
  }
  try {
    await reconcile(deps, result);

    const paused = await deps.client.readContract({ address: deps.vault, abi: qagentVaultAbi, functionName: "paused" });
    if (paused) {
      result.outcome = "vault paused by owner";
      await log(db, now, "TICK", "Vault is paused", "The owner froze agent payments on-chain. Nothing was sent.");
      return result;
    }

    const due = await db
      .prepare("SELECT * FROM invoices WHERE status = 'queued' AND due_at <= ? ORDER BY due_at, id LIMIT ?")
      .bind(now, deps.batch ?? 5)
      .all<InvoiceRow>();

    for (const inv of due.results) {
      await handleInvoice(deps, inv, result);
    }
    try {
      result.lines = await manageLines(deps);
    } catch (e) {
      console.error("line manager", e);
      await log(db, deps.now(), "ERROR", "Couldn't update the voucher lines", humanError(e));
    }
    const l = result.lines;
    result.outcome =
      `paid ${result.paid}, awaiting approval ${result.queuedForApproval}, blocked ${result.blocked}, failed ${result.failed}` +
      (l ? `; lines opened ${l.opened}, topped up ${l.toppedUp}, closed ${l.closed}, alerts ${l.alerts}` : "");
    return result;
  } catch (e) {
    result.outcome = `error: ${(e as Error).message}`;
    console.error("tick", e);
    await log(db, now, "ERROR", "The agent's check didn't finish", humanError(e));
    return result;
  } finally {
    await releaseLock(db, lock);
    await db
      .prepare("INSERT INTO ticks (ts, source, ms, outcome) VALUES (?, ?, ?, ?)")
      .bind(now, source, Date.now() - started, result.outcome)
      .run();
  }
}

async function handleInvoice(deps: EngineDeps, inv: InvoiceRow, result: TickResult) {
  const { db, client, vault } = deps;
  const now = deps.now();
  const payee = inv.payee_address as Address;
  const nameHash = payeeNameHash(inv.payee_name);
  const ref = inv.ref_hash as Hex;
  const amount = BigInt(inv.amount);

  // 1. Free dry run against the on-chain rules.
  const [ok, needsApproval, reason] = await client.readContract({
    address: vault,
    abi: qagentVaultAbi,
    functionName: "check",
    args: [payee, nameHash, amount, ref],
  });
  if (!ok) {
    result.blocked++;
    await setStatus(db, now, inv.id, "blocked", { reason });
    await log(db, now, "BLOCK", `Refused ${inv.ref}: ${reason}`, `${fmt(amount)} to ${inv.payee_name} (${payee})`, inv.id);
    return;
  }
  await log(
    db,
    now,
    "POLICY",
    `Vault allows ${inv.ref}${needsApproval ? " (needs owner approval)" : ""}`,
    `${fmt(amount)} to ${inv.payee_name} (${payee})`,
    inv.id,
  );

  // 2. Fingerprint the exact call that was approved.
  const data = encodeFunctionData({ abi: qagentVaultAbi, functionName: "pay", args: [payee, nameHash, amount, ref] });
  const digest = payDigest(deps.chainId, vault, data);
  await setStatus(db, now, inv.id, "submitting", { digest });

  try {
    // 3. Signed by the separate signer, which re-checks the fingerprint.
    const from = await deps.signer.address();
    const [nonce, gasPrice, gas] = await Promise.all([
      client.getTransactionCount({ address: from, blockTag: "pending" }),
      client.getGasPrice(),
      client.estimateGas({ account: from, to: vault, data }),
    ]);
    const signed = await deps.signer.sign({
      tx: {
        chainId: deps.chainId,
        to: vault,
        data,
        nonce,
        gas: ((gas * 12n) / 10n).toString(),
        gasPrice: gasPrice.toString(),
      },
      digest,
    });
    await log(db, now, "SIGN", `Signed ${inv.ref}`, `signer ${from}, nonce ${nonce}`, inv.id);

    // 4. Broadcast and record the outcome.
    const hash = await client.sendRawTransaction({ serializedTransaction: signed });
    await setStatus(db, now, inv.id, "submitting", { tx_hash: hash });
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 45_000 });
    if (receipt.status !== "success") {
      result.failed++;
      await setStatus(db, deps.now(), inv.id, "failed", { reason: "transaction reverted" });
      await log(db, deps.now(), "ERROR", `${inv.ref} was refused on-chain`, "The vault rejected the transaction, so no money moved.", inv.id, hash);
      return;
    }
    let requestId: number | null = null;
    for (const l of receipt.logs) {
      try {
        const ev = decodeEventLog({ abi: qagentVaultAbi, data: l.data, topics: l.topics });
        if (ev.eventName === "ApprovalRequested") requestId = Number(ev.args.id);
      } catch {
        /* a tUSD8 Transfer or another contract's event */
      }
    }
    if (requestId !== null) {
      result.queuedForApproval++;
      await setStatus(db, deps.now(), inv.id, "awaiting_approval", { request_id: requestId, reason: "above approval threshold" });
      await log(db, deps.now(), "APPROVAL", `${inv.ref} is waiting for the owner`, `request #${requestId}, ${fmt(amount)}`, inv.id, hash);
    } else {
      result.paid++;
      await setStatus(db, deps.now(), inv.id, "paid", { reason: "" });
      await log(db, deps.now(), "EXEC", `Paid ${inv.ref}`, `${fmt(amount)} to ${inv.payee_name}`, inv.id, hash);
    }
  } catch (e) {
    // Leave it in `submitting`: reconcile() decides from chain state whether it went through.
    console.error("send", inv.ref, e);
    await log(db, deps.now(), "ERROR", `Couldn't send ${inv.ref} yet`, humanError(e), inv.id);
  }
}

/** Follow up on payments that are waiting for the owner, or that a previous tick left mid-flight. */
async function reconcile(deps: EngineDeps, result: TickResult) {
  const { db, client, vault } = deps;
  const now = deps.now();

  const waiting = await db.prepare("SELECT * FROM invoices WHERE status = 'awaiting_approval'").all<InvoiceRow>();
  for (const inv of waiting.results) {
    if (inv.request_id === null) continue;
    const req = await client.readContract({
      address: vault,
      abi: qagentVaultAbi,
      functionName: "getRequest",
      args: [BigInt(inv.request_id)],
    });
    const status = REQUEST_STATUS[req.status];
    if (status === "approved") {
      result.paid++;
      await setStatus(db, now, inv.id, "paid", { reason: "approved by owner" });
      await log(db, now, "EXEC", `Owner approved ${inv.ref}`, `${fmt(inv.amount)} to ${inv.payee_name}`, inv.id);
    } else if (status === "rejected") {
      await setStatus(db, now, inv.id, "rejected", { reason: "rejected by owner" });
      await log(db, now, "APPROVAL", `Owner rejected ${inv.ref}`, "", inv.id);
    } else if (status === "pending" && now > Number(req.createdAt) + APPROVAL_TTL_SECONDS) {
      await setStatus(db, now, inv.id, "rejected", { reason: "approval window passed (7 days)" });
      await log(db, now, "APPROVAL", `${inv.ref} lapsed`, "Nobody approved it within 7 days, so the vault won't pay it.", inv.id);
    }
  }

  const stuck = await db
    .prepare("SELECT * FROM invoices WHERE status = 'submitting' AND updated_at < ?")
    .bind(now - STUCK_AFTER)
    .all<InvoiceRow>();
  for (const inv of stuck.results) {
    const used = await client.readContract({
      address: vault,
      abi: qagentVaultAbi,
      functionName: "refUsed",
      args: [inv.ref_hash as Hex],
    });
    if (used) {
      // The vault consumed this invoice reference, so the call landed. Re-read the receipt for detail.
      let status: "paid" | "awaiting_approval" = "paid";
      if (inv.tx_hash) {
        const receipt = await client.getTransactionReceipt({ hash: inv.tx_hash as Hex }).catch(() => null);
        if (receipt?.logs.some((l) => {
          try {
            return decodeEventLog({ abi: qagentVaultAbi, data: l.data, topics: l.topics }).eventName === "ApprovalRequested";
          } catch {
            return false;
          }
        })) status = "awaiting_approval";
      }
      await setStatus(db, now, inv.id, status, { reason: "confirmed on-chain after a restart" });
      await log(db, now, "EXEC", `Confirmed ${inv.ref} on-chain`, status, inv.id, inv.tx_hash);
    } else {
      await setStatus(db, now, inv.id, "queued", { reason: "retrying: earlier attempt did not land" });
      await log(db, now, "TICK", `Retrying ${inv.ref}`, "the earlier transaction never reached the vault", inv.id);
    }
  }
}
