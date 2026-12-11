"use client";

import { callJson } from "@/lib/service";
import { ErrorNote } from "@/components/ErrorNote";
import { useQuery } from "@tanstack/react-query";
import type { Hex } from "viem";
import { TxLink } from "@/components/TxSheet";
import { agentUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { plainText } from "@/lib/plain";

type Evidence = {
  generatedAt: string;
  network: { name: string; chainId: number };
  vault: {
    vault?: string;
    paused?: boolean;
    policy?: { maxPerPayment: string; dailyCap: string; approvalThreshold: string };
    balances?: { free: string; reservedForVouchers: string; spentToday: string };
    error?: string;
  };
  vaultUrl: string;
  daemon: { n: number; first: number | null; last: number | null } | null;
  invoices: { ref: string; payee_name: string; amount: string; status: string; reason: string | null; tx_hash: string | null; updated_at: number }[];
  managedLines: { merchant: string; label: string | null; target: string; active: number }[];
  voucherRedemptions: { tx_hash: string; merchant: string; line_id: number; amount: string; ts: number }[];
  log: { ts: number; kind: string; title: string; detail: string | null; tx_hash: string | null }[];
};

const STATUS: Record<string, { label: string; tone: string }> = {
  paid: { label: "Paid", tone: "good" },
  blocked: { label: "Refused", tone: "bad" },
  failed: { label: "Failed", tone: "bad" },
  awaiting_approval: { label: "Waiting for owner", tone: "warn" },
  pending: { label: "Queued", tone: "" },
  rejected: { label: "Rejected by owner", tone: "bad" },
  expired: { label: "Approval lapsed", tone: "warn" },
};

const day = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The agent's evidence bundle, for people. The raw JSON stays one tap away for machines. */
/** `initial` is the server's copy (page.tsx), so the evidence is on the first paint; the browser refreshes it live. */
export function EvidenceClient({ initial, at }: { initial: Evidence | null; at?: number }) {
  const q = useQuery({
    queryKey: ["evidence"],
    enabled: Boolean(agentUrl),
    initialData: initial ?? undefined,
    initialDataUpdatedAt: at,
    queryFn: async () => {
      return callJson<Evidence>("agent", `${agentUrl}/api/evidence`);
    },
  });
  const e = q.data;
  const isLiveV5 = e?.vault.vault?.toLowerCase() === "0x73b544db97cd5d0941f88be9af2d636a54945b19";
  const paid = isLiveV5 ? e.invoices.filter((i) => i.status === "paid") : [];
  const refused = isLiveV5 ? e.invoices.filter((i) => i.status === "blocked" || i.status === "rejected") : [];
  const paidTotal = paid.reduce((s, i) => s + Number(i.amount), 0);
  const vouchersTotal = isLiveV5 ? e.voucherRedemptions.reduce((s, r) => s + Number(r.amount), 0) : 0;

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Evidence · from the agent, checkable on-chain</p>
          <h1>What QAgent has done</h1>
          <p className="lede">Every invoice the agent was given, what the vault decided, the offline vouchers paid out, and how long the agent has been running.</p>
        </div>
      </div>
      {!agentUrl && <ErrorNote error="This copy of the app isn't connected to an agent, so there's no evidence to show. The vault's own record is on Activity." />}
      {q.isLoading && <p className="faint">Loading the evidence…</p>}
      {q.isError && <ErrorNote error="The agent isn't answering right now, so the evidence can't be loaded. Refresh in a minute; the vault's own record is on Activity." />}
      {e && !isLiveV5 && <ErrorNote error="The connected agent evidence is not for the live QAgentVault v5 deployment, so historical balances and transactions are hidden." />}
      {e && isLiveV5 && (
        <>
          <section className="stats" aria-label="Summary">
            <div className="stat">
              <div className="label">Invoices paid</div>
              <div className="value num">
                {paid.length} <small>{paidTotal.toFixed(2)} tUSD8</small>
              </div>
            </div>
            <div className="stat">
              <div className="label">Refused by the vault</div>
              <div className="value num">
                {refused.length} <small>money kept safe</small>
              </div>
            </div>
            <div className="stat">
              <div className="label">Offline vouchers paid</div>
              <div className="value num">
                {e.voucherRedemptions.length} <small>{vouchersTotal.toFixed(2)} tUSD8</small>
              </div>
            </div>
            <div className="stat">
              <div className="label">Agent checks run</div>
              <div className="value num">
                {e.daemon?.n?.toLocaleString() ?? "0"} <small>{e.daemon?.first ? `since ${new Date(e.daemon.first * 1000).toLocaleDateString()}` : ""}</small>
              </div>
            </div>
          </section>

          <div className="card">
            <h2>Invoices</h2>
            <ul className="proofs" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {e.invoices
                .slice()
                .reverse()
                .map((i) => {
                  const s = STATUS[i.status] ?? { label: i.status, tone: "" };
                  return (
                    <li key={i.ref} className={`proof ${s.tone}`} style={{ padding: "12px 14px" }}>
                      <span className={`status-pill ${s.tone}`}>{s.label}</span>
                      <div className="proof-title" style={{ marginTop: 6 }}>
                        {i.ref}: {i.amount} tUSD8 to {i.payee_name}
                      </div>
                      <div className="proof-meta">
                        <span>{i.reason ? plainText(i.reason) : day(i.updated_at)}</span>
                        {i.tx_hash && <TxLink hash={i.tx_hash as Hex}>What happened on-chain →</TxLink>}
                      </div>
                    </li>
                  );
                })}
              {e.invoices.length === 0 && <li className="faint">No invoices yet.</li>}
            </ul>
          </div>

          {e.voucherRedemptions.length > 0 && (
            <div className="card">
              <h2>Offline vouchers paid out</h2>
              <ul className="feed stacked">
                {e.voucherRedemptions.map((r) => (
                  <li key={r.tx_hash} style={{ gridTemplateColumns: "auto minmax(0,1fr)" }}>
                    <span className="when">{day(r.ts)}</span>
                    <span />
                    <span>
                      {r.amount} tUSD8 to merchant {short(r.merchant)} from line #{r.line_id}
                      <div className="detail">
                        <TxLink hash={r.tx_hash as Hex}>What happened on-chain →</TxLink>
                      </div>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid-2">
            <div className="card">
              <h2>The vault right now</h2>
              {e.vault.error ? (
                <p className="faint">Couldn&apos;t read the vault just now.</p>
              ) : (
                <dl className="kv">
                  <dt>Agent payments</dt>
                  <dd>{e.vault.paused ? "Paused by the owner" : "Active"}</dd>
                  <dt>Available to the agent</dt>
                  <dd className="num">{e.vault.balances?.free} tUSD8</dd>
                  <dt>Set aside for vouchers</dt>
                  <dd className="num">{e.vault.balances?.reservedForVouchers} tUSD8</dd>
                  <dt>Most per payment</dt>
                  <dd className="num">{e.vault.policy?.maxPerPayment} tUSD8</dd>
                  <dt>Most per day</dt>
                  <dd className="num">{e.vault.policy?.dailyCap} tUSD8</dd>
                  <dt>Owner approves above</dt>
                  <dd className="num">{e.vault.policy?.approvalThreshold} tUSD8</dd>
                </dl>
              )}
              <a className="btn secondary small" style={{ marginTop: 12 }} href={e.vaultUrl} target="_blank" rel="noreferrer">
                The vault on the explorer
              </a>
            </div>
            <div className="card">
              <h2>For developers</h2>
              <p className="sub">The same data as JSON, generated {day(Date.parse(e.generatedAt) / 1000)} on {e.network.name} (chain {e.network.chainId}).</p>
              <a className="btn secondary small" href={`${agentUrl}/api/evidence`} target="_blank" rel="noreferrer">
                Open the raw JSON
              </a>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
