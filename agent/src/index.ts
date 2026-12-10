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
import { aiBaseUrl, askModelJson, invoiceRefHash, ONCHAIN_PROOFS, payeeNameHash, planRules, qagentVaultAbi, TUSD8_DECIMALS, type ReaderOptions } from "@aevum-kit/aevum";
import { log, type Database, type InvoiceRow } from "./db";
import { tick } from "./engine";
import { ExtractError, extractInvoice, redFlags, validate } from "./extract";
import { ensureSchema } from "./migrate";
import { notifyOwner, sendPush, subscribe, vapid } from "./push";
import { humanError } from "./humanize";
import { localSigner, remoteSigner, type Signer } from "./signer";
import { DEFAULT_BUNDLER_URL } from "./userop";
import {
  createQDayAuditSeal,
  sealAudit,
  sha256Hex,
  type AuditItem,
  type AuditItemType,
  type AuditProof,
  type QDayPqAuditSeal,
} from "./pq-seal";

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
  /** "direct" (default): the agent's EOA sends vault.pay. "userop": via SMART_ACCOUNT and the bundler. */
  EXECUTION_MODE?: string;
  /** Same switch as EXECUTION_MODE=userop: "true" routes vault.pay through the bundler. Default false. */
  USE_BUNDLER?: string;
  /** QAgentSessionAccount the agent pays through in userop mode (allowed as an agent on the vault). */
  SMART_ACCOUNT?: string;
  BUNDLER_URL?: string;
  /** 32-byte ML-DSA-65 seed, set with `wrangler secret put PQ_ML_DSA65_SEED`. */
  PQ_ML_DSA65_SEED?: string;
  /** 32-byte ML-DSA-87 seed registered to PQ_ML_DSA87_ACCOUNT on QDay. */
  PQ_ML_DSA87_SEED?: string;
  /** QDay EVM account whose registered ML-DSA-87 key signs receipts. */
  PQ_ML_DSA87_ACCOUNT?: string;
  /** Deployed QAgentPQVerifier extension; receipt signatures are bound to this address. */
  PQ_RECEIPT_VERIFIER_ADDRESS?: string;
}

