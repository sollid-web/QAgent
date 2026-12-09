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
import type { PushMessage } from "./push";
import { payDigest, type Signer } from "./signer";
import { prepareUserOp, sendUserOp, waitUserOp } from "./userop";

export interface EngineDeps {
  db: Database;
  client: PublicClient;
  signer: Signer;
  vault: Address;
  chainId: number;
  now: () => number;
  /** Invoices sent per batch (back to back, receipts awaited together). */
  batch?: number;
  /** Keep taking batches until this many ms have passed in the tick (default 20s). */
  budgetMs?: number;
  /** Phone notifications to the owner (push.ts). Optional: tests and local runs leave it out. */
  notify?: (n: PushMessage) => Promise<unknown>;
  /**
   * USE_BUNDLER=true / EXECUTION_MODE=userop: pay through this QAgentSessionAccount via the ERC-4337
   * bundler, signed by the signer's session key. If the bundler can't take the operation, the direct path runs instead.
   */
  userOp?: { account: Address; bundlerUrl: string };
}

export type { PushMessage };

export interface TickResult {
  outcome: string;
  lines?: LineTickResult;
  paid: number;
  queuedForApproval: number;
  blocked: number;
  failed: number;
  /** Left queued because the batch had already used up a cap; retried next tick. */
  deferred: number;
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
  const result: TickResult = { outcome: "", paid: 0, queuedForApproval: 0, blocked: 0, failed: 0, deferred: 0 };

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

    // Batches until nothing is due or the time budget is used, so a burst of invoices clears in
    // one tick instead of one batch a minute.
    const batch = deps.batch ?? 25;
    const seen = new Set<number>();
    while (Date.now() - started < (deps.budgetMs ?? 20_000)) {
      const due = await db
        .prepare("SELECT * FROM invoices WHERE status = 'queued' AND due_at <= ? ORDER BY due_at, id LIMIT ?")
        .bind(deps.now(), batch + seen.size)
        .all<InvoiceRow>();
      const fresh = due.results.filter((i) => !seen.has(i.id)).slice(0, batch);
      if (fresh.length === 0) break;
      for (const i of fresh) seen.add(i.id);
      await handleBatch(deps, fresh, result);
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
      (result.deferred ? `, deferred ${result.deferred} (cap reached in this batch)` : "") +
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

/**
 * Running totals for one batch. Payments in a batch are all sent before any of them lands, so the
 * vault's check() can't see the earlier ones yet; these tallies keep the batch inside the same caps
 * the vault enforces (daily cap, payee daily caps, free balance). Anything that would overrun stays
 * queued, and next tick the vault's own check() decides.
 */
interface Tally {
  day: bigint;
  dailyCap: bigint;
  spent: bigint;
  free: bigint;
  payees: Map<string, { cap: bigint; paid: bigint }>;
}

async function readTally(deps: EngineDeps): Promise<Tally> {
  const { client, vault } = deps;
  const block = await client.getBlock();
  const day = block.timestamp / 86400n;
  const [policy, spent, free] = await Promise.all([
    client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "policy" }),
    client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "spentOnDay", args: [day] }),
    client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "free" }),
  ]);
  return { day, dailyCap: (policy as readonly bigint[])[1], spent, free, payees: new Map() };
}

/** Would this direct payment fit next to what's already been sent in this batch? Records it if so. */
async function fits(deps: EngineDeps, t: Tally, payee: Address, amount: bigint): Promise<boolean> {
  const key = payee.toLowerCase();
  let p = t.payees.get(key);
  if (!p) {
    const [info, paid] = await Promise.all([
      deps.client.readContract({ address: deps.vault, abi: qagentVaultAbi, functionName: "payees", args: [payee] }),
      deps.client.readContract({ address: deps.vault, abi: qagentVaultAbi, functionName: "paidToPayeeOnDay", args: [payee, t.day] }),
    ]);
    p = { cap: info[1], paid };
    t.payees.set(key, p);
  }
  if (t.spent + amount > t.dailyCap || amount > t.free || (p.cap !== 0n && p.paid + amount > p.cap)) return false;
  t.spent += amount;
  t.free -= amount;
  p.paid += amount;
  return true;
}

/**
 * One batch: check, sign and broadcast every due invoice back to back with consecutive nonces,
 * then wait for all the receipts together. Waiting for each payment to land before sending the
 * next would make the agent's throughput one payment per block.
 */
