/**
 * QAgent daemon (Cloudflare Worker + D1).
 *
 * The cron trigger runs `tick()` every minute; nobody needs to keep a tab open.
 *
 * Public, read-only:
 *   GET  /api/health     chain, vault, signer reachability
 *   GET  /api/status     vault state + last ticks: "is it really running?"
 *   GET  /api/log        audit trail of every decision
 *   GET  /api/invoices   invoices and their status
 *   GET  /api/lines      voucher lines the agent manages, with their live state
 *   GET  /api/evidence   one JSON bundle for judges and auditors
 * Owner only (Authorization: Bearer ADMIN_TOKEN):
 *   POST /api/invoices   { text } to have the agent read an invoice, or structured fields
 *   POST /api/lines      { merchant, issuer, label?, target, refillBelow, durationHours, active? }
 * Scheduler (x-daemon-secret: DAEMON_SECRET):
 *   POST /api/tick       run one cycle now
 */
import { createPublicClient, defineChain, formatUnits, getAddress, http, isAddress, parseUnits, type Address } from "viem";
import { aiBaseUrl, invoiceRefHash, planRules, qagentVaultAbi, type ReaderOptions } from "@aevum-kit/aevum";
import { log, type Database, type InvoiceRow } from "./db";
import { tick } from "./engine";
import { ExtractError, extractInvoice, redFlags, validate } from "./extract";
import { localSigner, remoteSigner, type Signer } from "./signer";

export interface Env {
  DB: Database;
  RPC_URL: string;
  CHAIN_ID: string;
  VAULT_ADDRESS: string;
  EXPLORER_URL?: string;
  ADMIN_TOKEN: string;
  DAEMON_SECRET: string;
  /** Service binding to the signer Worker (preferred: the signer then needs no public URL). */
  SIGNER?: { fetch: typeof fetch };
  SIGNER_URL?: string;
  SIGNER_TOKEN?: string;
  /** Development only: sign in-process instead of calling the signer Worker. */
  AGENT_PRIVATE_KEY?: string;
  /** OpenAI-compatible key for the invoice reader: xAI Grok, Groq, OpenAI or another (AI_BASE_URL). */
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  ANTHROPIC_API_KEY?: string;
  AI_MODEL?: string;
  ALLOWED_ORIGIN?: string;
}

const now = () => Math.floor(Date.now() / 1000);

function cors(env: Env): Record<string, string> {
  return {
    "access-control-allow-origin": env.ALLOWED_ORIGIN ?? "*",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };
}

function json(env: Env, body: unknown, status = 200) {
  return new Response(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2), {
    status,
    headers: { "content-type": "application/json", ...cors(env) },
  });
}

function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function client(env: Env) {
  const chain = defineChain({
    id: Number(env.CHAIN_ID),
    name: "Aevum",
    nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
    rpcUrls: { default: { http: [env.RPC_URL] } },
  });
  return createPublicClient({ chain, transport: http(env.RPC_URL) });
}

function readerOptions(env: Env): ReaderOptions {
  // Trim: a key pasted with a stray space or newline would otherwise go to the wrong provider.
  const t = (v?: string) => v?.trim() || undefined;
  return { apiKey: t(env.AI_API_KEY), baseUrl: t(env.AI_BASE_URL), anthropicKey: t(env.ANTHROPIC_API_KEY), model: t(env.AI_MODEL) };
}

function signer(env: Env): Signer {
  if (env.SIGNER && env.SIGNER_TOKEN) {
    // The host is ignored by a service binding; the request goes straight to the signer Worker.
    const binding = env.SIGNER;
    return remoteSigner("https://qagent-signer.internal", env.SIGNER_TOKEN, (input, init) => binding.fetch(input, init));
  }
  if (env.SIGNER_URL && env.SIGNER_TOKEN) return remoteSigner(env.SIGNER_URL, env.SIGNER_TOKEN);
  if (env.AGENT_PRIVATE_KEY) {
    return localSigner(env.AGENT_PRIVATE_KEY as `0x${string}`, {
      chainId: Number(env.CHAIN_ID),
      vault: getAddress(env.VAULT_ADDRESS),
      maxGas: 400_000n,
      maxGasPrice: 20_000_000_000n,
    });
  }
  throw new Error("no signer configured: add the SIGNER service binding (or SIGNER_URL) and SIGNER_TOKEN");
}

export function runTick(env: Env, source: string) {
  return tick(
    {
      db: env.DB,
      client: client(env) as never,
      signer: signer(env),
      vault: getAddress(env.VAULT_ADDRESS),
      chainId: Number(env.CHAIN_ID),
      now,
    },
    source,
  );
}

