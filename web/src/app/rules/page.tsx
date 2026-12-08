"use client";

import { callJson } from "@/lib/service";
import { normalizePayeeName, parsePasskeyPublicKey, passkeyAddress, payeeNameHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { useState } from "react";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
import { short } from "@/lib/order";
import { PlainRules } from "@/components/PlainRules";
import { agentUrl } from "@/lib/env";
import { fmt, toUnits, useAgent, useIsOwner, useVault, useVaultAction, useVaultEvents } from "@/lib/qagent";
import { ErrorNote } from "@/components/ErrorNote";
import { RiderPhones } from "@/components/RiderPhones";

export default function RulesPage() {
  const v = useVault();
  const isOwner = useIsOwner(v.owner);

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Owner · on-chain rules</p>
          <h1>Rules</h1>
          <p className="lede">
            Who the agent may pay, how much, and which merchants can take offline vouchers. Every change is a transaction from the owner
            wallet, so it&apos;s public and can&apos;t be changed by the agent.
          </p>
        </div>
      </div>
      {!v.vault ? (
        <p className="faint">No vault configured on this network.</p>
      ) : (
        <>
          {!isOwner && (
            <div className="card info">
              <p>
                Read-only. Connect the owner wallet ({v.owner ? short(v.owner) : "…"}) on {v.net.label} to make changes.
              </p>
            </div>
          )}
          <PlainRules isOwner={isOwner} />
          <div className="grid-2">
            <div className="stack">
              <Payees isOwner={isOwner} />
              <Fund vault={v.vault} free={v.free} />
            </div>
            <div className="stack">
              <PolicyForm isOwner={isOwner} current={v.policy} />
              <Agents isOwner={isOwner} />
            </div>
          </div>
          <Lines isOwner={isOwner} free={v.free} />
          <RiderPhones isOwner={isOwner} />
          <AgentLines isOwner={isOwner} />
          <ManagedLines />
        </>
      )}
    </main>
  );
}

