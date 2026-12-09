// QAgent line manager.
//
// The owner tells the daemon which merchant lines to look after (POST /api/lines): who the
// merchant is, which rider key, how much should be available, when to top up and how long a
// line should last. Each tick, for every target, the daemon:
//   - closes the line if it has ended, releasing what wasn't used back to the vault,
//   - opens a fresh line if there is none,
//   - tops up a line it opened when what's left drops below the threshold,
// and watches redemptions for unusual bursts (plus revoked rider keys, relayed offline payments
// and settlements the vault skipped, which it writes to the log).
//
// The vault is the authority: the daemon dry-runs every call first (eth_call as the agent) and
// skips anything the vault would refuse (merchant or rider not approved, over the agent's
// per-line limit, reserve budget or maximum duration). Then the same separate signer as for
// payments signs it, and only if the call matches the fingerprint taken at the dry run.

import {
  BaseError,
  ContractFunctionRevertedError,
  decodeEventLog,
  encodeFunctionData,
  formatUnits,
  getAbiItem,
  toFunctionSelector,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { getLogsChunked, qagentVaultAbi, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { log, type Database } from "./db";
import { payDigest, type Signer } from "./signer";
import type { PushMessage } from "./push";

export interface LineDeps {
  db: Database;
  client: PublicClient;
  signer: Signer;
  vault: Address;
  chainId: number;
  now: () => number;
  /** Phone notifications to the owner (push.ts), when configured. */
  notify?: (n: PushMessage) => Promise<unknown>;
}

export interface LineTarget {
  merchant: string;
  issuer: string;
  label: string;
  target: string; // tUSD8 base units that should be available on the line
  refill_below: string; // top up when what's left drops below this
  duration: number; // seconds a line should last
  active: number;
}

export interface LineTickResult {
  opened: number;
  toppedUp: number;
  closed: number;
  skipped: number;
  alerts: number;
}

/** Redemptions within this window that together exceed ALERT_SHARE of the line raise an alert. */
export const ALERT_WINDOW = 3600;
export const ALERT_SHARE = 0.5;
export const ALERT_COUNT = 10;
/** A line ending within this long is extended when topped up. */
const EXTEND_IF_ENDING_WITHIN = 86400;

const t = (units: bigint | string) => `${formatUnits(BigInt(units), TUSD8_DECIMALS)} tUSD8`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type LineState = { issuer: Address; expiresAt: bigint; limit: bigint; redeemed: bigint; id: bigint; byAgent: boolean };

async function readLine(deps: LineDeps, merchant: Address): Promise<LineState> {
  const [issuer, expiresAt, limit, redeemed, id, byAgent] = await deps.client.readContract({
    address: deps.vault,
    abi: qagentVaultAbi,
    functionName: "lines",
    args: [merchant],
  });
  return { issuer, expiresAt, limit, redeemed, id, byAgent };
}

/** The vault's reason for refusing, in its own words (e.g. "MerchantNotApproved"). */
function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) return r.data?.errorName ?? r.shortMessage;
    return e.shortMessage;
  }
  return (e as Error).message;
}

/**
 * Dry-run a vault call as the agent, then sign and send it. Returns the tx hash, or null with the
 * vault's reason if the dry run says the vault would refuse.
 */