async function vaultState(env: Env) {
  const c = client(env);
  const vault = getAddress(env.VAULT_ADDRESS) as Address;
  const read = <T>(functionName: string, args: unknown[] = []) =>
    c.readContract({ address: vault, abi: qagentVaultAbi, functionName: functionName as never, args: args as never }) as Promise<T>;
  const day = BigInt(Math.floor(now() / 86400));
  const [paused, policy, free, reserved, spentToday, owner] = await Promise.all([
    read<boolean>("paused"),
    read<readonly [bigint, bigint, bigint]>("policy"),
    read<bigint>("free"),
    read<bigint>("reserved"),
    read<bigint>("spentOnDay", [day]),
    read<Address>("owner"),
  ]);
  const t = (v: bigint) => formatUnits(v, 6);
  return {
    vault,
    owner,
    paused,
    policy: { maxPerPayment: t(policy[0]), dailyCap: t(policy[1]), approvalThreshold: t(policy[2]) },
    balances: { free: t(free), reservedForVouchers: t(reserved), spentToday: t(spentToday) },
  };
}

/**
 * Public: read an invoice with the agent's own reader (the live AI when a key is set) and return
 * what it found. Nothing is stored or paid. Rate-limited, so the AI key can't be run up.
 */
async function readOnly(env: Env, request: Request) {
  const body = (await request.json().catch(() => ({}))) as { text?: unknown };
  const text = typeof body.text === "string" ? body.text.slice(0, 3000) : "";
  if (!text.trim()) return json(env, { error: "send { text }" }, 400);
  const limited = await rateLimit(env, request);
  if (limited) return limited;
  try {
    const r = await extractInvoice(text, readerOptions(env));
    return json(env, { source: r.source, warnings: r.warnings, invoice: { ...r.invoice, amount: r.invoice.amount.toString() } });
  } catch (e) {
    if (e instanceof ExtractError) return json(env, { error: e.message, warnings: redFlags(text) }, 422);
    return json(env, { error: "The reader is unavailable right now." }, 503);
  }
}

/**
 * Public: turn the owner's plain words into proposed rule changes. Nothing is changed here: the
 * owner's wallet signs each change in the web app. Same rate limit as /api/read.
 */
async function planOnly(env: Env, request: Request) {
  const body = (await request.json().catch(() => ({}))) as { text?: unknown };
  const text = typeof body.text === "string" ? body.text : "";
  const limited = await rateLimit(env, request);
  if (limited) return limited;
  try {
    const plan = await planRules(text, readerOptions(env));
    return json(env, JSON.parse(JSON.stringify(plan, (_, v) => (typeof v === "bigint" ? v.toString() : v))));
  } catch (e) {
    if (e instanceof ExtractError) return json(env, { error: e.message }, 422);
    return json(env, { error: "The AI is unavailable right now." }, 503);
  }
}

/** Per-IP and overall limits for the public AI endpoints, so the AI key can't be run up. */
async function rateLimit(env: Env, request: Request): Promise<Response | null> {
  const t = now();
  const ip = request.headers.get("cf-connecting-ip") ?? "?";
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS reads (ip TEXT NOT NULL, ts INTEGER NOT NULL)").run();
  const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM reads WHERE ip = ? AND ts > ?").bind(ip, t - 600).first<{ n: number }>();
  const all = await env.DB.prepare("SELECT COUNT(*) AS n FROM reads WHERE ts > ?").bind(t - 3600).first<{ n: number }>();
  const admin = env.ADMIN_TOKEN && request.headers.get("authorization") === `Bearer ${env.ADMIN_TOKEN}`;
  if (!admin && ((mine?.n ?? 0) >= 15 || (all?.n ?? 0) >= 300)) return json(env, { error: "Too many requests; try again in a few minutes." }, 429);
  await env.DB.prepare("INSERT INTO reads (ip, ts) VALUES (?, ?)").bind(ip, t).run();
  await env.DB.prepare("DELETE FROM reads WHERE ts < ?").bind(t - 86400).run();
  return null;
}

