import { NextResponse } from "next/server";
import { BaseError, formatEther, isHex, type Hex, type PublicClient } from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, isAnvilAccount, localAnvil } from "@aevum-kit/aevum";

/**
 * Shared rails for the routes that spend the relayer's gas: /api/relay (gasless checkout),
 * /api/redeem (offline vouchers) and /api/pay-by-sig (agent payments signed offline).
 *
 * The relayer key is RELAYER_PRIVATE_KEY, a server-only environment variable (never NEXT_PUBLIC_):
 * use a dedicated key that holds only a little tQDAY, nothing else. anvil's public dev keys are
 * refused outside local chains.
 *
 * The per-minute caps and in-flight locks live in this process's memory. On one server that is
 * enough. On serverless (Vercel) each instance has its own copy, so a burst of cold starts can
 * slip past the per-minute cap. The daily cap does not: on Aevum it counts transactions the
 * relayer address has sent since 00:00 UTC (public explorer), plus sends this process has made
 * that the explorer has not indexed yet. If the explorer is down, the in-process counter remains.
 */

// This module holds the relayer key. Fail loudly if a client component ever imports it.
if (typeof window !== "undefined") throw new Error("web/src/lib/relayer.ts is server-only");

export const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);
export const isDev = process.env.NODE_ENV !== "production";

/** Largest JSON body any relayer route reads. A batch of 20 passkey vouchers fits comfortably. */
export const MAX_BODY_BYTES = 32 * 1024;
/** All relayer routes together, per minute: a ceiling on gas burn even from many IPs. */
const GLOBAL_PER_MINUTE = Number(process.env.RELAYER_GLOBAL_PER_MINUTE ?? 60);
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);
/** Keep this much tQDAY on top of the estimate, for gas price moves between estimate and send. */
const GAS_HEADROOM_PERCENT = 150n;

// ---- the key ----

// One account for the whole process, so viem's nonce manager can hand out nonces to concurrent
// requests (across all routes) without two transactions colliding.
let cachedAccount: PrivateKeyAccount | null | undefined;
function loadAccount(): PrivateKeyAccount | null {
  if (cachedAccount !== undefined) return cachedAccount;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedAccount;
}

/** The relayer account to use on `chainId`, or undefined if it isn't configured (or is an anvil key off a local chain). */
export function relayerAccount(chainId: number): PrivateKeyAccount | undefined {
  const account = loadAccount();
  if (!account) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(chainId)) return undefined;
  return account;
}

// ---- limits ----

const hits = new Map<string, number[]>();
/** Count a hit in `bucket`; true if it is over `max` in the last minute. */
export function rateLimited(bucket: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  return recent.length > max;
}

/** Per-IP limit for one route, plus the shared ceiling across every relayer route. */
export function requestLimited(req: Request, route: string, perIpPerMinute: number): string | null {
  if (rateLimited(`${route}:ip:${clientIp(req)}`, perIpPerMinute)) return "Too many requests. Wait a minute.";
  if (rateLimited("global", GLOBAL_PER_MINUTE)) return "The relayer is busy. Try again in a minute.";
  return null;
}

let day = "";
let sentToday = 0;
function rollDay() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sentToday = 0;
  }
}
/** True if the relayer has sent its daily allowance of transactions (shared by all routes). */
export async function overDailyLimit(scope?: { chainId?: number; address?: string }): Promise<boolean> {
  rollDay();
  if (sentToday >= DAILY_TX_LIMIT) return true;
  const address = scope?.address?.toLowerCase();
  if (!address || scope?.chainId !== AEVUM_CHAIN_ID) return false;
  const chain = await chainSendsToday(address);
  if (chain === null) return false;
  const pending = book && book.day === day && book.address === address ? book.pending : 0;
  return chain + pending >= DAILY_TX_LIMIT;
}
export function countSent(address?: string) {
  rollDay();
  sentToday++;
  const key = address?.toLowerCase();
  if (book && book.day === day && (!key || book.address === key)) book.pending++;
}

const AEVUM_CHAIN_ID = 44005;
const EXPLORER_TXLIST = "https://explorer-test.qday.info/api";
type DayBook = { day: string; address: string; chain: number; at: number; pending: number };
let book: DayBook | null = null;

/**
 * How many transactions `address` has sent since 00:00 UTC, from the public explorer.
 * Null when the explorer can't be read, so the caller keeps the in-process counter only.
 */
