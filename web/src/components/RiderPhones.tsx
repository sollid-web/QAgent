"use client";

import { qagentVaultAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { decodeEventLog, getAddress, type Address, type Hex, type PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { ErrorNote } from "@/components/ErrorNote";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/order";
import { fmt, useVaultAction } from "@/lib/qagent";
import { vaultLogs } from "@/lib/vaultLogs";

interface OpenLine {
  merchant: Address;
  id: bigint;
  left: bigint;
  expiresAt: number;
}

export interface Rider {
  issuer: Address;
  passkey: boolean;
  revoked: boolean;
  lines: OpenLine[];
  /** What someone holding the phone could still spend: what's left on its open lines. */
  atRisk: bigint;
  /** When the last of those lines ends. */
  until: number;
}

/** Every rider key this vault knows (lines, passkeys, approvals) and what each could still spend. */
export async function loadRiders(client: PublicClient, vault: Address, fromBlock: bigint, hasExplorer: boolean): Promise<Rider[]> {
  const { raws } = await vaultLogs(client, vault, fromBlock, hasExplorer);
  const issuers = new Map<string, { passkey: boolean }>();
  const merchants = new Set<Address>();
  for (const r of raws) {
    let ev;
    try {
      ev = decodeEventLog({ abi: qagentVaultAbi, topics: r.topics as [Hex, ...Hex[]], data: r.data });
    } catch {
      continue;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a = ev.args as any;
    if (ev.eventName === "LineOpened") {
      merchants.add(getAddress(a.merchant));
      if (!issuers.has(a.issuer.toLowerCase())) issuers.set(a.issuer.toLowerCase(), { passkey: false });
    } else if (ev.eventName === "PasskeyRegistered") issuers.set(a.issuer.toLowerCase(), { passkey: true });
    else if ((ev.eventName === "IssuerSet" && a.allowed) || ev.eventName === "IssuerRevoked") {
      if (!issuers.has(a.issuer.toLowerCase())) issuers.set(a.issuer.toLowerCase(), { passkey: false });
    }
  }
  const [chainNow, lines] = await Promise.all([
    client.getBlock().then((b) => Number(b.timestamp)),
    Promise.all(
      [...merchants].map(async (m) => {
        const [issuer, expiresAt, limit, redeemed, id] = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "lines", args: [m] });
        return { merchant: m, issuer, expiresAt: Number(expiresAt), left: limit - redeemed, limit, id };
      }),
    ),
  ]);
  const riders = await Promise.all(
    [...issuers.entries()].map(async ([key, info]): Promise<Rider> => {
      const issuer = getAddress(key);
      const revoked = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [issuer] });
      const open = lines
        .filter((l) => l.limit > 0n && l.issuer.toLowerCase() === key && l.expiresAt > chainNow)
        .map((l) => ({ merchant: l.merchant, id: l.id, left: l.left, expiresAt: l.expiresAt }));
      return {
        issuer,
        passkey: info.passkey,
        revoked,
        lines: open,
        atRisk: open.reduce((s, l) => s + l.left, 0n),
        until: open.reduce((m, l) => Math.max(m, l.expiresAt), 0),
      };
    }),
  );
  // Most at stake first; revoked keys with nothing left last.
  return riders.sort((x, y) => (x.atRisk === y.atRisk ? Number(x.revoked) - Number(y.revoked) : x.atRisk > y.atRisk ? -1 : 1));
}

