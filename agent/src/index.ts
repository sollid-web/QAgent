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
 *   GET  /api/evidence   one JSON bundle for judges and auditors
 * Owner only (Authorization: Bearer ADMIN_TOKEN):
 *   POST /api/invoices   { text } to have the agent read an invoice, or structured fields
 * Scheduler (x-daemon-secret: DAEMON_SECRET):
 *   POST /api/tick       run one cycle now
 */
import { createPublicClient, defineChain, formatUnits, getAddress, http, type Address } from "viem";
import { invoiceRefHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { log, type Database, type InvoiceRow } from "./db";
import { tick } from "./engine";
import { ExtractError, extractInvoice, validate } from "./extract";
import { localSigner, remoteSigner, type Signer } from "./signer";

export interface Env {
  DB: Database;
  RPC_URL: string;
  CHAIN_ID: string;
  VAULT_ADDRESS: string;
  EXPLORER_URL?: string;
  ADMIN_TOKEN: string;
  DAEMON_SECRET: string;
  SIGNER_URL?: string;
  SIGNER_TOKEN?: string;
  /** Development only: sign in-process instead of calling the signer Worker. */
  AGENT_PRIVATE_KEY?: string;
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

function signer(env: Env): Signer {
  if (env.SIGNER_URL && env.SIGNER_TOKEN) return remoteSigner(env.SIGNER_URL, env.SIGNER_TOKEN);
  if (env.AGENT_PRIVATE_KEY) {
    return localSigner(env.AGENT_PRIVATE_KEY as `0x${string}`, {
      chainId: Number(env.CHAIN_ID),
      vault: getAddress(env.VAULT_ADDRESS),
      maxGas: 400_000n,
      maxGasPrice: 20_000_000_000n,
    });
  }
  throw new Error("no signer configured: set SIGNER_URL + SIGNER_TOKEN");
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

async function addInvoice(env: Env, request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  let extracted;
  let source = "manual";
  const text = typeof body.text === "string" ? body.text : "";
  try {
    if (text) {
      const r = await extractInvoice(text, { apiKey: env.ANTHROPIC_API_KEY, model: env.AI_MODEL });
      extracted = r.invoice;
      source = r.source;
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
      `${formatUnits(extracted.amount, 6)} tUSD8 to ${extracted.payeeName} (${extracted.payTo}), due ${new Date(dueAt * 1000).toISOString().slice(0, 10)}`,
      r.meta.last_row_id,
    );
    return json(env, { id: r.meta.last_row_id, source, invoice: extracted }, 201);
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
    out.ai = env.ANTHROPIC_API_KEY ? "on" : "off (rules parser)";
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
    const [invoices, logRows, tickCount] = await Promise.all([
      env.DB.prepare("SELECT ref, payee_name, payee_address, amount, status, reason, tx_hash, request_id, updated_at FROM invoices ORDER BY id").all<InvoiceRow>(),
      env.DB.prepare("SELECT ts, kind, title, detail, tx_hash FROM log ORDER BY id DESC LIMIT 200").all(),
      env.DB.prepare("SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM ticks").first(),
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
      log: logRows.results,
    });
  }

  if (path === "/api/invoices" && method === "POST") {
    if (!sameSecret(request.headers.get("authorization") ?? "", `Bearer ${env.ADMIN_TOKEN}`)) {
      return json(env, { error: "unauthorised" }, 401);
    }
    return addInvoice(env, request);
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