async function send(
  deps: LineDeps,
  functionName: "openLine" | "extendLine" | "closeLine",
  args: readonly unknown[],
): Promise<{ hash: Hex } | { refused: string }> {
  const { client, vault } = deps;
  const from = await deps.signer.address();
  try {
    await client.simulateContract({ account: from, address: vault, abi: qagentVaultAbi, functionName, args } as never);
  } catch (e) {
    return { refused: revertReason(e) };
  }
  const data = encodeFunctionData({ abi: qagentVaultAbi, functionName, args } as never);
  const digest = payDigest(deps.chainId, vault, data);
  const [nonce, gasPrice, gas] = await Promise.all([
    client.getTransactionCount({ address: from, blockTag: "pending" }),
    client.getGasPrice(),
    client.estimateGas({ account: from, to: vault, data }),
  ]);
  const signed = await deps.signer.sign({
    tx: { chainId: deps.chainId, to: vault, data, nonce, gas: ((gas * 12n) / 10n).toString(), gasPrice: gasPrice.toString() },
    digest,
  });
  const hash = await client.sendRawTransaction({ serializedTransaction: signed });
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 45_000 });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted on-chain (${hash})`);
  return { hash };
}

export async function manageLines(deps: LineDeps): Promise<LineTickResult> {
  const { db, client, vault } = deps;
  const result: LineTickResult = { opened: 0, toppedUp: 0, closed: 0, skipped: 0, alerts: 0 };

  const [maxPerLine, , maxDuration] = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "linePolicy" });
  const targets = await db.prepare("SELECT * FROM line_targets WHERE active = 1 ORDER BY merchant").all<LineTarget>();
  if (maxPerLine === 0n || maxDuration === 0n) {
    if (targets.results.length) await noteOnce(deps, "lines-off", "Line manager is off", "The owner hasn't allowed the agent to manage lines (Rules → Agent as line manager).");
    return result;
  }

  // Line times follow the chain's clock: that's what the vault judges expiry by.
  const chainNow = Number((await client.getBlock()).timestamp);
  for (const tg of targets.results) {
    const now = deps.now();
    const merchant = tg.merchant as Address;
    const issuer = tg.issuer as Address;
    const target = BigInt(tg.target);
    const refillBelow = BigInt(tg.refill_below);
    const name = tg.label || short(merchant);
    let line = await readLine(deps, merchant);

    // 1. An ended line: release what wasn't used, then start fresh below.
    if (line.limit > 0n && line.expiresAt < BigInt(chainNow)) {
      const r = await send(deps, "closeLine", [merchant]);
      if ("refused" in r) {
        result.skipped++;
        await log(db, now, "BLOCK", `Couldn't close ${name}'s ended line`, r.refused);
        continue;
      }
      result.closed++;
      await log(db, now, "LINE", `Closed ${name}'s ended line #${line.id}`, `${t(line.limit - line.redeemed)} went back to the vault`, null, r.hash);
      line = await readLine(deps, merchant);
    }

    // 1b. The rider's phone was reported lost (key revoked): never open or top up for it again.
    //     Close the line once it ends (releasing what's left), then stop looking after it.
    if (await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [issuer] })) {
      const atRisk = line.limit > 0n && line.issuer.toLowerCase() === issuer.toLowerCase() ? line.limit - line.redeemed : 0n;
      if (atRisk === 0n || line.limit === 0n) {
        await db.prepare("UPDATE line_targets SET active = 0, updated_at = ? WHERE merchant = ?").bind(now, tg.merchant).run();
        await log(db, now, "LINE", `Stopped looking after ${name}'s line`, `Rider key ${short(issuer)} was reported lost. Nothing left at risk on this line.`);
      } else {
        await noteOnce(
          deps,
          `lost:${merchant}:${line.id}`,
          `Stopped refilling ${name}'s line: rider's phone reported lost`,
          `Rider key ${short(issuer)} is revoked. ${t(atRisk)} is still on line #${line.id} until it ends ${new Date(Number(line.expiresAt) * 1000).toUTCString()}; the agent will close it then and the rest goes back to the vault.`,
          "ALERT",
        );
      }
      result.skipped++;
      continue;
    }

    const duration = BigInt(Math.min(tg.duration, Number(maxDuration)));

    // 2. No line: open one.
    if (line.limit === 0n) {
      const limit = target < maxPerLine ? target : maxPerLine;
      const r = await send(deps, "openLine", [merchant, issuer, limit, BigInt(chainNow) + duration]);
      if ("refused" in r) {
        result.skipped++;
        await noteOnce(deps, `open:${merchant}:${r.refused}`, `Vault refused a line for ${name}`, explain(r.refused));
        continue;
      }
      result.opened++;
      const opened = await readLine(deps, merchant);
      await log(db, now, "LINE", `Opened line #${opened.id} for ${name}`, `${t(limit)} reserved for rider ${short(issuer)}, for ${Math.round(Number(duration) / 3600)}h`, null, r.hash);
      continue;
    }

    // 3. A line the owner opened, or bound to a different rider: leave it alone.
    if (!line.byAgent || line.issuer.toLowerCase() !== issuer.toLowerCase()) {
      result.skipped++;
      await noteOnce(deps, `foreign:${merchant}:${line.id}`, `Leaving ${name}'s line #${line.id} alone`, line.byAgent ? "It's bound to a different rider key." : "The owner opened or took over this line.");
      continue;
    }

    // 4. Running low: top it up, within the agent's per-line maximum.
    const left = line.limit - line.redeemed;
    if (left >= refillBelow) continue;
    let newLimit = line.redeemed + target;
    if (newLimit > maxPerLine) newLimit = maxPerLine;
    let newExpiry = line.expiresAt;
    if (line.expiresAt - BigInt(chainNow) < BigInt(EXTEND_IF_ENDING_WITHIN)) newExpiry = BigInt(chainNow) + duration;
    if (newLimit <= line.limit && newExpiry === line.expiresAt) {
      await noteOnce(deps, `capped:${merchant}:${line.id}`, `${name}'s line #${line.id} is at the agent's per-line maximum`, `Only ${t(left)} left. The agent will open a fresh line when this one ends.`);
      continue;
    }
    if (newLimit < line.limit) newLimit = line.limit;
    const r = await send(deps, "extendLine", [merchant, newLimit, newExpiry]);
    if ("refused" in r) {
      result.skipped++;
      await noteOnce(deps, `extend:${merchant}:${line.id}:${r.refused}`, `Vault refused a top-up for ${name}`, explain(r.refused));
      continue;
    }
    result.toppedUp++;
    await log(db, now, "LINE", `Topped up ${name}'s line #${line.id}`, `${t(left)} left → ${t(newLimit - line.redeemed)} available`, null, r.hash);
  }

  result.alerts = await watchRedemptions(deps);
  return result;
}

