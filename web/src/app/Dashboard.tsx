"use client";

import { TxLink } from "@/components/TxSheet";
import { QDayConnectionStatus } from "@/components/QDayConnectionStatus";
import { AskBar } from "@/components/AskBar";
import { motion } from "framer-motion";
import { plainText, plainTitle, STEP } from "@/lib/plain";
import { APPROVAL_TTL_SECONDS, qagentVaultAbi, REQUEST_STATUS, txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useReadContracts } from "wagmi";
import { agentUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { ErrorNote } from "@/components/ErrorNote";
import { OwnerAlerts } from "@/components/OwnerAlerts";
import { ProofScorecard } from "@/components/ProofScorecard";
import type { Initial } from "@/lib/initial";
import { AI_REDTEAM } from "@/lib/proofs";
import {
  ago,
  fmt,
  postInvoice,
  toUnits,
  useAgent,
  useIsOwner,
  useVault,
  useVaultAction,
  type AgentInvoice,
  type AgentLog,
  type AgentStatus,
} from "@/lib/qagent";

const SAMPLE = `Bill from: Adebayo Foods Ltd
Invoice No: INV-1042
Pay to: 0x…supplier wallet…
Amount due: 42.50 tUSD8
Due date: ${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}`;

/** A decimal string from the agent ("0.798") as tUSD8 units, for the first paint before the chain answers. */
const units = (s: string | undefined) => {
  try {
    return s === undefined ? undefined : toUnits(s);
  } catch {
    return undefined;
  }
};

export function Dashboard({ initial }: { initial: Initial }) {
  const live = useVault();
  const isOwner = useIsOwner(live.owner);
  const act = useVaultAction();
  const status = useAgent<AgentStatus>("/api/status", 10_000, { data: initial.status, at: initial.at });
  // Until the browser's own reads land, show what the server read from the agent a few seconds ago.
  const seed = initial.evidence?.vault;
  const v = {
    ...live,
    free: live.free ?? units(seed?.balances?.free),
    reserved: live.reserved ?? units(seed?.balances?.reservedForVouchers),
    spentToday: live.spentToday ?? units(seed?.balances?.spentToday),
    paused: live.paused ?? seed?.paused,
    owner: live.owner ?? (seed?.owner as typeof live.owner),
    policy:
      live.policy ??
      (seed?.policy && {
        maxPerPayment: units(seed.policy.maxPerPayment)!,
        dailyCap: units(seed.policy.dailyCap)!,
        approvalThreshold: units(seed.policy.approvalThreshold)!,
      }),
  };

  const vaultBalance = v.free !== undefined && v.reserved !== undefined ? v.free + v.reserved : undefined;
  return (
    <main className="shell">
      <Head />
      <section className="stats hero-stats" aria-label="QAgent proof at a glance">
        <Stat label="Vault balance" value={fmt(vaultBalance)} unit="tUSD8" />
        <Stat label="Reserved credit" value={fmt(v.reserved)} unit="tUSD8" />
        <Stat label="Vault deployment" value={live.vault?.toLowerCase() === "0x73b544db97cd5d0941f88be9af2d636a54945b19" ? "v5 live" : "Configured network"} unit="live state only" />
        <Stat label="Attacker payouts" value={AI_REDTEAM.attackerPaid.toFixed(2)} unit="tUSD8" tone="ok" />
      </section>
      <AskBar allowAdminActions />
      <StartHere />

      {!v.vault ? (
        <div className="card info">
          <h2>No vault on {v.net.label} yet</h2>
          <p className="sub">
            Deploy <code>QAgentVault</code> and set <code>NEXT_PUBLIC_VAULT_{v.net.key.toUpperCase()}</code> in <code>web/.env.local</code>. The{" "}
            <Link href="/docs">Docs</Link> page has the commands.
          </p>
        </div>
      ) : (
        <>
          <div className="section-head" id="dashboard">
            <p className="eyebrow">Owner dashboard</p>
            <h2>The business&apos;s vault, live</h2>
          </div>
          <section className="stats" aria-label="Vault operations">
            <Stat label="Available to the agent" value={fmt(v.free)} unit="tUSD8" />
            <Stat label="Reserved for vouchers" value={fmt(v.reserved)} unit="tUSD8" />
            <Stat label="Agent spent today" value={fmt(v.spentToday)} unit={`/ ${fmt(v.policy?.dailyCap, 0)}`} />
            <Stat
              label="Agent payments"
              value={v.paused === undefined ? "—" : v.paused ? "Paused" : "Active"}
              tone={v.paused ? "bad" : "ok"}
            />
            <Stat
              label="The agent"
              value={
                !agentUrl
                  ? "Not connected"
                  : status.isError
                    ? status.data
                      ? "Last known state"
                      : "Unreachable"
                    : status.data
                      ? status.data.running
                        ? "Working"
                        : "Stopped"
                      : "Connecting"
              }
              unit={
                status.data?.lastTickSecondsAgo != null
                  ? `${status.isError ? "last seen " : "checked "}${status.data.lastTickSecondsAgo}s ago`
                  : ""
              }
              tone={!status.isError && status.data?.running ? "ok" : "bad"}
            />
          </section>

          <div className="grid-2">
            <div className="stack">
              <Feed initial={{ data: initial.log, at: initial.at }} />
              <AddInvoice />
            </div>
            <div className="stack">
              <Approvals count={v.requestCount} isOwner={isOwner} />
              <div className="card">
                <h2>Emergency stop</h2>
                <p className="sub">
                  Pausing freezes agent payments on-chain, even if the agent&apos;s server or signer is compromised. Vouchers already issued still
                  redeem: merchants rely on that.
                </p>
                {isOwner ? (
                  <button
                    type="button"
                    className={`btn ${v.paused ? "" : "warn"}`}
                    disabled={Boolean(act.busy)}
                    onClick={() => act.send("pause", "setPaused", [!v.paused])}
                  >
                    {act.busy === "pause" ? "Confirm in your wallet…" : v.paused ? "Resume agent payments" : "Pause agent payments"}
                  </button>
                ) : (
                  <p className="faint">Connect the owner wallet ({v.owner ? short(v.owner) : "…"}) to pause or approve.</p>
                )}
                <ErrorNote error={act.error} action={act.errorAction} />
              </div>
              <Policy policy={v.policy} />
            </div>
          </div>

          <Invoices initial={{ data: initial.invoices, at: initial.at }} />
        </>
      )}

      <ProofScorecard initial={initial.evidence} at={initial.at} />
    </main>
  );
}

function Head() {
  return (
    <motion.header className="hero-banner" whileHover={{ y: -2 }} transition={{ duration: 0.2 }}>
      <div className="hero-copy">
        <p className="eyebrow">QAgent · live on QDay Aevum testnet</p>
        <QDayConnectionStatus />
        <h1>Zero-Signal Offline Payments &amp; Prompt-Injection-Proof AI Accounts Payable.</h1>
        <p className="lede">
          Watch a poisoned invoice get blocked by a live on-chain guard, then sign and accept a merchant voucher with the network disconnected.
          No wallet setup required.
        </p>
      </div>
      <div className="hero-ctas">
        <Link className="btn big" href="/try#attack">⚡ Simulate AI Prompt-Injection Attack</Link>
        <Link className="btn big secondary" href="/try#offline">📴 Test Offline Airplane-Mode Voucher</Link>
      </div>
    </motion.header>
  );
}

const roles = [
  { href: "/try", title: "Try to break it", note: "Trick the agent, cheat a voucher. No wallet needed.", tone: "hot" },
  { href: "/rider", title: "Pay offline", note: "Rider: sign a voucher with your fingerprint." },
  { href: "/merchant", title: "Get paid offline", note: "Merchant: scan, check and accept, no signal." },
  { href: "#dashboard", title: "Run the business", note: "Owner: the agent, its limits and approvals." },
];

function StartHere() {
  return (
    <nav className="roles" aria-label="Start here">
      {roles.map((r) => (
        <Link key={r.href} href={r.href} className={`role ${r.tone ?? ""}`}>
          <strong>{r.title}</strong>
          <span>{r.note}</span>
        </Link>
      ))}
    </nav>
  );
}

function Stat({ label, value, unit, tone }: { label: string; value: string; unit?: string; tone?: "ok" | "bad" }) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value" style={tone ? { color: tone === "ok" ? "var(--good)" : "var(--bad)" } : undefined}>
        {value} {unit && <small>{unit}</small>}
      </div>
    </div>
  );
}

