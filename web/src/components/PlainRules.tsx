"use client";

import { payeeNameHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { useReadContracts } from "wagmi";
import { agentUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { fmt, useVault, useVaultAction } from "@/lib/qagent";
import { TxLink } from "./TxSheet";
import { ErrorNote } from "@/components/ErrorNote";

/** What /api/plan returns: amounts as strings. */
type Change =
  | { type: "limits"; maxPerPayment?: string; dailyCap?: string; approvalThreshold?: string }
  | { type: "payee"; name: string; address: Address; dailyCap: string; remove: boolean }
  | { type: "pause"; paused: boolean }
  | { type: "merchant"; address: Address; allow: boolean }
  | { type: "linePolicy"; maxPerLine?: string; maxAgentReserved?: string; maxDays?: number };

const EXAMPLES = [
  "Make the agent ask me before paying anything above 0.8 tUSD8, and cap it at 3 a day",
  "Pause the agent until I say so",
  "Let the agent keep fuel lines of up to 0.5 each, 2 in total, for 2 days",
  "Abeg make the agent no pay pass 1.5 for one payment",
];

const b = (s?: string) => (s === undefined ? undefined : BigInt(s));

/** The owner says what they want in plain words; the AI proposes vault changes; the owner signs each one. */
export function PlainRules({ isOwner }: { isOwner: boolean }) {
  const v = useVault();
  const act = useVaultAction();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<{ changes: Change[]; notes: string[] } | null>(null);
  const [done, setDone] = useState<Record<number, `0x${string}` | true>>({});
  const lp = useReadContracts({
    contracts: [{ address: v.vault!, abi: qagentVaultAbi, functionName: "linePolicy", chainId: v.chainId }],
    query: { enabled: Boolean(v.vault) },
  });
  const linePolicy = (lp.data as readonly { result?: unknown }[] | undefined)?.[0]?.result as readonly [bigint, bigint, bigint] | undefined;

  // Arrived from "Ask QAgent" on Home with ?ask=…: fill it in and read it straight away.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("ask");
    if (q) {
      setText(q);
      ask(q);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!agentUrl) return null;

  async function ask(q = text) {
    setBusy(true);
    setError(null);
    setPlan(null);
    setDone({});
    try {
      const res = await fetch(`${agentUrl}/api/plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: q }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setPlan(body);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function describe(c: Change): string {
    const p = v.policy;
    switch (c.type) {
      case "limits": {
        const parts = [
          c.maxPerPayment !== undefined && `Most per payment: ${p ? fmt(p.maxPerPayment) : "…"} → ${fmt(BigInt(c.maxPerPayment))}`,
          c.dailyCap !== undefined && `Most per day: ${p ? fmt(p.dailyCap) : "…"} → ${fmt(BigInt(c.dailyCap))}`,
          c.approvalThreshold !== undefined && `Ask the owner above: ${p ? fmt(p.approvalThreshold) : "…"} → ${fmt(BigInt(c.approvalThreshold))}`,
        ].filter(Boolean);
        return `Change the agent's limits (tUSD8). ${parts.join(" · ")}`;
      }
      case "payee":
        return c.remove
          ? `Stop paying ${c.name} (${short(c.address)})`
          : `Let the agent pay ${c.name} at ${short(c.address)}${BigInt(c.dailyCap) > 0n ? `, up to ${fmt(BigInt(c.dailyCap))} tUSD8 a day` : ""}`;
      case "pause":
        return c.paused ? "Pause all agent payments" : "Resume agent payments";
      case "merchant":
        return `${c.allow ? "Allow" : "Remove"} merchant ${short(c.address)} for offline vouchers`;
      case "linePolicy": {
        const parts = [
          c.maxPerLine !== undefined && `up to ${fmt(BigInt(c.maxPerLine))} per line`,
          c.maxAgentReserved !== undefined && `${fmt(BigInt(c.maxAgentReserved))} in total`,
          c.maxDays !== undefined && `${c.maxDays} day${c.maxDays === 1 ? "" : "s"} at most`,
        ].filter(Boolean);
        return `Voucher lines the agent may open: ${parts.join(", ")}`;
      }
    }
  }

  async function apply(i: number, c: Change) {
    const p = v.policy;
    let ok = false;
    switch (c.type) {
      case "limits":
        if (!p) return;
        ok = await act.send(`p${i}`, "setPolicy", [
          {
            maxPerPayment: b(c.maxPerPayment) ?? p.maxPerPayment,
            dailyCap: b(c.dailyCap) ?? p.dailyCap,
            approvalThreshold: b(c.approvalThreshold) ?? p.approvalThreshold,
          },
        ]);
        break;
      case "payee":
        ok = await act.send(`p${i}`, "setPayee", [c.address, payeeNameHash(c.name), BigInt(c.dailyCap), !c.remove]);
        break;
      case "pause":
        ok = await act.send(`p${i}`, "setPaused", [c.paused]);
        break;
      case "merchant":
        ok = await act.send(`p${i}`, "setMerchant", [c.address, c.allow]);
        break;
      case "linePolicy":
        ok = await act.send(`p${i}`, "setLinePolicy", [
          {
            maxPerLine: b(c.maxPerLine) ?? linePolicy?.[0] ?? 0n,
            maxAgentReserved: b(c.maxAgentReserved) ?? linePolicy?.[1] ?? 0n,
            maxDuration: c.maxDays !== undefined ? BigInt(c.maxDays * 86400) : (linePolicy?.[2] ?? 0n),
          },
        ]);
        break;
    }
    if (ok) setDone((d) => ({ ...d, [i]: true }));
  }

  return (
    <div className="card">
      <p className="step-label">Ask in plain words</p>
      <h2>Tell QAgent what you want</h2>
      <p className="sub">
        Write it the way you&apos;d say it, in English or Pidgin. The AI turns it into exact rule changes. <strong>It only proposes:</strong> nothing
        changes until you sign each one with the owner wallet.
      </p>
      <div className="form">
        <textarea className="field" style={{ minHeight: 76 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Approve anything over 1 tUSD8 yourself, and pause the agent" />
        <div className="chips">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" onClick={() => setText(e)} aria-pressed={text === e}>
              {e.length > 34 ? `${e.slice(0, 32)}…` : e}
            </button>
          ))}
        </div>
        <button type="button" className="btn" disabled={busy || !text.trim()} onClick={() => ask()}>
          {busy ? "Reading…" : "Show me the changes"}
        </button>
        {error && <p className="err">{error}</p>}
      </div>
      {plan && (
        <div style={{ marginTop: 14 }}>
          {plan.changes.length === 0 && <p className="faint">No rule changes found in that.</p>}
          <ol className="pipeline">
            {plan.changes.map((c, i) => (
              <li key={i}>
                <span className={`chip ${done[i] ? "ok" : "warn"}`}>{done[i] ? "✓" : i + 1}</span>
                <span>
                  <strong>{describe(c)}</strong>
                  {done[i] ? (
                    <span className="why">
                      Done{typeof done[i] === "string" ? " · " : ""}
                      {typeof done[i] === "string" && <TxLink hash={done[i] as string} />}
                    </span>
                  ) : isOwner ? (
                    <button type="button" className="btn small" style={{ marginTop: 6 }} disabled={Boolean(act.busy)} onClick={() => apply(i, c)}>
                      {act.busy === `p${i}` ? "Confirm in your wallet…" : "Sign this change"}
                    </button>
                  ) : (
                    <span className="why">Connect the owner wallet to sign this.</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
          {plan.notes.length > 0 && (
            <ul className="faint" style={{ marginTop: 10, paddingLeft: 18 }}>
              {plan.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <ErrorNote error={act.error} action={act.errorAction} />
        </div>
      )}
    </div>
  );
}