/** Blocks scanned for vault events per tick: 10 getLogs calls, well inside a Worker's subrequest budget. */
export const MAX_SCAN_BLOCKS = 10_000n;

/**
 * Record redemptions since the last scan and raise an ALERT when one line sees a burst: more than
 * half of its limit, or ten vouchers, within an hour. The agent can't pause the vault (only the
 * owner can), so an alert is a prompt for the owner to look and pause if needed.
 */
async function watchRedemptions(deps: LineDeps): Promise<number> {
  const { db, client, vault } = deps;
  const now = deps.now();
  const head = await client.getBlockNumber();
  const saved = await db.prepare("SELECT value FROM config WHERE key = 'scan_block'").first<{ value: string }>();
  const from = saved ? BigInt(saved.value) + 1n : head > 2000n ? head - 2000n : 0n;
  if (from > head) return 0;
  // A Worker invocation gets a limited number of subrequests and getLogs goes 1,000 blocks at a time, so a
  // cursor far behind (the line manager just switched on) catches up over several ticks instead of failing every one.
  const to = head - from + 1n > MAX_SCAN_BLOCKS ? from + MAX_SCAN_BLOCKS - 1n : head;
  const events = (["VoucherRedeemed", "IssuerRevoked", "PaymentRelayed", "SettlementRejected"] as const).map(
    (name) => getAbiItem({ abi: qagentVaultAbi as Abi, name }) as AbiEvent,
  );
  const logs = await getLogsChunked(client, { address: vault, events, fromBlock: from, toBlock: to });
  for (const raw of logs as unknown as { data: Hex; topics: [Hex, ...Hex[]]; transactionHash: Hex }[]) {
    let ev;
    try {
      ev = decodeEventLog({ abi: qagentVaultAbi, data: raw.data, topics: raw.topics });
    } catch {
      continue;
    }
    if (ev.eventName === "VoucherRedeemed") {
      const a = ev.args;
      await db
        .prepare("INSERT OR IGNORE INTO voucher_redemptions (merchant, voucher_id, tx_hash, line_id, amount, ts) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(a.merchant.toLowerCase(), a.voucherId, raw.transactionHash, Number(a.lineId), a.amount.toString(), now)
        .run();
    } else if (ev.eventName === "IssuerRevoked") {
      await log(db, now, "ALERT", `Owner revoked rider key ${short(ev.args.issuer)}`, "No new lines or top-ups for it. Its open line still pays out vouchers merchants already accepted, until it ends.", null, raw.transactionHash);
    } else if (ev.eventName === "PaymentRelayed") {
      await log(db, now, "EXEC", `Relayed an offline-signed payment`, `ref ${short(ev.args.ref)}, signed by ${short(ev.args.agent)}, submitted by ${short(ev.args.relayer)}${ev.args.requestId > 0n ? `, waiting for approval as request #${ev.args.requestId - 1n}` : ""}`, null, raw.transactionHash);
    } else if (ev.eventName === "SettlementRejected") {
      await log(db, now, "BLOCK", `Vault skipped a queued settlement`, `item ${short(ev.args.key)} refused: ${errorName(ev.args.errorSelector)}`, null, raw.transactionHash);
    }
  }
  await db
    .prepare("INSERT INTO config (key, value, updated_at) VALUES ('scan_block', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(to.toString(), now)
    .run();

  let alerts = 0;
  const recent = await db
    .prepare("SELECT merchant, line_id, COUNT(*) AS n, SUM(CAST(amount AS INTEGER)) AS total FROM voucher_redemptions WHERE ts > ? GROUP BY merchant, line_id")
    .bind(now - ALERT_WINDOW)
    .all<{ merchant: string; line_id: number; n: number; total: number }>();
  for (const r of recent.results) {
    const line = await readLine(deps, r.merchant as Address);
    if (Number(line.id) !== r.line_id || line.limit === 0n) continue;
    const share = r.total / Number(line.limit);
    if (share > ALERT_SHARE || r.n >= ALERT_COUNT) {
      const fresh = await noteOnce(
        deps,
        `burst:${r.merchant}:${r.line_id}:${Math.floor(now / ALERT_WINDOW)}`,
        `Unusual voucher activity at ${short(r.merchant)}`,
        `${r.n} vouchers worth ${t(BigInt(r.total))} on line #${r.line_id} in the last hour (${Math.round(share * 100)}% of the line). If this wasn't expected, pause the agent and check the rider's phone.`,
        "ALERT",
      );
      if (fresh) {
        alerts++;
        await deps.notify?.({
          title: "Unusual voucher activity",
          body: `${r.n} vouchers worth ${t(BigInt(r.total))} at ${short(r.merchant)} in the last hour. If you didn't expect this, pause the agent.`,
          url: "/activity",
          tag: `burst-${r.merchant}-${r.line_id}`,
        }).catch((e) => console.error("notify", e));
      }
    }
  }
  return alerts;
}

/** Log something once per key, so a condition that persists doesn't flood the log every minute. */
async function noteOnce(deps: LineDeps, key: string, title: string, detail: string, kind: "LINE" | "BLOCK" | "ALERT" = "BLOCK") {
  const r = await deps.db
    .prepare("INSERT OR IGNORE INTO config (key, value, updated_at) VALUES (?, '1', ?)")
    .bind(`note:${key}`, deps.now())
    .run();
  if (r.meta.changes === 0) return false;
  await log(deps.db, deps.now(), kind, title, detail);
  return true;
}

/** The vault error a 4-byte selector stands for ("Expired", "OverLine"…), or the raw selector. */
function errorName(selector: Hex): string {
  if (selector === "0x00000000") return "no reason given";
  for (const item of qagentVaultAbi) {
    if (item.type === "error" && toFunctionSelector(item as never) === selector) return item.name;
  }
  return selector;
}

function explain(reason: string): string {
  const m: Record<string, string> = {
    MerchantNotApproved: "The owner hasn't approved this merchant for agent lines.",
    IssuerNotApproved: "The owner hasn't approved this rider key for agent lines.",
    OverAgentLineLimit: "That's more than the agent may put on one line.",
    OverAgentReserve: "The agent is already at the total it may keep reserved.",
    LineTooLong: "That's longer than the agent may make a line last.",
    InsufficientFree: "Not enough free tUSD8 in the vault.",
    Paused: "The vault is paused.",
    NotAgent: "The signer's key isn't the vault's agent.",
  };
  return m[reason] ?? reason;
}