async function chainSendsToday(address: string): Promise<number | null> {
  if (book && book.day === day && book.address === address && Date.now() - book.at < 15_000) return book.chain;
  const start = Date.parse(`${day}T00:00:00Z`) / 1000;
  try {
    const url = `${EXPLORER_TXLIST}?module=account&action=txlist&address=${address}&page=1&offset=1000&sort=desc`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const body = (await res.json()) as { message?: string; result?: { timeStamp?: string; from?: string }[] | string };
    if (body.message === "No transactions found") {
      rememberChain(address, 0);
      return 0;
    }
    if (!Array.isArray(body.result)) return null;
    let chain = 0;
    for (const tx of body.result) {
      const ts = Number(tx.timeStamp);
      if (!Number.isFinite(ts) || ts < start) break;
      if (tx.from?.toLowerCase() === address) chain++;
    }
    if (body.result.length === 1000) {
      const oldest = Number(body.result.at(-1)?.timeStamp);
      if (Number.isFinite(oldest) && oldest >= start) chain = Math.max(chain, DAILY_TX_LIMIT);
    }
    rememberChain(address, chain);
    return chain;
  } catch {
    return null;
  }
}

function rememberChain(address: string, chain: number) {
  const same = book && book.day === day && book.address === address;
  const prevChain = same ? book!.chain : 0;
  const prevPending = same ? book!.pending : 0;
  book = {
    day,
    address,
    chain,
    at: Date.now(),
    pending: Math.max(0, prevPending - Math.max(0, chain - prevChain)),
  };
}

const inFlight = new Map<string, number>();
/** Lock `key` (an order, a voucher, a payment ref) while it is being submitted. False if already locked. */
export function claimInFlight(key: string, ttlMs = 120_000): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > ttlMs) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}
export function releaseInFlight(keys: string | string[]) {
  for (const k of Array.isArray(keys) ? keys : [keys]) inFlight.delete(k);
}

// ---- requests ----

/**
 * The caller's IP. Clients can write any X-Forwarded-For they like, so never trust its first entry.
 * Set TRUSTED_IP_HEADER to the header your host sets itself (Vercel: x-vercel-forwarded-for,
 * Cloudflare: cf-connecting-ip). Otherwise this takes the entry your own proxy appended last.
 */
export function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) {
    const pinned = req.headers.get(trusted)?.split(",")[0]?.trim();
    if (pinned) return pinned;
  }
  // The host sets these. A caller can forge X-Forwarded-For, so it is only the fallback.
  for (const header of ["x-vercel-forwarded-for", "cf-connecting-ip"]) {
    const value = req.headers.get(header)?.split(",")[0]?.trim();
    if (value) return value;
  }
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** The JSON object in the body, or an error response (not JSON, not an object, or too large). */
export async function readJson(req: Request, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown> | NextResponse> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return fail("Request too large.", 413);
  let text: string;
  try {
    text = await req.text();
  } catch {
    return fail("Invalid request.");
  }
  if (text.length > maxBytes) return fail("Request too large.", 413);
  try {
    const body = JSON.parse(text) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) return fail("Invalid JSON.");
    return body as Record<string, unknown>;
  } catch {
    return fail("Invalid JSON.");
  }
}

export const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);

/** Unix seconds, from the server's clock. */
export const nowSeconds = () => Math.floor(Date.now() / 1000);

// ---- gas ----

/**
 * Refuse before sending if the relayer can't pay for `gas` at today's price (with headroom).
 * Returns an error message, or null when there is enough.
 */
export async function lacksGas(client: PublicClient, account: PrivateKeyAccount, gas: bigint): Promise<string | null> {
  const [balance, gasPrice] = await Promise.all([client.getBalance({ address: account.address }), client.getGasPrice()]);
  const need = (gas * gasPrice * GAS_HEADROOM_PERCENT) / 100n;
  if (balance >= need) return null;
  console.error(`[relayer] ${account.address} has ${formatEther(balance)} tQDAY, needs ${formatEther(need)}`);
  return "The relayer is out of gas right now. Try again later or submit from your own wallet.";
}

/** "insufficient funds" from the node means the RELAYER is out of gas, not the user. */
export function relayerOutOfGas(e: unknown): boolean {
  return e instanceof BaseError && /insufficient funds/i.test(e.message);
}