function Payees({ isOwner }: { isOwner: boolean }) {
  const v = useVault();
  const act = useVaultAction();
  const events = useVaultEvents("PayeeSet");
  const [addr, setAddr] = useState("");
  const [name, setName] = useState("");
  const [cap, setCap] = useState("");

  // Latest registration per address wins.
  const latest = new Map<string, { payee: Address; nameHash: string; dailyCap: bigint; active: boolean }>();
  for (const e of events.data ?? []) {
    const a = e.args as { payee: Address; nameHash: string; dailyCap: bigint; active: boolean };
    latest.set(a.payee.toLowerCase(), a);
  }
  const names: Record<string, string> = (() => {
    try {
      return JSON.parse(localStorage.getItem(`qagent:names:${v.chainId}`) ?? "{}");
    } catch {
      return {};
    }
  })();

  async function add() {
    const ok = await act.send("payee", "setPayee", [addr, payeeNameHash(name), toUnits(cap || "0"), true]);
    if (ok) {
      try {
        localStorage.setItem(`qagent:names:${v.chainId}`, JSON.stringify({ ...names, [payeeNameHash(name)]: normalizePayeeName(name) }));
      } catch {
        /* ignore */
      }
      setAddr("");
      setName("");
      setCap("");
    }
  }

  return (
    <div className="card">
      <h2>Payees</h2>
      <p className="sub">
        The agent can only pay these addresses, and only when the name on the invoice matches the name registered here (Confirmation of
        Payee). Only a hash of the name goes on-chain.
      </p>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Address</th>
              <th>Name</th>
              <th style={{ textAlign: "right" }}>Daily cap</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {[...latest.values()].map((p) => (
              <tr key={p.payee}>
                <td className="mono">{short(p.payee)}</td>
                <td>{names[p.nameHash] ?? <span className="faint mono">{short(p.nameHash)}</span>}</td>
                <td className="num">{p.dailyCap ? fmt(p.dailyCap, 0) : "—"}</td>
                <td>
                  {p.active ? (
                    isOwner && (
                      <button
                        type="button"
                        className="btn small ghost"
                        disabled={Boolean(act.busy)}
                        onClick={() => act.send(`off${p.payee}`, "setPayee", [p.payee, p.nameHash, p.dailyCap, false])}
                      >
                        Remove
                      </button>
                    )
                  ) : (
                    <span className="status bad">removed</span>
                  )}
                </td>
              </tr>
            ))}
            {latest.size === 0 && (
              <tr>
                <td colSpan={4} className="faint">
                  {events.isLoading ? "Loading…" : "No payees yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {isOwner && (
        <div className="form" style={{ marginTop: 16 }}>
          <label>
            Wallet address
            <input className="field" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x…" />
          </label>
          <div className="form-row">
            <label>
              Legal name, as on their invoices
              <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Adebayo Foods Ltd" />
            </label>
            <label>
              Daily cap (optional)
              <input className="field" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="tUSD8" inputMode="decimal" />
            </label>
          </div>
          <button type="button" className="btn" disabled={!isAddress(addr) || !name.trim() || Boolean(act.busy)} onClick={add}>
            {act.busy === "payee" ? "Confirm in your wallet…" : "Register payee"}
          </button>
        </div>
      )}
      <ErrorNote error={act.error} action={act.errorAction} />
    </div>
  );
}

function PolicyForm({ isOwner, current }: { isOwner: boolean; current: ReturnType<typeof useVault>["policy"] }) {
  const act = useVaultAction();
  const [max, setMax] = useState("");
  const [daily, setDaily] = useState("");
  const [threshold, setThreshold] = useState("");
  const val = (s: string, cur: bigint | undefined) => (s.trim() ? toUnits(s) : (cur ?? 0n));
  return (
    <div className="card">
      <h2>Spending limits</h2>
      <p className="sub">Leave a field empty to keep its current value.</p>
      <div className="form">
        <div className="form-row">
          <label>
            Max per payment
            <input className="field" value={max} onChange={(e) => setMax(e.target.value)} placeholder={fmt(current?.maxPerPayment)} inputMode="decimal" />
          </label>
          <label>
            Daily cap
            <input className="field" value={daily} onChange={(e) => setDaily(e.target.value)} placeholder={fmt(current?.dailyCap)} inputMode="decimal" />
          </label>
          <label>
            Approval above
            <input className="field" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder={fmt(current?.approvalThreshold)} inputMode="decimal" />
          </label>
        </div>
        {isOwner && (
          <button
            type="button"
            className="btn"
            disabled={Boolean(act.busy) || !(max || daily || threshold)}
            onClick={async () => {
              const ok = await act.send("policy", "setPolicy", [
                {
                  maxPerPayment: val(max, current?.maxPerPayment),
                  dailyCap: val(daily, current?.dailyCap),
                  approvalThreshold: val(threshold, current?.approvalThreshold),
                },
              ]);
              if (ok) {
                setMax("");
                setDaily("");
                setThreshold("");
              }
            }}
          >
            {act.busy === "policy" ? "Confirm in your wallet…" : "Save limits"}
          </button>
        )}
        <ErrorNote error={act.error} action={act.errorAction} />
      </div>
    </div>
  );
}

function Agents({ isOwner }: { isOwner: boolean }) {
  const v = useVault();
  const act = useVaultAction();
  const [addr, setAddr] = useState("");
  const check = useReadContracts({
    contracts: isAddress(addr) ? [{ address: v.vault!, abi: qagentVaultAbi, functionName: "isAgent", args: [addr], chainId: v.chainId }] : [],
    query: { enabled: isAddress(addr) },
  });
  const isAgent = (check.data as readonly { result?: unknown }[] | undefined)?.[0]?.result as boolean | undefined;
  return (
    <div className="card">
      <h2>Agent key</h2>
      <p className="sub">
        The address the signer signs with (shown at <code>/api/health</code> on the daemon). It can only call <code>pay()</code>, inside
        the limits.
      </p>
      <div className="form">
        <input className="field" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x… agent address" />
        {isAgent !== undefined && <p className={isAgent ? "ok-text" : "faint"}>{isAgent ? "This address is an agent." : "Not an agent."}</p>}
        {isOwner && isAddress(addr) && isAgent !== undefined && (
          <button type="button" className={`btn ${isAgent ? "ghost" : ""}`} disabled={Boolean(act.busy)} onClick={() => act.send("agent", "setAgent", [addr, !isAgent])}>
            {act.busy === "agent" ? "Confirm in your wallet…" : isAgent ? "Revoke agent" : "Allow as agent"}
          </button>
        )}
        <ErrorNote error={act.error} action={act.errorAction} />
      </div>
    </div>
  );
}

function Fund({ vault, free }: { vault: Address; free: bigint | undefined }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="card">
      <h2>Fund the vault</h2>
      <p className="sub">Send tUSD8 to the vault&apos;s address from any wallet. Available to the agent now: {fmt(free)} tUSD8.</p>
      <div className="row" style={{ alignItems: "center", gap: 10 }}>
        <code style={{ overflowWrap: "anywhere" }}>{vault}</code>
        <button
          type="button"
          className="btn small secondary"
          onClick={() => {
            navigator.clipboard.writeText(vault).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function Lines({ isOwner, free }: { isOwner: boolean; free: bigint | undefined }) {
  const v = useVault();
  const act = useVaultAction();
  const opened = useVaultEvents("LineOpened");
  const merchants = [...new Set((opened.data ?? []).map((e) => (e.args.merchant as string).toLowerCase()))] as Address[];
  const reads = useReadContracts({
    contracts: merchants.map((m) => ({ address: v.vault!, abi: qagentVaultAbi, functionName: "lines", args: [m], chainId: v.chainId })),
    query: { enabled: merchants.length > 0, refetchInterval: 15_000 },
  });
  const [merchant, setMerchant] = useState("");
  const [issuer, setIssuer] = useState("");
  const [limit, setLimit] = useState("");
  const [days, setDays] = useState("3");
  const now = Math.floor(Date.now() / 1000);
  // The rider's key: an address (PIN key) or a passkey's public key, as "Copy key" on the Pay page gives it.
  const pkXY = parsePasskeyPublicKey(issuer);
  const pk = pkXY ? { ...pkXY, address: passkeyAddress(pkXY.x, pkXY.y) } : null;
  const riderAddress: Address | null = pk ? pk.address : isAddress(issuer) ? getAddress(issuer) : null;
  const reg = useReadContract({
    address: v.vault,
    abi: qagentVaultAbi,
    functionName: "passkeys",
    args: pk ? [pk.address] : undefined,
    chainId: v.chainId,
    query: { enabled: Boolean(pk && v.vault) },
  });
  const pkRegistered = Boolean(reg.data && BigInt((reg.data as readonly [Hex, Hex])[0]) !== 0n);

  return (
    <div className="card">
      <h2>Offline voucher lines</h2>
      <p className="sub">
        Money set aside for one merchant, spendable only with vouchers from one rider&apos;s phone. It stays reserved until the line ends, so
        the merchant can accept vouchers with no connection. Your risk is capped at the limit.
      </p>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Merchant</th>
              <th>Rider (issuer)</th>
              <th style={{ textAlign: "right" }}>Redeemed / limit</th>
              <th>Ends</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {merchants.map((m, i) => {
              const l = (reads.data as readonly { result?: unknown }[] | undefined)?.[i]?.result as readonly [Address, bigint, bigint, bigint, bigint, boolean] | undefined;
              if (!l || l[2] === 0n) return null;
              const [iss, exp, lim, red, id, byAgent] = l;
              const ended = Number(exp) < now;
              return (
                <tr key={m}>
                  <td>
                    <span className="mono">{short(m)}</span>
                    <div className="faint">
                      line #{id.toString()}
                      {byAgent ? " · opened by agent" : ""}
                    </div>
                  </td>
                  <td className="mono">{short(iss)}</td>
                  <td className="num">
                    {fmt(red)} / {fmt(lim)}
                  </td>
                  <td>{ended ? <span className="status bad">ended</span> : new Date(Number(exp) * 1000).toLocaleString()}</td>
                  <td>
                    {ended && (
                      <button type="button" className="btn small ghost" disabled={Boolean(act.busy)} onClick={() => act.send(`close${m}`, "closeLine", [m])}>
                        Close &amp; release
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {merchants.length === 0 && (
              <tr>
                <td colSpan={5} className="faint">
                  {opened.isLoading ? "Loading…" : "No lines yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {isOwner && (
        <div className="form" style={{ marginTop: 16 }}>
          <div className="form-row">
            <label>
              Merchant address
              <input className="field" value={merchant} onChange={(e) => setMerchant(e.target.value.trim())} placeholder="0x… fuel station" />
            </label>
            <label>
              Rider&apos;s voucher key
              <input className="field" value={issuer} onChange={(e) => setIssuer(e.target.value.trim())} placeholder="Paste from the Pay page (Copy key)" />
              {issuer && !riderAddress && <span className="err">That isn&apos;t a voucher key. On the rider&apos;s phone: Pay → Passkey active → Copy key.</span>}
              {pk && <span className="faint">Passkey rider · voucher address {short(pk.address)}</span>}
            </label>
          </div>
          <div className="form-row">
            <label>
              Limit (tUSD8)
              <input className="field" value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" placeholder={`up to ${fmt(free)}`} />
            </label>
            <label>
              Lasts (days)
              <input className="field" value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />
            </label>
          </div>
          <button
            type="button"
            className="btn"
            disabled={!isAddress(merchant) || !riderAddress || !Number(limit) || !Number(days) || Boolean(act.busy)}
            onClick={async () => {
              // A passkey key (as copied from the Pay page) is registered first, then the line names its address.
              if (pk && !pkRegistered) {
                const reg = await act.send("line", "registerPasskey", [pk.x, pk.y]);
                if (!reg) return;
              }
              const ok = await act.send("line", "openLine", [merchant, riderAddress, toUnits(limit), BigInt(now + Math.round(Number(days) * 86400))]);
              if (ok) {
                setMerchant("");
                setIssuer("");
                setLimit("");
              }
            }}
          >
            {act.busy === "line" ? "Confirm in your wallet…" : pk && !pkRegistered ? "Register the rider's passkey and open line (2 signatures)" : "Open line"}
          </button>
        </div>
      )}
      <ErrorNote error={act.error} action={act.errorAction} />
    </div>
  );
}

function AgentLines({ isOwner }: { isOwner: boolean }) {
  const v = useVault();
  const act = useVaultAction();
  const merchants = useVaultEvents("MerchantSet");
  const issuers = useVaultEvents("IssuerSet");
  const pol = useReadContracts({
    contracts: [
      { address: v.vault!, abi: qagentVaultAbi, functionName: "linePolicy", chainId: v.chainId },
      { address: v.vault!, abi: qagentVaultAbi, functionName: "agentReserved", chainId: v.chainId },
    ],
    query: { enabled: Boolean(v.vault), refetchInterval: 15_000 },
  });
  const policy = (pol.data as readonly { result?: unknown }[] | undefined)?.[0]?.result as readonly [bigint, bigint, bigint] | undefined;
  const agentReserved = (pol.data as readonly { result?: unknown }[] | undefined)?.[1]?.result as bigint | undefined;
  const [maxLine, setMaxLine] = useState("");
  const [maxTotal, setMaxTotal] = useState("");
  const [days, setDays] = useState("");
  const [addr, setAddr] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const revoked = useReadContract({
    address: v.vault,
    abi: qagentVaultAbi,
    functionName: "issuerRevoked",
    args: isAddress(addr) ? [addr] : undefined,
    chainId: v.chainId,
    query: { enabled: Boolean(v.vault && isAddress(addr)) },
  });

  const latest = (evs: typeof merchants.data, key: "merchant" | "issuer") => {
    const m = new Map<string, boolean>();
    for (const e of evs ?? []) m.set((e.args[key] as string).toLowerCase(), e.args.allowed as boolean);
    return [...m.entries()].filter(([, ok]) => ok).map(([a]) => a);
  };
  const okMerchants = latest(merchants.data, "merchant");
  const okIssuers = latest(issuers.data, "issuer");
  const enabled = policy && policy[0] > 0n && policy[1] > 0n && policy[2] > 0n;

  return (
    <div className="card">
      <h2>Agent as line manager</h2>
      <p className="sub">
        Let the agent open and top up voucher lines by itself, but only for merchants and rider keys you approve here, within these limits.
        Pausing stops it. If you top up one of its lines yourself, that line becomes yours.
      </p>
      <dl className="kv">
        <dt>Status</dt>
        <dd>{enabled ? <span className="status ok">allowed</span> : <span className="status">off</span>}</dd>
        <dt>Max per line</dt>
        <dd>{fmt(policy?.[0])} tUSD8</dd>
        <dt>Max the agent keeps reserved</dt>
        <dd>
          {fmt(agentReserved)} / {fmt(policy?.[1])} tUSD8
        </dd>
        <dt>Longest line</dt>
        <dd>{policy ? `${(Number(policy[2]) / 86400).toFixed(1)} days` : "—"}</dd>
        <dt>Approved merchants</dt>
        <dd>{okMerchants.length ? okMerchants.map((a) => short(a as Address)).join(", ") : "none"}</dd>
        <dt>Approved rider keys</dt>
        <dd>{okIssuers.length ? okIssuers.map((a) => short(a as Address)).join(", ") : "none"}</dd>
      </dl>
      {isOwner && (
        <div className="form" style={{ marginTop: 16 }}>
          <div className="form-row">
            <label>
              Max per line
              <input className="field" value={maxLine} onChange={(e) => setMaxLine(e.target.value)} inputMode="decimal" placeholder="tUSD8" />
            </label>
            <label>
              Max reserved in total
              <input className="field" value={maxTotal} onChange={(e) => setMaxTotal(e.target.value)} inputMode="decimal" placeholder="tUSD8" />
            </label>
            <label>
              Longest line (days)
              <input className="field" value={days} onChange={(e) => setDays(e.target.value)} inputMode="decimal" />
            </label>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <button
              type="button"
              className="btn"
              disabled={Boolean(act.busy) || !Number(maxLine) || !Number(maxTotal) || !Number(days)}
              onClick={() =>
                act.send("lp", "setLinePolicy", [
                  { maxPerLine: toUnits(maxLine), maxAgentReserved: toUnits(maxTotal), maxDuration: BigInt(Math.round(Number(days) * 86400)) },
                ])
              }
            >
              {act.busy === "lp" ? "Confirm in your wallet…" : "Save limits"}
            </button>
            {enabled && (
              <button
                type="button"
                className="btn ghost"
                disabled={Boolean(act.busy)}
                onClick={() => act.send("lpoff", "setLinePolicy", [{ maxPerLine: 0n, maxAgentReserved: 0n, maxDuration: 0n }])}
              >
                Turn off
              </button>
            )}
          </div>
          <label>
            Merchant or rider key address
            <input className="field" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x…" />
          </label>
          <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
            {(
              [
                ["m+", "setMerchant", true, "Approve merchant"],
                ["m-", "setMerchant", false, "Remove merchant"],
                ["i+", "setIssuer", true, "Approve rider key"],
                ["i-", "setIssuer", false, "Remove rider key"],
              ] as const
            ).map(([k, fn, on, label]) => (
              <button
                key={k}
                type="button"
                className={`btn small ${on ? "secondary" : "ghost"}`}
                disabled={!isAddress(addr) || Boolean(act.busy)}
                onClick={() => act.send(k, fn, [addr, on])}
              >
                {act.busy === k ? "Confirm…" : label}
              </button>
            ))}
          </div>
          {isAddress(addr) && revoked.data === true && (
            <p className="faint">This rider key is permanently revoked on this vault. It can&apos;t be approved again or get new lines.</p>
          )}
          {isAddress(addr) && revoked.data === false && (
            <div className="stack" style={{ gap: 8 }}>
              {!confirmRevoke ? (
                <button type="button" className="btn small warn" disabled={Boolean(act.busy)} onClick={() => setConfirmRevoke(true)}>
                  Revoke rider key permanently
                </button>
              ) : (
                <div className="notice bad" role="alertdialog" aria-label="Confirm revoking the rider key">
                  <strong>Revoke {short(addr)} for good?</strong>
                  <span>
                    For a lost or compromised phone. This can&apos;t be undone: the key can never be approved again, and neither you nor the agent can
                    open or top up a line for it. What's already on its open lines stays spendable until they end (merchants accept vouchers in good
                    faith); Riders&apos; phones shows how much and until when.
                  </span>
                  <div className="row" style={{ gap: 10 }}>
                    <button
                      type="button"
                      className="btn small warn"
                      disabled={Boolean(act.busy)}
                      onClick={async () => {
                        if (await act.send("revoke", "revokeIssuer", [addr])) setConfirmRevoke(false);
                        revoked.refetch();
                      }}
                    >
                      {act.busy === "revoke" ? "Confirm in your wallet…" : "Yes, revoke permanently"}
                    </button>
                    <button type="button" className="btn small ghost" disabled={act.busy === "revoke"} onClick={() => setConfirmRevoke(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <ErrorNote error={act.error} action={act.errorAction} />
    </div>
  );
}

interface ManagedLine {
  merchant: string;
  issuer: string;
  label: string;
  target: string;
  refill_below: string;
  duration: number;
  active: number;
  line: { id: number; available: string; limit: string; expiresAt: number; byAgent: boolean } | null;
}

function ManagedLines() {
  const q = useAgent<ManagedLine[]>("/api/lines", 15_000);
  const [form, setForm] = useState({ merchant: "", issuer: "", label: "", target: "", refillBelow: "", hours: "48" });
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!agentUrl) return null;

  async function save(active = true, override?: Partial<typeof form>) {
    const f = { ...form, ...override };
    setBusy(true);
    setMsg(null);
    try {
      const tok = token || sessionStorage.getItem("qagent:admin") || "";
      await callJson("agent", `${agentUrl}/api/lines`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tok}` },
        body: JSON.stringify({ merchant: f.merchant, issuer: f.issuer, label: f.label, target: f.target, refillBelow: f.refillBelow, durationHours: Number(f.hours), active }),
      });
      try {
        sessionStorage.setItem("qagent:admin", tok);
      } catch {
        /* ignore */
      }
      setMsg({ ok: true, text: active ? "Saved. The agent acts on its next tick (within a minute)." : "Stopped." });
      q.refetch();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value.trim() });

  return (
    <div className="card">
      <h2>Lines the agent manages</h2>
      <p className="sub">
        Tell the agent which merchants to keep a line open for. Every minute it opens a line if there is none, tops it up when it runs low,
        replaces it when it ends, and raises an alert if vouchers come in unusually fast. The vault still decides: anything outside the
        limits above is refused.
      </p>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Merchant</th>
              <th style={{ textAlign: "right" }}>Keep available</th>
              <th style={{ textAlign: "right" }}>Available now</th>
              <th>Line</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((m) => (
              <tr key={m.merchant}>
                <td>
                  {m.label || <span className="mono">{short(m.merchant as Address)}</span>}
                  <div className="faint">
                    rider {short(m.issuer as Address)} · top up below {m.refill_below} · {Math.round(m.duration / 3600)}h
                  </div>
                </td>
                <td className="num">{m.target}</td>
                <td className="num">{m.line ? m.line.available : "—"}</td>
                <td>
                  {!m.active ? (
                    <span className="status">stopped</span>
                  ) : m.line ? (
                    <span className={`status ${m.line.byAgent ? "ok" : "warn"}`}>#{m.line.id}{m.line.byAgent ? "" : " (yours)"}</span>
                  ) : (
                    <span className="status warn">none yet</span>
                  )}
                </td>
                <td>
                  {m.active ? (
                    <button
                      type="button"
                      className="btn small ghost"
                      disabled={busy}
                      onClick={() =>
                        save(false, { merchant: m.merchant, issuer: m.issuer, label: m.label, target: m.target, refillBelow: m.refill_below, hours: String(m.duration / 3600) })
                      }
                    >
                      Stop
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
            {q.data?.length === 0 && (
              <tr>
                <td colSpan={5} className="faint">
                  None yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="form" style={{ marginTop: 16 }}>
        <div className="form-row">
          <label>
            Merchant address
            <input className="field" value={form.merchant} onChange={set("merchant")} placeholder="0x…" />
          </label>
          <label>
            Rider key
            <input className="field" value={form.issuer} onChange={set("issuer")} placeholder="0x…" />
          </label>
          <label>
            Name (optional)
            <input className="field" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="Fuel station, Ikeja" />
          </label>
        </div>
        <div className="form-row">
          <label>
            Keep available (tUSD8)
            <input className="field" value={form.target} onChange={set("target")} inputMode="decimal" />
          </label>
          <label>
            Top up below (tUSD8)
            <input className="field" value={form.refillBelow} onChange={set("refillBelow")} inputMode="decimal" />
          </label>
          <label>
            Each line lasts (hours)
            <input className="field" value={form.hours} onChange={set("hours")} inputMode="numeric" />
          </label>
        </div>
        <label>
          Admin token
          <input className="field" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" placeholder="same as for invoices" />
        </label>
        <button
          type="button"
          className="btn"
          disabled={busy || !isAddress(form.merchant) || !isAddress(form.issuer) || !Number(form.target) || form.refillBelow === ""}
          onClick={() => save(true)}
        >
          {busy ? "Saving…" : "Let the agent manage this line"}
        </button>
        {msg?.ok && <p className="ok-text">{msg.text}</p>}
        {msg && !msg.ok && <ErrorNote error={msg.text} />}
      </div>
    </div>
  );
}