async function handleBatch(deps: EngineDeps, due: InvoiceRow[], result: TickResult) {
  const { db, client, vault } = deps;
  const tally = await readTally(deps);
  const from = await deps.signer.address();
  const [firstNonce, gasPrice] = await Promise.all([client.getTransactionCount({ address: from, blockTag: "pending" }), client.getGasPrice()]);
  let nonce = firstNonce;
  const sent: { inv: InvoiceRow; hash: Hex; amount: bigint; payee: Address; nameHash: Hex; ref: Hex }[] = [];

  for (const inv of due) {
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
      await notifyBlocked(deps, inv, reason);
      continue;
    }
    if (!needsApproval && !(await fits(deps, tally, payee, amount))) {
      result.deferred++;
      continue; // stays queued; next tick the vault's check() sees the payments above and decides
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
      // 3a. As a UserOperation from the agent's smart account (session key, QDay's bundler), when switched on.
      if (deps.userOp && deps.signer.signUserOp) {
        const via = await payViaUserOp(deps, inv, data, digest);
        if (via === "failed") {
          result.failed++;
          continue;
        }
        if (via) {
          sent.push({ inv, hash: via, amount, payee, nameHash, ref });
          continue;
        }
      }
      // 3. Signed by the separate signer, which re-checks the fingerprint.
      const gas = await client.estimateGas({ account: from, to: vault, data });
      const signed = await deps.signer.sign({
        tx: { chainId: deps.chainId, to: vault, data, nonce, gas: ((gas * 12n) / 10n).toString(), gasPrice: gasPrice.toString() },
        digest,
      });
      await log(db, now, "SIGN", `Signed ${inv.ref}`, `signer ${from}, nonce ${nonce}`, inv.id);
      // 4. Broadcast; the receipt is awaited below with the rest of the batch.
      const hash = await client.sendRawTransaction({ serializedTransaction: signed });
      nonce++;
      await setStatus(db, now, inv.id, "submitting", { tx_hash: hash });
      sent.push({ inv, hash, amount, payee, nameHash, ref });
    } catch (e) {
      // Leave it in `submitting`: reconcile() decides from chain state whether it went through.
      // Stop the batch here: the next payments' nonces would leave a gap.
      console.error("send", inv.ref, e);
      await log(db, deps.now(), "ERROR", `Couldn't send ${inv.ref} yet`, humanError(e), inv.id);
      break;
    }
  }

  // 5. Record each outcome as it lands.
  await Promise.all(
    sent.map(async ({ inv, hash, amount, payee, nameHash, ref }) => {
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
      if (!receipt) return; // still pending: reconcile() picks it up from chain state
      if (receipt.status !== "success") {
        // Usually something changed between the dry run and the block. Ask the vault why.
        const [ok, , reason] = await client
          .readContract({ address: vault, abi: qagentVaultAbi, functionName: "check", args: [payee, nameHash, amount, ref] })
          .catch(() => [true, false, ""] as const);
        if (!ok) {
          result.blocked++;
          await setStatus(db, deps.now(), inv.id, "blocked", { reason });
          await log(db, deps.now(), "BLOCK", `Refused ${inv.ref}: ${reason}`, "The vault refused it when it landed, so no money moved.", inv.id, hash);
        } else {
          result.failed++;
          await setStatus(db, deps.now(), inv.id, "failed", { reason: "transaction reverted" });
          await log(db, deps.now(), "ERROR", `${inv.ref} was refused on-chain`, "The vault rejected the transaction, so no money moved.", inv.id, hash);
        }
        return;
      }
      let requestId: number | null = null;
      // A bundle transaction can carry other contracts' events: read only the vault's.
      for (const l of receipt.logs.filter((x) => x.address.toLowerCase() === vault.toLowerCase())) {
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
        await notify(deps, {
          title: "Approval needed",
          body: `${inv.ref}: ${fmt(amount)} to ${inv.payee_name} is waiting for you.`,
          url: "/#approvals",
          tag: `approval-${requestId}`,
        });
      } else {
        result.paid++;
        await setStatus(db, deps.now(), inv.id, "paid", { reason: "" });
        await log(db, deps.now(), "EXEC", `Paid ${inv.ref}`, `${fmt(amount)} to ${inv.payee_name}`, inv.id, hash);
      }
    }),
  );
}

/**
 * One payment as a UserOperation. Returns the bundle transaction's hash once the operation has run
 * (its receipt is read with the rest of the batch), "failed" if it ran and the vault refused it, or
 * null if the bundler never took it, so the caller pays directly instead. Once the bundler has it,
 * errors propagate: reconcile() decides from chain state whether it landed.
 */
async function payViaUserOp(deps: EngineDeps, inv: InvoiceRow, data: Hex, digest: Hex): Promise<Hex | "failed" | null> {
  const { db, client, vault } = deps;
  const { account, bundlerUrl } = deps.userOp!;
  let opHash: Hex;
  try {
    const op = await prepareUserOp(client, { account, vault, inner: data, bundlerUrl });
    op.signature = await deps.signer.signUserOp!({ chainId: deps.chainId, userOp: op, digest });
    await log(db, deps.now(), "SIGN", `Signed ${inv.ref} as a UserOperation`, `session key of smart account ${account}, nonce ${op.nonce}`, inv.id);
    opHash = await sendUserOp(bundlerUrl, op);
  } catch (e) {
    await log(db, deps.now(), "TICK", `Bundler unavailable for ${inv.ref}; paying directly`, humanError(e), inv.id);
    return null;
  }
  await setStatus(db, deps.now(), inv.id, "submitting", { reason: `UserOperation ${opHash}` });
  const out = await waitUserOp(bundlerUrl, opHash, { timeoutMs: 45_000 });
  await setStatus(db, deps.now(), inv.id, "submitting", { tx_hash: out.transactionHash });
  if (!out.success) {
    await setStatus(db, deps.now(), inv.id, "failed", { reason: "UserOperation reverted" });
    await log(db, deps.now(), "ERROR", `${inv.ref} was refused on-chain`, `UserOperation ${opHash}: the vault rejected it, so no money moved.`, inv.id, out.transactionHash);
    return "failed";
  }
  return out.transactionHash;
}

/** Blocks that look like fraud (not just a cap) are worth a phone notification. */
async function notifyBlocked(deps: EngineDeps, inv: InvoiceRow, reason: string) {
  if (!/name mismatch|unknown payee/.test(reason)) return;
  await notify(deps, {
    title: "Payment blocked",
    body:
      reason === "payee name mismatch"
        ? `${inv.ref}: the wallet doesn't belong to ${inv.payee_name}. Nothing was paid. Check with the supplier by phone.`
        : `${inv.ref}: ${inv.payee_name} isn't a registered payee. Nothing was paid.`,
    url: "/activity",
    tag: `blocked-${inv.id}`,
  });
}

async function notify(deps: EngineDeps, n: PushMessage) {
  if (!deps.notify) return;
  await deps.notify(n).catch((e) => console.error("notify", e));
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