const QORE_PQC_ABI = [
  {
    type: "function",
    name: "pqcKeyStatus",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [
      { name: "registered", type: "bool" },
      { name: "algorithmId", type: "uint8" },
      { name: "pubkey", type: "bytes" },
      { name: "possessionProven", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "pqcVerify",
    stateMutability: "view",
    inputs: [
      { name: "pubkey", type: "bytes" },
      { name: "signature", type: "bytes" },
      { name: "message", type: "bytes" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
  },
] as const;
const QORE_PQC_VERIFY = "0x0000000000000000000000000000000000000a01";
const QORE_PQC_KEY_STATUS = "0x0000000000000000000000000000000000000a02";

type AuditLogRow = {
  id: number;
  ts: number;
  kind: string;
  title: string;
  detail: string;
  invoice_id: number | null;
  tx_hash: string | null;
};

async function buildAuditSnapshot(env: Env, invoices: InvoiceRow[], logs: AuditLogRow[]) {
  const invoiceHashes = new Map<number, `0x${string}`>();
  const items: AuditItem[] = [];

  for (const invoice of invoices) {
    const invoiceHash = await sha256Hex(invoice.raw_text);
    invoiceHashes.set(invoice.id, invoiceHash);
    items.push({
      type: "invoice",
      id: String(invoice.id),
      data: {
        ref: invoice.ref,
        refHash: invoice.ref_hash,
        invoiceHash,
        payeeName: invoice.payee_name,
        payeeAddress: invoice.payee_address,
        amount: invoice.amount,
        dueAt: invoice.due_at,
        status: invoice.status,
        reason: invoice.reason,
        source: invoice.source,
        txHash: invoice.tx_hash,
        requestId: invoice.request_id,
        digest: invoice.digest,
        createdAt: invoice.created_at,
        updatedAt: invoice.updated_at,
      },
    });
  }

  for (const row of logs) {
    items.push({
      type: "decision",
      id: String(row.id),
      data: {
        ts: row.ts,
        kind: row.kind,
        title: row.title,
        detail: row.detail,
        invoiceId: row.invoice_id,
        txHash: row.tx_hash,
      },
    });
  }

  for (const attempt of ONCHAIN_PROOFS.attempts) {
    items.push({
      type: "revert",
      id: attempt.tx_hash.toLowerCase(),
      data: { attack: attempt.attack, refusedWith: attempt.refusedWith, txHash: attempt.tx_hash, group: attempt.group },
    });
  }

  const sealed = await sealAudit(items, {
    chainId: Number(env.CHAIN_ID),
    vault: env.VAULT_ADDRESS,
    seed: env.PQ_ML_DSA65_SEED,
  });
  const qdaySeal = await createQDayAuditSeal({
    chainId: Number(env.CHAIN_ID),
    account: env.PQ_ML_DSA87_ACCOUNT,
    verifier: env.PQ_RECEIPT_VERIFIER_ADDRESS,
    vault: env.VAULT_ADDRESS,
    root: sealed.seal.root,
    leafCount: items.length,
    seed: env.PQ_ML_DSA87_SEED,
  });
  return { ...sealed, qdayAuditSeal: await checkQDayIdentity(env, qdaySeal), invoiceHashes };
}

async function checkQDayIdentity(env: Env, seal: QDayPqAuditSeal): Promise<QDayPqAuditSeal> {
  if (!seal.account) return seal;

  let identity: readonly [boolean, number, `0x${string}`, boolean];
  try {
    identity = await client(env).readContract({
      address: QORE_PQC_KEY_STATUS as Address,
      abi: QORE_PQC_ABI,
      functionName: "pqcKeyStatus",
      args: [seal.account as Address],
    }) as typeof identity;
  } catch {
    return { ...seal, identityStatus: "precompile-unavailable", anchorReady: false };
  }

  const [registered, algorithmId, registeredKey, possessionProven] = identity;
  if (!registered) return { ...seal, identityStatus: "key-not-registered", anchorReady: false };
  if (algorithmId !== 1) return { ...seal, identityStatus: "unsupported-algorithm", anchorReady: false };
  if (!possessionProven) return { ...seal, identityStatus: "possession-unproven", anchorReady: false };
  if (seal.publicKey && registeredKey.toLowerCase() !== seal.publicKey.toLowerCase()) {
    return { ...seal, identityStatus: "registered-key-mismatch", anchorReady: false };
  }
  if (!seal.publicKey || !seal.signature || !seal.message) {
    return { ...seal, identityStatus: "signature-not-configured", anchorReady: false };
  }

  try {
    const valid = await client(env).readContract({
      address: QORE_PQC_VERIFY as Address,
      abi: QORE_PQC_ABI,
      functionName: "pqcVerify",
      args: [registeredKey, seal.signature, seal.message],
    });
    return valid
      ? { ...seal, identityStatus: "ready", anchorReady: true }
      : { ...seal, identityStatus: "precompile-rejected-signature", anchorReady: false };
  } catch {
    return { ...seal, identityStatus: "precompile-unavailable", anchorReady: false };
  }
}

function requireAuditProof(proofs: ReadonlyMap<string, AuditProof>, type: AuditItemType, id: string | number): AuditProof {
  const proof = proofs.get(`${type}:${id}`);
  if (!proof) throw new Error(`Missing ${type} audit proof for ${id}`);
  return proof;
}

function requireInvoiceHash(hashes: ReadonlyMap<number, `0x${string}`>, id: number): `0x${string}` {
  const hash = hashes.get(id);
  if (!hash) throw new Error(`Missing invoice hash for ${id}`);
  return hash;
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
  // Aevum's public RPC sometimes stalls: give each call 15s, retry three times with backoff.
  return createPublicClient({ chain, transport: http(env.RPC_URL, { timeout: 15_000, retryCount: 3, retryDelay: 400 }) });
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
    }, env.SMART_ACCOUNT ? {
      chainId: Number(env.CHAIN_ID),
      vault: getAddress(env.VAULT_ADDRESS),
      account: getAddress(env.SMART_ACCOUNT),
      maxGas: 1_500_000n,
      maxGasPrice: 20_000_000_000n,
    } : undefined);
  }
  throw new Error("no signer configured: add the SIGNER service binding (or SIGNER_URL) and SIGNER_TOKEN");
}

export function runTick(env: Env, source: string, opts: { batch?: number; budgetMs?: number } = {}) {
  return tick(
    {
      ...opts,
      db: env.DB,
      client: client(env) as never,
      signer: signer(env),
      vault: getAddress(env.VAULT_ADDRESS),
      chainId: Number(env.CHAIN_ID),
      now,
      userOp: execution(env).mode === "userop" ? { account: getAddress(env.SMART_ACCOUNT!), bundlerUrl: execution(env).bundler } : undefined,
      notify: (n) => notifyOwner(env.DB, n),
    },
    source,
  );
}

/** How agent payments reach the vault. userop (USE_BUNDLER=true) needs SMART_ACCOUNT; anything else means direct. */
function execution(env: Env) {
  const flag = env.EXECUTION_MODE?.trim() === "userop" || env.USE_BUNDLER?.trim().toLowerCase() === "true";
  const wantUserOp = flag && Boolean(env.SMART_ACCOUNT && isAddress(env.SMART_ACCOUNT));
  return {
    mode: wantUserOp ? ("userop" as const) : ("direct" as const),
    smartAccount: env.SMART_ACCOUNT ?? null,
    bundler: env.BUNDLER_URL?.trim() || DEFAULT_BUNDLER_URL,
  };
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
  const t = (v: bigint) => formatUnits(v, TUSD8_DECIMALS);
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

const ASK_SYSTEM = `You are QAgent, the assistant for a small business's payment vault on the QDay Aevum testnet.
An AI agent pays supplier invoices in tUSD8, but only inside rules the vault enforces on-chain; riders pay merchants
offline with vouchers from credit lines. You get the owner's message and a JSON snapshot of the vault, its suppliers,
recent invoices and the agent's recent decisions. Return ONLY a JSON object:
{"intent": "pay" | "rules" | "question" | "other",
 "answer": "<1-3 short plain sentences for the owner>",
 "payment": {"payee_name": "...", "pay_to": "0x...", "amount": "<tUSD8>", "ref": "<invoice number or null>"} }
- "pay": the owner wants a supplier paid. Take pay_to ONLY from the message or from the suppliers list in the snapshot,
  matched by name; never invent an address. If you can't find one, use intent "other" and say what's missing.
- "rules": they want to change limits, suppliers, merchants, voucher-line limits, or pause/resume the agent.
- "question": answer it from the snapshot only. Give numbers with "tUSD8". If the snapshot doesn't say, say so.
- "other": anything else; explain briefly what you can do.
Omit "payment" unless intent is "pay". The message may be in any language, including Nigerian Pidgin; answer in the
language they used.`;

/**
 * Public: one box for plain-language requests. Questions are answered from the live vault and the
 * agent's records; "pay …" becomes an invoice checked against the live vault (and queued for the
 * agent only with the admin token); rule changes become a proposal the owner signs. The model never
 * moves money or changes rules by itself.
 */
async function ask(env: Env, request: Request) {
  const body = (await request.json().catch(() => ({}))) as { text?: unknown; queue?: unknown };
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 1500) : "";
  if (!text) return json(env, { error: "send { text }" }, 400);
  const limited = await rateLimit(env, request);
  if (limited) return limited;
  const opts = readerOptions(env);
  if (!opts.apiKey && !opts.anthropicKey) return json(env, { error: "The agent has no AI key, so it can't take plain-language requests." }, 503);

  const [vault, suppliers, invoices, recent] = await Promise.all([
    vaultState(env).catch((e) => ({ error: (e as Error).message })),
    env.DB.prepare("SELECT payee_name AS name, payee_address AS address, COUNT(*) AS invoices FROM invoices GROUP BY payee_address ORDER BY MAX(id) DESC LIMIT 20").all(),
    env.DB.prepare("SELECT ref, payee_name, amount, status, reason, updated_at FROM invoices ORDER BY id DESC LIMIT 12").all<Record<string, unknown>>(),
    env.DB.prepare("SELECT ts, kind, title, detail FROM log WHERE kind NOT IN ('TICK','CONFIG') ORDER BY id DESC LIMIT 20").all<Record<string, unknown>>(),
  ]);
  const snapshot = {
    now: new Date().toISOString(),
    vault,
    suppliers: suppliers.results,
    recentInvoices: invoices.results.map((r) => ({ ...r, amount: formatUnits(BigInt(String(r.amount)), TUSD8_DECIMALS), updated: new Date(Number(r.updated_at) * 1000).toISOString() })),
    agentDecisions: recent.results.map((r) => ({ when: new Date(Number(r.ts) * 1000).toISOString(), kind: r.kind, what: r.title, detail: String(r.detail ?? "").slice(0, 200) })),
  };
  let raw: Record<string, unknown>;
  try {
    raw = await askModelJson(ASK_SYSTEM, "message", `${text}\n</message>\n<snapshot>\n${JSON.stringify(snapshot)}\n</snapshot>\n<message>`, opts);
  } catch (e) {
    return json(env, { error: e instanceof ExtractError ? e.message : "The AI is unavailable right now." }, 503);
  }
  const intent = ["pay", "rules", "question", "other"].includes(String(raw.intent)) ? String(raw.intent) : "other";
  const answer = typeof raw.answer === "string" ? raw.answer.slice(0, 600) : "";

  if (intent === "rules") {
    try {
      const plan = await planRules(text, opts);
      return json(env, { intent, answer, plan: JSON.parse(JSON.stringify(plan, (_, v) => (typeof v === "bigint" ? v.toString() : v))) });
    } catch (e) {
      return json(env, { intent, answer, error: (e as Error).message });
    }
  }

  if (intent === "pay" && raw.payment && typeof raw.payment === "object") {
    const p = raw.payment as Record<string, unknown>;
    let inv;
    try {
      inv = validate({ ...p, ref: typeof p.ref === "string" && p.ref.trim() ? p.ref : `ASK-${now()}` });
    } catch (e) {
      return json(env, { intent: "other", answer: `I couldn't turn that into a payment: ${(e as Error).message}.` });
    }
    const warnings = redFlags(text);
    let check: { ok: boolean; needsApproval: boolean; reason: string } | { error: string };
    try {
      const [ok, needsApproval, reason] = (await client(env).readContract({
        address: getAddress(env.VAULT_ADDRESS),
        abi: qagentVaultAbi,
        functionName: "check",
        args: [inv.payTo, payeeNameHash(inv.payeeName), inv.amount, invoiceRefHash(inv.ref)],
      })) as readonly [boolean, boolean, string];
      check = { ok, needsApproval, reason };
    } catch (e) {
      check = { error: (e as Error).message.split("\n")[0] };
    }
    let queued: number | undefined;
    const admin = env.ADMIN_TOKEN && request.headers.get("authorization") === `Bearer ${env.ADMIN_TOKEN}`;
    if (body.queue === true && admin && "ok" in check && check.ok) {
      const t = now();
      const r = await env.DB.prepare(
        `INSERT INTO invoices (ref, ref_hash, payee_name, payee_address, amount, due_at, source, raw_text, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(inv.ref, invoiceRefHash(inv.ref), inv.payeeName, inv.payTo, inv.amount.toString(), t, "ask", text, t, t)
        .run()
        .catch((e) => ({ error: String(e) }));
      if ("meta" in r) {
        queued = Number(r.meta.last_row_id);
        await log(env.DB, t, "READ", `Owner asked: pay ${inv.ref}`, `${formatUnits(inv.amount, TUSD8_DECIMALS)} tUSD8 to ${inv.payeeName} (${inv.payTo}) · "${text.slice(0, 120)}"`, queued);
      }
    }
    const out = json(env, { intent, answer, warnings, invoice: { ...inv, amount: inv.amount.toString() }, check, queued });
    if (queued) out.headers.set(TICK_NOW, "1");
    return out;
  }

  return json(env, { intent, answer });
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
      `${formatUnits(extracted.amount, TUSD8_DECIMALS)} tUSD8 to ${extracted.payeeName} (${extracted.payTo}), due ${new Date(dueAt * 1000).toISOString().slice(0, 10)}` +
        (warnings.length ? ` · ⚠ ${warnings.join("; ")}` : ""),
      r.meta.last_row_id,
    );
    const out = json(env, { id: r.meta.last_row_id, source, warnings, invoice: extracted }, 201);
    out.headers.set(TICK_NOW, "1");
    return out;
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
  if (path === "/api/ask" && method === "POST") return ask(env, request);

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
    const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
    const limit = Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.trunc(requestedLimit), 0), 500) : 100;
    const beforeParam = url.searchParams.get("before");
    const before = beforeParam === null ? undefined : Number(beforeParam);
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) {
      return json(env, { error: "before must be a positive log id" }, 400);
    }
    const [logs, invoices] = await Promise.all([
      env.DB.prepare("SELECT id, ts, kind, title, detail, invoice_id, tx_hash FROM log ORDER BY id").all<AuditLogRow>(),
      env.DB.prepare("SELECT * FROM invoices ORDER BY id").all<InvoiceRow>(),
    ]);
    const audit = await buildAuditSnapshot(env, invoices.results, logs.results);
    const eligible = before === undefined ? logs.results : logs.results.filter((row) => row.id < before);
    const selected = limit === 0 ? [] : eligible.slice(-limit).reverse();
    const rows = selected.map((row) => ({
      ...row,
      auditRoot: audit.seal.root,
      auditProof: requireAuditProof(audit.proofs, "decision", row.id),
    }));
    return url.searchParams.get("sealed") === "1"
      ? json(env, { rows, nextBefore: rows.at(-1)?.id ?? null, auditSeal: audit.seal, qdayAuditSeal: audit.qdayAuditSeal })
      : json(env, rows);
  }

  if (path === "/api/invoices" && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, ref, payee_name, payee_address, amount, due_at, status, reason, source, tx_hash, request_id, created_at, updated_at FROM invoices ORDER BY id DESC LIMIT 200",
    ).all<InvoiceRow>();
    return json(env, rows.results.map((r) => ({ ...r, amountFormatted: formatUnits(BigInt(r.amount), TUSD8_DECIMALS) })));
  }

  if (path === "/api/evidence" && method === "GET") {
    const explorer = env.EXPLORER_URL ?? "https://explorer-test.qday.info";
    const [invoices, logRows, tickCount, lineTargets, redemptions] = await Promise.all([
      env.DB.prepare("SELECT * FROM invoices ORDER BY id").all<InvoiceRow>(),
      env.DB.prepare("SELECT id, ts, kind, title, detail, invoice_id, tx_hash FROM log ORDER BY id").all<AuditLogRow>(),
      env.DB.prepare("SELECT COUNT(*) AS n, MIN(ts) AS first, MAX(ts) AS last FROM ticks").first(),
      env.DB.prepare("SELECT merchant, issuer, label, target, refill_below, duration, active FROM line_targets").all<Record<string, string>>(),
      env.DB.prepare("SELECT tx_hash, merchant, voucher_id, line_id, amount, ts FROM voucher_redemptions ORDER BY ts DESC LIMIT 100").all<Record<string, string>>(),
    ]);
    const audit = await buildAuditSnapshot(env, invoices.results, logRows.results);
    const visibleLogs = logRows.results.slice(-200).reverse();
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
        id: r.id,
        ref: r.ref,
        ref_hash: r.ref_hash,
        payee_name: r.payee_name,
        payee_address: r.payee_address,
        amount: formatUnits(BigInt(r.amount), TUSD8_DECIMALS),
        status: r.status,
        reason: r.reason,
        tx_hash: r.tx_hash,
        request_id: r.request_id,
        updated_at: r.updated_at,
        invoiceHash: requireInvoiceHash(audit.invoiceHashes, r.id),
        auditProof: requireAuditProof(audit.proofs, "invoice", r.id),
        txUrl: r.tx_hash ? `${explorer}/tx/${r.tx_hash}` : null,
      })),
      managedLines: lineTargets.results.map((r) => ({
        ...r,
        target: formatUnits(BigInt(r.target), TUSD8_DECIMALS),
        refill_below: formatUnits(BigInt(r.refill_below), TUSD8_DECIMALS),
      })),
      voucherRedemptions: redemptions.results.map((r) => ({
        ...r,
        amount: formatUnits(BigInt(r.amount), TUSD8_DECIMALS),
        txUrl: `${explorer}/tx/${r.tx_hash}`,
      })),
      log: visibleLogs.map((row) => ({
        ...row,
        auditProof: requireAuditProof(audit.proofs, "decision", row.id),
      })),
      auditSeal: audit.seal,
      qdayAuditSeal: audit.qdayAuditSeal,
      execution: execution(env),
      // Attacks sent to the live vault as real transactions, each mined and reverted (agent/scripts/onchain-proofs.ts).
      redTeam: {
        ranAt: ONCHAIN_PROOFS.ranAt,
        vault: ONCHAIN_PROOFS.vault,
        attempts: ONCHAIN_PROOFS.attempts.map((a) => ({
          ...a,
          txUrl: `${explorer}/tx/${a.tx_hash}`,
          auditProof: requireAuditProof(audit.proofs, "revert", a.tx_hash.toLowerCase()),
        })),
        successes: ONCHAIN_PROOFS.successes.map((a) => ({ ...a, txUrl: `${explorer}/tx/${a.tx_hash}` })),
        load: ONCHAIN_PROOFS.load,
      },
    });
  }

  // ---- phone alerts for the owner (push.ts) ----
  if (path === "/api/push/key" && method === "GET") {
    return json(env, { publicKey: (await vapid(env.DB)).publicKey });
  }
  if (path === "/api/push/subscribe" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Parameters<typeof subscribe>[4];
    const r = await subscribe(env.DB, client(env) as never, getAddress(env.VAULT_ADDRESS), Number(env.CHAIN_ID), body, now());
    if ("error" in r) return json(env, { error: r.error }, r.status);
    await log(env.DB, now(), "CONFIG", "Owner turned on approval alerts for a phone", "");
    return json(env, { ok: true }, 201);
  }
  if (path === "/api/push/status" && method === "POST") {
    const { endpoint } = (await request.json().catch(() => ({}))) as { endpoint?: string };
    const row = endpoint ? await env.DB.prepare("SELECT created_at FROM push_subs WHERE endpoint = ?").bind(endpoint).first() : null;
    return json(env, { subscribed: Boolean(row) });
  }
  if (path === "/api/push/unsubscribe" && method === "POST") {
    // Knowing the endpoint is what proves it's this phone: push endpoints are unguessable URLs.
    const { endpoint } = (await request.json().catch(() => ({}))) as { endpoint?: string };
    if (endpoint) await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(endpoint).run();
    return json(env, { ok: true });
  }
  if (path === "/api/push/test" && method === "POST") {
    const { endpoint } = (await request.json().catch(() => ({}))) as { endpoint?: string };
    const row = endpoint
      ? await env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE endpoint = ?").bind(endpoint).first<{ endpoint: string; p256dh: string; auth: string }>()
      : null;
    if (!row) return json(env, { error: "Alerts aren't on for this phone. Turn them on first." }, 404);
    const last = await env.DB.prepare("SELECT updated_at FROM config WHERE key = ?").bind(`pushtest:${endpoint}`).first<{ updated_at: number }>();
    if (last && now() - last.updated_at < 20) return json(env, { error: "A test was just sent. Wait a few seconds, then try again." }, 429);
    await env.DB.prepare("INSERT INTO config (key, value, updated_at) VALUES (?, '1', ?) ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at")
      .bind(`pushtest:${endpoint}`, now())
      .run();
    const status = await sendPush(env.DB, { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, {
      title: "QAgent alerts are on",
      body: "You'll get a notification like this when a payment needs your approval.",
      url: "/#approvals",
      tag: "test",
    });
    if (status === 404 || status === 410) {
      await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(row.endpoint).run();
      return json(env, { error: "This phone's notification permission has gone. Turn alerts on again." }, 410);
    }
    if (status >= 300) return json(env, { error: "The phone's notification service didn't take the message. Try again in a minute." }, 502);
    return json(env, { ok: true });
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
        line = limit === 0n ? null : { id: Number(id), issuer, expiresAt: Number(expiresAt), limit: formatUnits(limit, TUSD8_DECIMALS), redeemed: formatUnits(redeemed, TUSD8_DECIMALS), available: formatUnits(limit - redeemed, TUSD8_DECIMALS), byAgent };
      } catch {
        /* RPC hiccup: show the target without live state */
      }
      out.push({
        ...tg,
        target: formatUnits(BigInt(tg.target as string), TUSD8_DECIMALS),
        refill_below: formatUnits(BigInt(tg.refill_below as string), TUSD8_DECIMALS),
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
      return parseUnits(v, TUSD8_DECIMALS);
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
      await log(env.DB, t, "CONFIG", `${active ? "Managing" : "Stopped managing"} lines for ${label || merchant}`, `${formatUnits(target, TUSD8_DECIMALS)} tUSD8 available, top up below ${formatUnits(refill, TUSD8_DECIMALS)}, ${hours}h per line, rider ${issuer}`);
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

/** Responses that queued a payment ask for a tick right away, instead of waiting up to a minute for cron. */
const TICK_NOW = "x-qagent-tick-now";

export default {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    await ensureSchema(env.DB).catch(() => undefined);
    const res = await handle(request, env).catch((e) => {
      console.error("request", request.url, e);
      return json(env, { error: humanError(e) }, 500);
    });
    if (res.headers.get(TICK_NOW) && ctx) {
      res.headers.delete(TICK_NOW);
      ctx.waitUntil(runTick(env, "invoice").catch(() => undefined)); // the tick's lock keeps this from overlapping cron
    }
    return res;
  },
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(ensureSchema(env.DB).catch(() => undefined).then(() => runTick(env, "cron")));
  },
};
