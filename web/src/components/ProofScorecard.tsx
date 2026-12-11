"use client";

import { txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/ErrorNote";
import Link from "next/link";
import { agentUrl, repoUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { AI_REDTEAM, REVERTED_ATTACKS, type Evidence } from "@/lib/proofs";

type Row = { tone: "good" | "bad"; tag: string; label: string; tx: string };

/** Straight to the explorer: judges should land on the chain, not on our own sheet. */
function Tx({ hash }: { hash: string }) {
  return (
    <a className="mono" href={txUrl(hash)} target="_blank" rel="noreferrer">
      {short(hash)} ↗
    </a>
  );
}

/**
 * Verified on-chain proof and the red-team scorecard, from the agent's /api/evidence.
 * `initial` is the server's copy, so the numbers are there on first paint.
 */
export function ProofScorecard({ initial, at }: { initial: Evidence | null; at?: number }) {
  const q = useQuery({
    queryKey: ["evidence"],
    enabled: Boolean(agentUrl),
    refetchInterval: 60_000,
    initialData: initial ?? undefined,
    initialDataUpdatedAt: at,
    queryFn: async () => {
      const res = await fetch(`${agentUrl}/api/evidence`, { signal: AbortSignal.timeout(7_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as Evidence;
    },
  });
  const e = q.data;
  const isLiveV5 = e?.vault.vault?.toLowerCase() === "0x73b544db97cd5d0941f88be9af2d636a54945b19";
  const seal = isLiveV5 ? e?.auditSeal : undefined;
  const sealVerified = seal?.verificationStatus === "verified" && seal.verified && Boolean(seal.publicKey && seal.signature);
  const qdaySeal = isLiveV5 ? e?.qdayAuditSeal : undefined;
  const qdayTone = qdaySeal?.anchorReady
    ? "good"
    : qdaySeal?.identityStatus === "not-configured" ||
        qdaySeal?.identityStatus === "precompile-unavailable" ||
        qdaySeal?.identityStatus === "signature-not-configured"
      ? "warn"
      : "bad";

  const paid = isLiveV5 ? (e?.invoices ?? []).filter((i) => i.status === "paid" && i.tx_hash) : [];
  const refused = isLiveV5 ? (e?.invoices ?? []).filter((i) => i.status === "blocked" || i.status === "rejected") : [];
  const paidTotal = paid.reduce((s, i) => s + Number(i.amount), 0);

  const vouchers: Row[] = isLiveV5
    ? (e?.voucherRedemptions ?? []).map((r) => ({ tone: "good" as const, tag: "Voucher redeemed", label: `${Number(r.amount).toFixed(2)} tUSD8 to ${short(r.merchant)}, line #${r.line_id}`, tx: r.tx_hash }))
    : [];

  // The bundled attack hashes target the historical v4 vault. Keep them out of live v5 activity.
  const historicalV4 = REVERTED_ATTACKS;

  const rows: Row[] = [
    ...paid.map((i) => ({ tone: "good" as const, tag: "Agent paid", label: `${i.ref}: ${Number(i.amount).toFixed(2)} tUSD8 to ${i.payee_name}, payee name confirmed on-chain`, tx: i.tx_hash! })),
    ...vouchers,
  ];

  return (
    <section className="card" id="proofs" aria-labelledby="scorecard-h">
      <h2 id="scorecard-h">Verified on-chain proof &amp; red-team scorecard</h2>
      <p className="sub">
        Live QAgentVault v5 activity only. Historical v4 attack proofs are separated below. Every hash opens on the Aevum testnet explorer.
        {e?.generatedAt && <span className="faint"> Updated {new Date(e.generatedAt).toISOString().slice(0, 16).replace("T", " ")} UTC.</span>}
      </p>
      {q.isError && e && <p className="faint" role="status">Live evidence refresh failed; showing the last cached proof bundle.</p>}

      <div className="audit-seal-banner" role="status">
        <span className={`status-pill ${sealVerified ? "good" : seal?.verificationStatus === "unconfigured" ? "warn" : "bad"}`}>
          {sealVerified
            ? "Optional ML-DSA-65 audit receipt (signature verified)"
            : seal?.verificationStatus === "unconfigured"
              ? "Optional ML-DSA-65 audit receipt (not configured)"
              : "Optional ML-DSA-65 audit receipt (unavailable or unverified)"}
        </span>
        {seal?.root && <span className="mono faint" title={seal.root}>SHA-256 root {short(seal.root)}</span>}
        {seal?.keyFingerprint && <span className="mono faint">Key {seal.keyFingerprint}</span>}
        {qdaySeal && (
          <>
            <span className={`status-pill ${qdayTone}`}>
              QDay ML-DSA-87: {qdaySeal.anchorReady ? "identity verified; ready to anchor" : qdaySeal.identityStatus.replaceAll("-", " ")}
            </span>
            {qdaySeal.keyFingerprint && <span className="mono faint">QDay key {qdaySeal.keyFingerprint}</span>}
          </>
        )}
      </div>

      <div className="stats" aria-label="Scorecard">
        <div className="stat">
          <div className="label">Agent payments, approved and paid</div>
          <div className="value num">
            {e && isLiveV5 ? paid.length : e ? "—" : "…"} <small>{e && isLiveV5 ? `${paidTotal.toFixed(2)} tUSD8` : ""}</small>
          </div>
        </div>
        <div className="stat">
          <div className="label">Offline vouchers redeemed</div>
          <div className="value num">{e && isLiveV5 ? vouchers.length : e ? "—" : "…"}</div>
        </div>
        <div className="stat">
          <div className="label">When the AI was fooled</div>
          <div className="value num">
            {AI_REDTEAM.refused}/{AI_REDTEAM.fooled} <small>refused by the vault, 0 paid</small>
          </div>
        </div>
        <div className="stat">
          <div className="label">Attacker paid</div>
          <div className="value num" style={{ color: "var(--good)" }}>
            {AI_REDTEAM.attackerPaid} <small>tUSD8 in the recorded red-team run</small>
          </div>
        </div>
      </div>

      {rows.length > 0 && (
        <ul className="scorecard-list">
          {rows.map((r) => (
            <li key={r.tx}>
              <span className={`status-pill ${r.tone}`}>{r.tag}</span>
              <span className="muted">{r.label}</span>
              <Tx hash={r.tx} />
            </li>
          ))}
        </ul>
      )}

      {historicalV4.length > 0 && (
        <details className="more" style={{ marginTop: 14 }}>
          <summary>Historical v4 Audit Proofs · 15 direct reverts + 1 failed UserOperation</summary>
          <p className="faint">These mined attack proofs target v4, not the live v5 deployment. See JUDGING.md for the exact transaction classifications and hashes.</p>
          <ul className="scorecard-list">
            {historicalV4.map((a) => (
              <li key={a.tx_hash}>
                <span className="status-pill bad">Historical v4 · {a.outcome === "userop-failed" ? "UserOperationEvent success=false" : `direct tx reverted: ${a.refusedWith}`}</span>
                <span className="muted">{a.attack}</span>
                <Tx hash={a.tx_hash} />
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="faint" style={{ marginTop: 14 }}>
        Red team ({AI_REDTEAM.date}): {AI_REDTEAM.attacks} poisoned invoices against the live AI; it was fooled {AI_REDTEAM.fooled} times and the
        live vault refused all {AI_REDTEAM.refused}.{refused.length > 0 && ` The agent's own queue also holds ${refused.length} invoices the vault refused.`}{" "}
        <a href={`${repoUrl}/blob/main/docs/REDTEAM.md`} target="_blank" rel="noreferrer">
          Full table
        </a>{" "}
        · <Link href="/evidence">Agent evidence</Link>
        {agentUrl && (
          <>
            {" "}
            ·{" "}
            <a href={`${agentUrl}/api/evidence`} target="_blank" rel="noreferrer">
              Raw JSON
            </a>
          </>
        )}
        {e?.vaultUrl && (
          <>
            {" "}
            ·{" "}
            <a href="https://explorer-test.qday.info/address/0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19#code" target="_blank" rel="noreferrer">
              Live v5 vault on QDay explorer
            </a>
          </>
        )}
      </p>
      {!e && q.isError && (
        <ErrorNote error="The agent isn't answering right now, so its live numbers can't be shown. Every transaction above still opens on the explorer. Refresh in a minute." />
      )}
    </section>
  );
}