async function addInvoice(env: Env, request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  let extracted;
  let source = "manual";
  let warnings: string[] = [];
  const text = typeof body.text === "string" ? body.text : "";
  try {
    if (text) {
      const r = await extractInvoice(text, readerOptions(env));
      extracted = r.invoice;
      source = r.source;
      warnings = r.warnings;
    } else {
      extracted = validate(body);
    }
  } catch (e) {
    if (e instanceof ExtractError) return json(env, { error: e.message }, 400);
    throw e;
  }
  const t = now();
  const dueAt = extracted.dueAt ?? t;
  try {
    const r = await env.DB.prepare(
      `INSERT INTO invoices (ref, ref_hash, payee_name, payee_address, amount, due_at, source, raw_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        extracted.ref,
        invoiceRefHash(extracted.ref),
        extracted.payeeName,
        extracted.payTo,
        extracted.amount.toString(),
        dueAt,
        source,
        text.slice(0, 4000),
        t,
        t,
      )
      .run();
    await log(
      env.DB,
      t,
      "READ",
      `Read invoice ${extracted.ref}${source === "ai" ? " with AI" : ""}`,
      `${formatUnits(extracted.amount, 6)} tUSD8 to ${extracted.payeeName} (${extracted.payTo}), due ${new Date(dueAt * 1000).toISOString().slice(0, 10)}` +
        (warnings.length ? ` · ⚠ ${warnings.join("; ")}` : ""),
      r.meta.last_row_id,
    );
    return json(env, { id: r.meta.last_row_id, source, warnings, invoice: extracted }, 201);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return json(env, { error: `invoice ${extracted.ref} was already added` }, 409);
    throw e;
  }
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (method === "OPTIONS") return new Response(null, { headers: cors(env) });

  if (path === "/api/read" && method === "POST") return readOnly(env, request);
  if (path === "/api/plan" && method === "POST") return planOnly(env, request);

  if (path === "/api/health" && method === "GET") {
    const out: Record<string, unknown> = { chainId: Number(env.CHAIN_ID), vault: env.VAULT_ADDRESS };
    try {
      out.block = (await client(env).getBlockNumber()).toString();
    } catch (e) {
      out.rpcError = (e as Error).message;
    }
    try {
      out.signer = await signer(env).address();
    } catch (e) {
      out.signerError = (e as Error).message;
    }
    const ro = readerOptions(env);
    out.ai = ro.apiKey
      ? `on (${ro.model || "auto"} via ${new URL(aiBaseUrl(ro.apiKey, ro.baseUrl)).host}, key ${ro.apiKey.slice(0, 4)}…)`
      : env.ANTHROPIC_API_KEY
        ? `on (${env.AI_MODEL || "claude-haiku-5-5"} via api.anthropic.com)`
        : "off (rules parser)";
    return json(env, out);
  }

  if (path === "/api/status" && method === "GET") {
    const ticks = await env.DB.prepare("SELECT ts, source, ms, outcome FROM ticks ORDER BY id DESC LIMIT 10").all();
    const counts = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM invoices GROUP BY status").all();
    let vault: unknown;
    try {
      vault = await vaultState(env);
    } catch (e) {
      vault = { error: (e as Error).message };
    }
    const last = ticks.results[0] as { ts: number } | undefined;
    return json(env, {
      running: !!last && now() - last.ts < 180,
      lastTickSecondsAgo: last ? now() - last.ts : null,
      vault,
      invoices: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
      ticks: ticks.results,
    });
  }

  if (path === "/api/log" && method === "GET") {
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 100), 500);
    const rows = await env.DB.prepare("SELECT * FROM log ORDER BY id DESC LIMIT ?").bind(limit).all();
    return json(env, rows.results);
  }

  if (path === "/api/invoices" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, ref, payee_name, payee_address, amount, due_at, status, reason, source, tx_hash, request_id, created_at, updated_at FROM invoices ORDER BY id DESC LIMIT 200",
    ).all<InvoiceRow>();
    return json(env, rows.results.map((r) => ({ ...r, amountFormatted: formatUnits(BigInt(r.amount), 6) })));
  }

  if (path === "/api/evidence" && method === "GET") {
    const explorer = env.EXPLORER_URL ?? "https://explorer-test.qday.info";
    const [invoices, logRows, tickCount, lineTargets, redemptions] = await Promise.all([
      env.DB.prepare("SELECT ref, payee_name, payee_address, amount, status, reason, tx_hash, request_id, updated_at FROM invoices ORDER BY id").all<InvoiceRow>(),
      env.DB.prepare("SELECT ts, kind, title, detail, tx_hash FROM log ORDER BY id DESC LIMIT 200").all(),
      env.DB.prepare("SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM ticks").first(),
      env.DB.prepare("SELECT merchant, issuer, label, target, refill_below, duration, active FROM line_targets").all<Record<string, string>>(),
      env.DB.prepare("SELECT tx_hash, merchant, line_id, amount, ts FROM redemptions ORDER BY ts DESC LIMIT 100").all<Record<string, string>>(),
    ]);
    let vault: unknown;
    try {
      vault = await vaultState(env);
    } catch (e) {
      vault = { error: (e as Error).message };
    }
    return json(env, {
      generatedAt: new Date().toISOString(),
      network: { name: "QDay Aevum testnet", chainId: Number(env.CHAIN_ID) },
      vault,
      vaultUrl: `${explorer}/address/${env.VAULT_ADDRESS}`,
      daemon: tickCount,
      invoices: invoices.results.map((r) => ({
        ...r,
        amount: formatUnits(BigInt(r.amount), 6),
        txUrl: r.tx_hash ? `${explorer}/tx/${r.tx_hash}` : null,
      })),
      managedLines: lineTargets.results.map((r) => ({
        ...r,
        target: formatUnits(BigInt(r.target), 6),
        refill_below: formatUnits(BigInt(r.refill_below), 6),
      })),
      voucherRedemptions: redemptions.results.map((r) => ({
        ...r,
        amount: formatUnits(BigInt(r.amount), 6),
        txUrl: `${explorer}/tx/${r.tx_hash}`,
      })),
      log: logRows.results,
    });
  }

  if (path === "/api/invoices" && method === "POST") {
    if (!sameSecret(request.headers.get("authorization") ?? "", `Bearer ${env.ADMIN_TOKEN}`)) {
      return json(env, { error: "unauthorised" }, 401);
    }
    return addInvoice(env, request);
  }

  if (path === "/api/lines" && method === "GET") {
    const targets = await env.DB.prepare("SELECT * FROM line_targets ORDER BY created_at").all<Record<string, unknown>>();
    const c = client(env);
    const out = [];
    for (const tg of targets.results) {
      let line: unknown = null;
      try {
        const [issuer, expiresAt, limit, redeemed, id, byAgent] = await c.readContract({
          address: getAddress(env.VAULT_ADDRESS),
          abi: qagentVaultAbi,
          functionName: "lines",
          args: [tg.merchant as Address],
        });
        line = limit === 0n ? null : { id: Number(id), issuer, expiresAt: Number(expiresAt), limit: formatUnits(limit, 6), redeemed: formatUnits(redeemed, 6), available: formatUnits(limit - redeemed, 6), byAgent };
      } catch {
        /* RPC hiccup: show the target without live state */
      }
      out.push({
        ...tg,
        target: formatUnits(BigInt(tg.target as string), 6),
        refill_below: formatUnits(BigInt(tg.refill_below as string), 6),
        line,
      });
    }
    return json(env, out);
  }

  if (path === "/api/lines" && method === "POST") {
    if (!sameSecret(request.headers.get("authorization") ?? "", `Bearer ${env.ADMIN_TOKEN}`)) {
      return json(env, { error: "unauthorised" }, 401);
    }
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const merchant = String(b.merchant ?? "");
    const issuer = String(b.issuer ?? "");
    const amt = (k: string) => {
      const v = String(b[k] ?? "");
      if (!/^\d+(\.\d{1,6})?$/.test(v)) throw new Error(`${k} must be a tUSD8 amount like "2.5"`);
      return parseUnits(v, 6);
    };
    try {
      if (!isAddress(merchant) || !isAddress(issuer)) throw new Error("merchant and issuer must be addresses");
      const target = amt("target");
      const refill = amt("refillBelow");
      if (target === 0n || refill > target) throw new Error("target must be above zero and at least refillBelow");
      const hours = Number(b.durationHours);
      if (!(hours >= 1 && hours <= 24 * 90)) throw new Error("durationHours must be between 1 and 2160");
      const active = b.active === false ? 0 : 1;
      const label = String(b.label ?? "").slice(0, 60);
      const t = now();
      await env.DB.prepare(
        `INSERT INTO line_targets (merchant, issuer, label, target, refill_below, duration, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(merchant) DO UPDATE SET issuer = excluded.issuer, label = excluded.label, target = excluded.target,
           refill_below = excluded.refill_below, duration = excluded.duration, active = excluded.active, updated_at = excluded.updated_at`,
      )
        .bind(merchant.toLowerCase(), getAddress(issuer), label, target.toString(), refill.toString(), Math.round(hours * 3600), active, t, t)
        .run();
      await log(env.DB, t, "CONFIG", `${active ? "Managing" : "Stopped managing"} lines for ${label || merchant}`, `${formatUnits(target, 6)} tUSD8 available, top up below ${formatUnits(refill, 6)}, ${hours}h per line, rider ${issuer}`);
      return json(env, { ok: true }, 201);
    } catch (e) {
      return json(env, { error: (e as Error).message }, 400);
    }
  }

  if (path === "/api/tick" && method === "POST") {
    if (!sameSecret(request.headers.get("x-daemon-secret") ?? "", env.DAEMON_SECRET)) {
      return json(env, { error: "unauthorised" }, 401);
    }
    return json(env, await runTick(env, "manual"));
  }

  return json(env, { error: "not found" }, 404);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env).catch((e) => json(env, { error: (e as Error).message }, 500));
  },
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(runTick(env, "cron"));
  },
};
