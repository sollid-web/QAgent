"use client";


import {
  checkVoucherOffline,
  encodeVoucher,
  qagentVaultAbi,
  redeemArgs,
  signVoucher,
  voucherDigest,
  spendableOffline,
  txUrl,
  type AcceptedVoucher,
  type CachedLine,
  type OfflineCheck,
  type Voucher,
} from "@aevum-kit/aevum";
import { useMemo, useState } from "react";
import { BaseError, ContractFunctionRevertedError, getAddress, zeroAddress, type Address, type Hex } from "viem";
import { Lifecycle } from "@/components/Lifecycle";
import { PayloadInspector } from "@/components/PayloadInspector";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { usePublicClient } from "wagmi";
import { QR } from "@/components/QR";
import { short } from "@/lib/order";
import { fmt, toUnits } from "@/lib/qagent";
import { useNetwork } from "@/lib/network";


type Seen = { voucher: Voucher; check: OfflineCheck; label: string };

/** What the one-click sample found, step by step. */
type Sample = {
  voucher: Voucher;
  offline: OfflineCheck;
  airplaneMode: boolean;
  /** null: airplane mode was active, so the live checks were skipped. */
  digest: { local: Hex; onchain: Hex } | null | { error: string };
  dryRun: { answer: string } | null;
};

const LIVE_VAULT = getAddress("0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61");