function Policy({ policy }: { policy: ReturnType<typeof useVault>["policy"] }) {
  return (
    <div className="card">
      <h2>Rules the vault enforces</h2>
      <p className="sub">
        Checked on-chain for every agent payment. Change them on <Link href="/rules">Rules</Link>.
      </p>
      <dl className="kv">
        <dt>Max per payment</dt>
        <dd>{fmt(policy?.maxPerPayment)} tUSD8</dd>
        <dt>Daily cap</dt>
        <dd>{fmt(policy?.dailyCap)} tUSD8</dd>
        <dt>Needs your approval above</dt>
        <dd>{fmt(policy?.approvalThreshold)} tUSD8</dd>
        <dt>Payees</dt>
        <dd>registered only, name must match</dd>
        <dt>Invoices</dt>
        <dd>each reference paid once</dd>
      </dl>
    </div>
  );
}

function Approvals({ count, isOwner }: { count: bigint | undefined; isOwner: boolean }) {
  const v = useVault();
  const act = useVaultAction();
  const n = Number(count ?? 0n);
  const ids = Array.from({ length: Math.min(n, 30) }, (_, i) => n - 1 - i);
  const reqs = useReadContracts({
    contracts: ids.map((id) => ({
      address: v.vault!,
      abi: qagentVaultAbi,
      functionName: "getRequest",
      args: [BigInt(id)],
      chainId: v.chainId,
    })),
    query: { enabled: Boolean(v.vault && ids.length), refetchInterval: 15_000 },
  });
  const pending = ids
    .map((id, i) => ({ id, r: (reqs.data as readonly { result?: unknown }[] | undefined)?.[i]?.result as { payee: string; amount: bigint; status: number; createdAt: bigint } | undefined }))
    .filter(
      (x) =>
        x.r &&
        REQUEST_STATUS[x.r.status] === "pending" &&
        Number(x.r.createdAt) + APPROVAL_TTL_SECONDS > Math.floor(Date.now() / 1000),
    );

  return (
    <div className="card" id="approvals">
      <h2>Waiting for your approval</h2>
      <p className="sub">Agent payments above the approval threshold. Nothing moves until you approve, and each lapses after 7 days.</p>
      <OwnerAlerts isOwner={isOwner} />
      {pending.length === 0 ? (
        <p className="faint">Nothing waiting.</p>
      ) : (
        <div className="stack" style={{ gap: 10 }}>
          {pending.map(({ id, r }) => (
            <div key={id} className="row" style={{ alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div>
                <strong className="num">{fmt(r!.amount)} tUSD8</strong> <span className="muted">to {short(r!.payee)}</span>
                <div className="faint">
                  request #{id} · lapses in {Math.max(0, Math.ceil((Number(r!.createdAt) + APPROVAL_TTL_SECONDS - Date.now() / 1000) / 86400))}d
                </div>
              </div>
              {isOwner && (
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="btn small" disabled={Boolean(act.busy)} onClick={() => act.send(`a${id}`, "approve", [BigInt(id)])}>
                    {act.busy === `a${id}` ? "Confirm…" : "Approve"}
                  </button>
                  <button type="button" className="btn small ghost" disabled={Boolean(act.busy)} onClick={() => act.send(`r${id}`, "reject", [BigInt(id)])}>
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <ErrorNote error={act.error} action={act.errorAction} />
    </div>
  );
}

function AddInvoice() {
  const [token, setToken] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    try {
      setToken(sessionStorage.getItem("qagent:admin") ?? "");
    } catch {
      /* ignore */
    }
  }, []);

  if (!agentUrl) {
    return (
      <div className="card">
        <h2>Give the agent an invoice</h2>
        <p className="faint">
          Set <code>NEXT_PUBLIC_AGENT_URL</code> to your daemon&apos;s address to send it invoices from here.
        </p>
      </div>
    );
  }

  async function submit() {
    setBusy(true);
    setMsg(null);
    try {
      sessionStorage.setItem("qagent:admin", token);
    } catch {
      /* ignore */
    }
    try {
      const r = await postInvoice(token, { text });
      setMsg({ ok: true, text: `Read ${r.invoice?.ref}. The agent will check it against the vault on its next tick.` });
      setText("");
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>Give the agent an invoice</h2>
      <p className="sub">Paste the invoice as text. The agent reads it, then the vault decides whether it may be paid.</p>
      <div className="form">
        <textarea className="field" value={text} placeholder={SAMPLE} onChange={(e) => setText(e.target.value)} />
        <label>
          Admin token
          <input className="field" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
        </label>
        <button type="button" className="btn" disabled={busy || !text.trim() || !token} onClick={submit}>
          {busy ? "Reading…" : "Send to agent"}
        </button>
        {msg && <p className={msg.ok ? "ok-text" : "err"}>{msg.text}</p>}
      </div>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  queued: "queued",
  submitting: "sending",
  paid: "paid",
  awaiting_approval: "needs approval",
  rejected: "rejected",
  blocked: "blocked",
  failed: "failed",
};

type Seed<T> = { data: T | null; at: number };

function Invoices({ initial }: { initial: Seed<AgentInvoice[]> }) {
  const q = useAgent<AgentInvoice[]>("/api/invoices", 10_000, initial);
  const v = useVault();
  if (!agentUrl) return null;
  return (
    <div className="card flush">
      <div style={{ padding: "22px 22px 8px" }}>
        <h2>Invoices</h2>
        <p className="sub">Everything the agent was given, and what the vault said.</p>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Payee</th>
              <th style={{ textAlign: "right" }}>Amount</th>
              <th>Status</th>
              <th>Why</th>
              <th>Tx</th>
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((i) => (
              <tr key={i.id}>
                <td>
                  <strong>{i.ref}</strong>
                  <div className="faint">{i.source === "ai" ? "read by AI" : i.source === "rules" ? "parsed" : "manual"}</div>
                </td>
                <td>
                  {i.payee_name}
                  <div className="faint mono">{short(i.payee_address)}</div>
                </td>
                <td className="num">{Number(i.amountFormatted).toFixed(2)}</td>
                <td>
                  <span className={`status ${i.status}`}>{STATUS_LABEL[i.status] ?? i.status}</span>
                </td>
                <td className="muted">{i.reason}</td>
                <td>
                  {i.tx_hash ? (
                    v.net.hasExplorer ? (
                      <TxLink hash={i.tx_hash} className="mono">
                        {short(i.tx_hash)}
                      </TxLink>
                    ) : (
                      <span className="mono faint">{short(i.tx_hash)}</span>
                    )
                  ) : (
                    <span className="faint">—</span>
                  )}
                </td>
              </tr>
            ))}
            {q.data?.length === 0 && (
              <tr>
                <td colSpan={6} className="faint">
                  No invoices yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {q.isError && <ErrorNote error="The agent isn't answering right now, so its log can't be shown. Payments in the vault are unaffected. Refresh in a minute." />}
    </div>
  );
}

type Group = { key: string; items: AgentLog[] };

/** Library errors carry request dumps; people need the first sentence. */
function plain(detail: string): string {
  const cut = plainText(detail);
  return cut.length > 220 ? `${cut.slice(0, 217)}…` : cut;
}

/** One card per invoice (READ → POLICY → SIGN → EXEC), single entries for everything else. */
function groupLog(rows: AgentLog[]): Group[] {
  const out: Group[] = [];
  const byInvoice = new Map<number, Group>();
  for (const l of rows) {
    if (l.invoice_id != null) {
      const g = byInvoice.get(l.invoice_id);
      if (g) {
        g.items.push(l);
        continue;
      }
      const ng = { key: `i${l.invoice_id}`, items: [l] };
      byInvoice.set(l.invoice_id, ng);
      out.push(ng);
    } else if (l.kind !== "TICK" && l.kind !== "CONFIG") {
      // Repeats of the same problem (say, the RPC timing out every minute) show once.
      const prev = out[out.length - 1];
      if (prev && prev.items.length === 1 && prev.items[0].kind === l.kind && prev.items[0].title === l.title && prev.items[0].invoice_id == null) continue;
      out.push({ key: `l${l.id}`, items: [l] });
    }
  }
  return out;
}

const OUTCOME: Record<string, { label: string; tone: "good" | "bad" | "warn" }> = {
  EXEC: { label: "Paid", tone: "good" },
  BLOCK: { label: "Refused", tone: "bad" },
  ERROR: { label: "Failed", tone: "bad" },
  APPROVAL: { label: "Waiting for owner", tone: "warn" },
  LINE: { label: "Voucher line", tone: "good" },
  ALERT: { label: "Alert", tone: "bad" },
};

function Feed({ initial }: { initial: Seed<AgentLog[]> }) {
  const q = useAgent<AgentLog[]>("/api/log?limit=60", 10_000, initial);
  if (!agentUrl) return null;
  const groups = groupLog(q.data ?? []).slice(0, 12);
  return (
    <div className="card">
      <h2>What the agent did</h2>
      <p className="sub">
        Every decision, approved or not, with its reason. Tap one to see each step. See also <Link href="/evidence">the evidence</Link> and{" "}
        <Link href="/activity">everything the vault did on-chain</Link>.
      </p>
      <div className="proofs">
        {groups.map((g) => {
          const latest = g.items[0];
          const steps = [...g.items].reverse();
          const out = OUTCOME[latest.kind] ?? { label: latest.kind.toLowerCase(), tone: "warn" as const };
          const tx = g.items.find((i) => i.tx_hash)?.tx_hash;
          const head = g.items.length > 1 ? (steps.find((i) => i.kind === "EXEC" || i.kind === "BLOCK" || i.kind === "APPROVAL") ?? latest) : latest;
          return (
            <details key={g.key} className={`proof ${out.tone}`}>
              <summary>
                <span className={`status-pill ${out.tone}`}>
                  <span className={`proof-marker ${out.tone}`} aria-hidden="true" />
                  {out.label}
                </span>
                <span className="proof-title">{plain(plainTitle(head.title))}</span>
                <span className="proof-meta">
                  {head.detail && <span className="proof-detail">{plain(head.detail)}</span>}
                  <span suppressHydrationWarning>
                    {ago(latest.ts)}
                    {g.items.length > 1 ? ` · ${g.items.length} steps` : ""}
                  </span>
                </span>
              </summary>
              <ol className="proof-steps">
                {steps.map((l) => (
                  <li key={l.id}>
                    <span className={`kind ${l.kind}`}>{STEP[l.kind] ?? l.kind.toLowerCase()}</span>
                    <span>
                      {plain(plainTitle(l.title))}
                      {l.detail && <div className="detail">{plain(l.detail)}</div>}
                    </span>
                  </li>
                ))}
              </ol>
              {tx && (
                <TxLink className="proof-tx" hash={tx}>
                  What happened on-chain →
                </TxLink>
              )}
            </details>
          );
        })}
        {q.data && groups.length === 0 && <p className="faint">Nothing yet.</p>}
      </div>
    </div>
  );
}