const when = (t: number) => new Date(t * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Riders' phones: for each rider key, what it could still spend, and the lost-phone switch.
 * Reporting a phone lost revokes the key on-chain for good: no new lines or top-ups for it, by the
 * owner or the agent (which also stops refilling its lines). What's already on its open lines stays
 * spendable until they end, because merchants accept vouchers against them in good faith; the card
 * says exactly how much and until when.
 */
export function RiderPhones({ isOwner }: { isOwner: boolean }) {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const act = useVaultAction();
  const [confirm, setConfirm] = useState<Address | null>(null);
  const q = useQuery({
    queryKey: ["rider-phones", net.chain.id, net.vault],
    enabled: Boolean(client && net.vault),
    refetchInterval: 30_000,
    queryFn: () => loadRiders(client!, net.vault!, net.deployBlock ?? 0n, Boolean(net.hasExplorer)),
  });

  async function reportLost(issuer: Address) {
    if (await act.send(`lost-${issuer}`, "revokeIssuer", [issuer])) {
      setConfirm(null);
      await q.refetch();
    }
  }

  const riders = q.data ?? [];
  return (
    <div className="card" id="riders">
      <h2>Riders&apos; phones</h2>
      <p className="sub">
        Each rider key and what it could still spend. If a rider loses their phone, report it here: the key is shut off for new lines and top-ups for
        good, and the agent stops refilling its lines.
      </p>
      {q.isLoading && <p className="faint">Loading rider keys…</p>}
      {q.isError && <ErrorNote error={q.error} />}
      {q.data && riders.length === 0 && <p className="faint">No rider keys yet. They appear here once you open a line for one.</p>}
      <ul className="feed">
        {riders.map((r) => (
          <li key={r.issuer} className="rider-row">
            <div className="stack" style={{ gap: 4 }}>
              <strong>
                {r.passkey ? "Passkey" : "Rider key"} <span className="mono">{short(r.issuer)}</span>
              </strong>
              {r.revoked ? (
                <span className="detail">
                  {r.atRisk > 0n
                    ? `Reported lost. Still spendable: ${fmt(r.atRisk)} tUSD8 on ${r.lines.length} line${r.lines.length === 1 ? "" : "s"} until ${when(r.until)}. After that it's back in the vault. No new lines or top-ups.`
                    : "Reported lost. Nothing left at risk: no open lines."}
                </span>
              ) : (
                <span className="detail">
                  {r.lines.length
                    ? `${fmt(r.atRisk)} tUSD8 spendable on ${r.lines.length} line${r.lines.length === 1 ? "" : "s"} (${r.lines.map((l) => short(l.merchant)).join(", ")}), until ${when(r.until)}`
                    : "No open lines."}
                </span>
              )}
              {isOwner && !r.revoked && confirm !== r.issuer && (
                <button type="button" className="btn small warn" style={{ alignSelf: "start" }} disabled={Boolean(act.busy)} onClick={() => setConfirm(r.issuer)}>
                  This rider lost their phone
                </button>
              )}
              {confirm === r.issuer && (
                <div className="notice bad" role="alertdialog" aria-label="Confirm the lost phone">
                  <strong>Report {short(r.issuer)} lost?</strong>
                  <span>
                    The key is shut off on-chain for good: no new lines or top-ups for it, by you or the agent, and the agent stops refilling its lines.
                    {r.atRisk > 0n
                      ? ` Whoever has the phone could still spend up to ${fmt(r.atRisk)} tUSD8 already on its lines, until ${when(r.until)}; merchants who accept those vouchers in good faith still get paid. After that the rest comes back to the vault.`
                      : " It has nothing on open lines, so nothing is at risk."}{" "}
                    The rider makes a new key on their new phone (Pay page) and sends it to you for a new line.
                  </span>
                  <div className="row" style={{ gap: 10 }}>
                    <button type="button" className="btn small warn" disabled={Boolean(act.busy)} onClick={() => reportLost(r.issuer)}>
                      {act.busy === `lost-${r.issuer}` ? "Confirm in your wallet…" : "Yes, shut this key off"}
                    </button>
                    <button type="button" className="btn small ghost" disabled={Boolean(act.busy)} onClick={() => setConfirm(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
            <span className={`status ${r.revoked ? "bad" : r.lines.length ? "ok" : ""}`}>{r.revoked ? "lost" : r.lines.length ? "active" : "idle"}</span>
          </li>
        ))}
      </ul>
      <ErrorNote error={act.error} action={act.errorAction} />
    </div>
  );
}