export function VoucherSandbox() {
  const { net } = useNetwork();
  const chainId = net.chain.id;
  const vault = net.vault ?? (net.key === "aevum" ? LIVE_VAULT : undefined);
  const client = usePublicClient({ chainId });
  const rider = useMemo(() => privateKeyToAccount(generatePrivateKey()), []);
  const merchant = useMemo(() => privateKeyToAccount(generatePrivateKey()).address, []);
  const now = Math.floor(Date.now() / 1000);
  const [airplaneMode, setAirplaneMode] = useState(true);
  const [relayBusy, setRelayBusy] = useState(false);
  const [relayMessage, setRelayMessage] = useState("");
  const [sampleError, setSampleError] = useState("");
  const [sandboxError, setSandboxError] = useState("");
  const line: CachedLine = useMemo(
    () => ({
      chainId,
      vault: vault ?? zeroAddress,
      merchant,
      issuer: rider.address,
      lineId: 1,
      limit: 5_000_000n,
      redeemed: 0n,
      expiresAt: now + 7 * 86400,
      fetchedAt: now,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chainId, vault, merchant, rider],
  );
  const [amount, setAmount] = useState("1.50");
  const [last, setLast] = useState<Voucher | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [accepted, setAccepted] = useState<AcceptedVoucher[]>([]);
  const left = spendableOffline(line, accepted);

  // Like the real rider phone: a voucher is valid until its line ends.
  const base = { chainId, vault: line.vault, merchant, validBefore: line.expiresAt };

  async function inspect(voucher: Voucher, label: string) {
    try {
      const check = await checkVoucherOffline(voucher, line, accepted, Math.floor(Date.now() / 1000), window.location.origin);
      setSeen({ voucher, check, label });
      setSandboxError("");
    } catch (error) {
      setSandboxError((error as Error).message);
    }
  }

  async function sign() {
    try {
      const v = await signVoucher(rider, { ...base, amount: toUnits(amount || "0"), lineId: 1 });
      setLast(v);
      await inspect(v, "The rider's voucher");
    } catch (error) {
      setSandboxError((error as Error).message);
    }
  }

  // ---- One-click judge sample: a real signature, real checks, and a dry run against the live vault. ----
  const [sample, setSample] = useState<Sample | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  async function loadSample() {
    setSampleError("");
    setLoadingSample(true);
    try {
      // 1. Signed offline, by this page's throwaway rider key (made in your browser, never sent anywhere).
      const voucher = await signVoucher(rider, { ...base, amount: 1_250_000n, lineId: 1 });
      // 2. Stored / queued: the merchant phone's offline check, the same code the Merchant page runs.
      const offline = await checkVoucherOffline(voucher, line, [], Math.floor(Date.now() / 1000), window.location.origin);
      let digest: Sample["digest"] = null;
      let dryRun: Sample["dryRun"] = null;
      if (!airplaneMode && vault && client) {
        // 3. The live vault computes the same EIP-712 digest: proof the payload is what it will verify.
        try {
          const onchain = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "voucherDigest", args: [redeemArgs(voucher)[0]] });
          digest = { local: voucherDigest(voucher), onchain };
        } catch (e) {
          digest = { error: (e as Error).message.split("\n")[0] };
        }
        // 4. Dry run (eth_call: nothing is sent, nothing is paid) of exactly what a relayer would submit.
        try {
          await client.simulateContract({ account: rider.address, address: vault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(voucher) });
          dryRun = { answer: "accepted" };
        } catch (e) {
          const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
          dryRun = { answer: r instanceof ContractFunctionRevertedError ? (r.data?.errorName ?? r.shortMessage) : (e as Error).message.split("\n")[0] };
        }
      }
      setSample({ voucher, offline, digest, dryRun, airplaneMode });
    } catch (error) {
      setSampleError((error as Error).message);
    } finally {
      setLoadingSample(false);
    }
  }

  async function relayAccepted() {
    const queued = accepted.filter((item) => item.status === "queued");
    if (airplaneMode || queued.length === 0 || relayBusy) return;
    setRelayBusy(true);
    setRelayMessage("");
    try {
      const response = await fetch("/api/redeem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ codes: queued.map((item) => encodeVoucher(item.voucher)) }),
      });
      const body = (await response.json()) as {
        error?: string;
        hash?: Hex;
        results?: { voucherId: Hex | null; status: "submitted" | "already" | "refused"; reason?: string }[];
      };
      if (!body.results) {
        if (!response.ok) throw new Error(body.error ?? "The relayer couldn't process these vouchers.");
        throw new Error("The relayer returned an unexpected response.");
      }
      const outcomes = new Map(body.results.filter((item) => item.voucherId).map((item) => [item.voucherId!.toLowerCase(), item]));
      setAccepted((current) =>
        current.map((item) => {
          const outcome = outcomes.get(item.voucher.voucherId.toLowerCase());
          if (!outcome) return item;
          if (outcome.status === "submitted") return { ...item, status: "relayed", txHash: body.hash, error: undefined };
          if (outcome.status === "already") return { ...item, status: "settled", error: undefined };
          return { ...item, error: outcome.reason ?? body.error ?? "The relayer refused this voucher." };
        }),
      );
      const submitted = body.results.filter((item) => item.status === "submitted").length;
      const refused = body.results.filter((item) => item.status === "refused").length;
      setRelayMessage(
        submitted > 0
          ? `${submitted} voucher${submitted === 1 ? "" : "s"} submitted to the relayer${body.hash ? ` · ${short(body.hash)}` : ""}.`
          : refused > 0
            ? body.results.find((item) => item.status === "refused")?.reason ?? body.error ?? "The simulated line has no live credit line; no voucher was relayed."
            : "These vouchers were already redeemed.",
      );
    } catch (error) {
      setRelayMessage((error as Error).message);
    } finally {
      setRelayBusy(false);
    }
  }

  const attacks: { label: string; run: () => Promise<void> }[] = [
    {
      label: "Replay the last voucher",
      run: async () => {
        if (last) await inspect(last, "The same voucher again");
      },
    },
    {
      label: "Overdraw the line",
      run: async () => inspect(await signVoucher(rider, { ...base, amount: left + 1_000_000n, lineId: 1 }), `A voucher for ${fmt(left + 1_000_000n)} tUSD8`),
    },
    {
      label: "Forge with another key",
      run: async () => inspect(await signVoucher(privateKeyToAccount(generatePrivateKey()), { ...base, amount: 500_000n, lineId: 1 }), "A voucher signed by a stranger"),
    },
    {
      label: "Edit the amount",
      run: async () => {
        // A fresh voucher for 0.50, with the amount changed after signing.
        const v = await signVoucher(rider, { ...base, amount: 500_000n, lineId: 1 });
        await inspect({ ...v, amount: 5_000_000n }, "A 0.50 voucher, edited to 5.00 after signing");
      },
    },
    {
      label: "Use an old line's voucher",
      run: async () => inspect(await signVoucher(rider, { ...base, amount: 500_000n, lineId: 2 }), "A voucher for a different line"),
    },
  ];

  return (
    <section className="card offline-card" style={{ marginTop: 20 }}>
      <p className="eyebrow">Offline voucher playground</p>
      <h2>2. Pay a merchant with no signal</h2>
      <p className="sub">
        A demo business has cached <strong>5.00 tUSD8</strong> for one fuel station. Sign on the rider&apos;s phone, verify and accept on the
        merchant&apos;s phone, then reconnect to try the real relayer. Keys and local checks stay in this browser; this demo credit line is not
        opened on-chain, so the relay will truthfully refuse it.
      </p>
      <div className={`airplane-bar ${airplaneMode ? "disconnected" : "connected"}`}>
        <label className="airplane-toggle">
          <input type="checkbox" checked={airplaneMode} onChange={(event) => setAirplaneMode(event.target.checked)} />
          <span>Simulate Airplane Mode</span>
        </label>
        <strong className="airplane-status">{airplaneMode ? "NETWORK DISCONNECTED" : "RECONNECTED"}</strong>
        <p>{airplaneMode ? "No RPC reads or relay requests from this playground. Signing, cached-line validation, and queueing are local." : "Live read-only checks and the explicit /api/redeem action are available."}</p>
      </div>
      <div className="stack" style={{ gap: 12, marginBottom: 20 }}>
        <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="btn big" disabled={loadingSample} onClick={loadSample}>
            {loadingSample ? "Signing and checking…" : airplaneMode ? "Sign & Check Sample Offline" : "Sign Sample + Live Checks"}
          </button>
          <span className="faint">{airplaneMode ? "No wallet, RPC, faucet, or gas required." : "Live checks are read-only; signing still happens locally."}</span>
        </div>
        {sampleError && <p className="err">{sampleError}</p>}
        {sample && <SampleResult sample={sample} rider={rider.address} vault={vault} networkLabel={net.label} />}
      </div>
      <div className="grid-2">
        <div className="stack" style={{ gap: 12 }}>
          <h3 style={{ margin: 0 }}>Rider&apos;s phone · offline</h3>
          <div className="form">
            <label>
              Amount (tUSD8)
              <input className="field" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
            </label>
            <button type="button" className="btn" disabled={!(Number(amount) > 0)} onClick={sign}>
              Sign voucher for {short(merchant)}
            </button>
          </div>
          {last && (
            <div style={{ maxWidth: 220 }}>
              <QR value={encodeVoucher(last)} label="Voucher QR code" />
            </div>
          )}
          <p className="faint">Now try to cheat:</p>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {attacks.map((a) => (
              <button key={a.label} type="button" className="btn small ghost" disabled={!last} onClick={() => void a.run().catch((error) => setSandboxError((error as Error).message))}>
                {a.label}
              </button>
            ))}
          </div>
          {sandboxError && <p className="err">{sandboxError}</p>}
        </div>
        <div className="stack" style={{ gap: 12 }}>
          <h3 style={{ margin: 0 }}>Fuel station&apos;s phone · offline</h3>
          <dl className="kv">
            <dt>Line</dt>
            <dd>#1 · 5.00 tUSD8 · cached demo</dd>
            <dt>Accepted, to redeem later</dt>
            <dd>{fmt(accepted.reduce((s, a) => s + a.voucher.amount, 0n))} tUSD8</dd>
            <dt>Safe to accept now</dt>
            <dd style={{ color: "var(--good)" }}>{fmt(left)} tUSD8</dd>
          </dl>
          {seen ? (
            <div className={`verdict ${seen.check.ok ? "good" : "bad"}`}>
              <p className="faint">{seen.label}</p>
              <div className="big-amount" style={{ fontSize: 30 }}>
                {fmt(seen.voucher.amount)} tUSD8
              </div>
              <h2>{seen.check.ok ? "Good voucher" : "Don't accept"}</h2>
              <p className="muted">{seen.check.ok ? `${fmt(seen.check.leftAfter)} tUSD8 left after this.` : seen.check.reason}</p>
              <div style={{ margin: "10px 0" }}>
                <Lifecycle status={seen.check.ok ? "signed" : "rejected"} compact />
              </div>
              <PayloadInspector voucher={seen.voucher} />
              {seen.check.ok && (
                <button
                  type="button"
                  className="btn"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    setAccepted([{ voucher: seen.voucher, acceptedAt: Math.floor(Date.now() / 1000), status: "queued" }, ...accepted]);
                    setSeen(null);
                  }}
                >
                  Accept
                </button>
              )}
            </div>
          ) : (
            <p className="faint">Sign a voucher on the rider&apos;s phone, and it appears here as if scanned.</p>
          )}
          {accepted.length > 0 && (
            <div className="accepted-queue">
              <h3>Accepted vouchers · {accepted.length}</h3>
              {accepted.map((item) => (
                <div className="accepted-item" key={item.voucher.voucherId}>
                  <div className="accepted-item-head">
                    <strong>{fmt(item.voucher.amount)} tUSD8</strong>
                    <span className={`status ${item.status}`}>{item.status}</span>
                  </div>
                  <Lifecycle status={item.status} txHash={item.txHash} compact />
                  {item.error && <p className="err">{item.error}</p>}
                  {item.txHash && <a href={txUrl(item.txHash)} target="_blank" rel="noreferrer">View on Aevum Explorer →</a>}
                </div>
              ))}
              <button type="button" className="btn" disabled={airplaneMode || relayBusy || !accepted.some((item) => item.status === "queued")} onClick={relayAccepted}>
                {relayBusy ? "Checking and relaying…" : airplaneMode ? "Reconnect to relay accepted vouchers" : "Relay accepted vouchers via /api/redeem"}
              </button>
              {relayMessage && <p className={relayMessage.includes("submitted") || relayMessage.includes("already redeemed") ? "ok-text" : "err"}>{relayMessage}</p>}
              <p className="faint">The endpoint validates each signature and live credit line before submitting. This browser-only line has no on-chain authorization.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** The sample's four steps, with what is real and what is simulated spelled out. */
function SampleResult({ sample, rider, vault, networkLabel }: { sample: Sample; rider: Address; vault: Address | undefined; networkLabel: string }) {
  const { voucher, offline, digest, dryRun, airplaneMode } = sample;
  const digestOk = digest && "local" in digest && digest.local === digest.onchain;
  return (
    <div className="card stack" style={{ gap: 14, background: "var(--bg)" }}>
      <div className="sim-banner">
        <strong>SIMULATION</strong> · A throwaway rider key made in this browser signed a {fmt(voucher.amount)} tUSD8 voucher on a credit line that
        exists only on this page. The signature and offline checks are real; this sample&apos;s live checks are read-only. Relaying happens only
        after reconnecting and pressing the separate relay button. No key leaves your browser.
      </div>
      <Lifecycle status="queued" simulated={["relayed", "settled"]} />
      <ul className="check-list">
        <li>
          <span className="ok">✓</span>
          <span>
            <strong>Signed offline</strong>: an EIP-712 voucher paying <span className="mono">{short(voucher.merchant)}</span>, valid until{" "}
            {new Date(voucher.validBefore * 1000).toLocaleString()}, signed by the throwaway rider key <span className="mono">{short(rider)}</span>.
          </span>
        </li>
        <li>
          <span className={offline.ok ? "ok" : "no"}>{offline.ok ? "✓" : "✕"}</span>
          <span>
            <strong>Stored / queued</strong>: merchant phone&apos;s offline check: {offline.ok ? `good voucher, ${fmt(offline.leftAfter)} tUSD8 left on the line.` : offline.reason}
          </span>
        </li>
        <li>
          <span className={digest === null ? "sim" : digestOk ? "ok" : "no"}>{digest === null ? "–" : digestOk ? "✓" : "✕"}</span>
          <span>
            <strong>Live vault agrees on the payload</strong>:{" "}
            {digest === null
              ? airplaneMode
                ? `Airplane Mode was active, so no RPC call was made to ${networkLabel}.`
                : `No vault is configured on ${networkLabel}, so this check was skipped.`
              : "error" in digest
                ? `couldn't reach the vault (${digest.error}).`
                : digestOk
                  ? `QAgentVault.voucherDigest() on ${networkLabel} returned the same digest the browser computed.`
                  : "the vault's digest differs: this app and the deployed vault disagree on the voucher format."}
            {vault && <> Vault <span className="mono">{short(vault)}</span>.</>}
          </span>
        </li>
        <li>
          <span className="sim">◌</span>
          <span>
            <strong>Relayed → settled (simulated)</strong>:{" "}
            {dryRun === null
              ? airplaneMode
                ? "skipped: Airplane Mode kept the network disconnected."
                : "skipped: no vault is configured on the selected network."
              : dryRun.answer === "LineNotOpen"
                ? "a dry run of redeem() with this exact payload reached the vault, which answered LineNotOpen. That is expected: this sample's line is only on this page. On a real line opened by the owner, the same payload settles."
                : `a dry run of redeem() answered: ${dryRun.answer}.`}
          </span>
        </li>
      </ul>
      <PayloadInspector voucher={voucher} open />
    </div>
  );
}
