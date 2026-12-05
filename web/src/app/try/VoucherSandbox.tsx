"use client";


import {
  checkVoucherOffline,
  encodeVoucher,
  ExtractError,
  invoiceRefHash,
  parseByRules,
  redFlags,
  payeeNameHash,
  qagentVaultAbi,
  redeemArgs,
  signVoucher,
  voucherDigest,
  spendableOffline,
  validate,
  type AcceptedVoucher,
  type CachedLine,
  type ExtractedInvoice,
  type OfflineCheck,
  type Voucher,
} from "@aevum-kit/aevum";
import Link from "next/link";
import { CheckIcon, CrossIcon, WarnIcon } from "@/components/Icons";
import { useEffect, useMemo, useState } from "react";
import { BaseError, ContractFunctionRevertedError, zeroAddress, type Address, type Hex } from "viem";
import { Lifecycle } from "@/components/Lifecycle";
import { PayloadInspector } from "@/components/PayloadInspector";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { usePublicClient } from "wagmi";
import { QR } from "@/components/QR";
import { agentUrl, demo, repoUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { fmt, toUnits, useVault } from "@/lib/qagent";


type Seen = { voucher: Voucher; check: OfflineCheck; label: string };

/** What the one-click sample found, step by step. */
type Sample = {
  voucher: Voucher;
  offline: OfflineCheck;
  /** null: no vault on this network, so the live checks were skipped. */
  digest: { local: Hex; onchain: Hex } | null | { error: string };
  dryRun: { answer: string } | null;
};

export function VoucherSandbox() {
  const { vault, chainId, net } = useVault();
  const client = usePublicClient({ chainId });
  const rider = useMemo(() => privateKeyToAccount(generatePrivateKey()), []);
  const merchant = useMemo(() => privateKeyToAccount(generatePrivateKey()).address, []);
  const now = Math.floor(Date.now() / 1000);
  const line: CachedLine = useMemo(
    () => ({
      chainId,
      vault: (vault ?? zeroAddress) as Address,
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
    const check = await checkVoucherOffline(voucher, line, accepted, Math.floor(Date.now() / 1000));
    setSeen({ voucher, check, label });
  }

  async function sign() {
    const v = await signVoucher(rider, { ...base, amount: toUnits(amount || "0"), lineId: 1 });
    setLast(v);
    await inspect(v, "The rider's voucher");
  }

  // ---- One-click judge sample: a real signature, real checks, and a dry run against the live vault. ----
  const [sample, setSample] = useState<Sample | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  async function loadSample() {
    setLoadingSample(true);
    try {
      // 1. Signed offline, by this page's throwaway rider key (made in your browser, never sent anywhere).
      const voucher = await signVoucher(rider, { ...base, amount: 1_250_000n, lineId: 1 });
      // 2. Stored / queued: the merchant phone's offline check, the same code the Merchant page runs.
      const offline = await checkVoucherOffline(voucher, line, [], Math.floor(Date.now() / 1000));
      let digest: Sample["digest"] = null;
      let dryRun: Sample["dryRun"] = null;
      if (vault && client) {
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
      setSample({ voucher, offline, digest, dryRun });
    } finally {
      setLoadingSample(false);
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
    <section className="card" style={{ marginTop: 20 }}>
      <h2>2. Pay a merchant with no signal</h2>
      <p className="sub">
        A business has set aside <strong>5.00 tUSD8</strong> for one fuel station, spendable only with vouchers from one rider&apos;s phone.
        Both phones below are offline. The signatures and the merchant&apos;s checks are the real ones the app uses; only the credit line is
        simulated here. In the live app, the line&apos;s money is reserved in the vault, so a voucher the merchant accepts is guaranteed to be
        paid when anyone submits it.
      </p>
      <div className="stack" style={{ gap: 12, marginBottom: 20 }}>
        <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="btn big" disabled={loadingSample} onClick={loadSample}>
            {loadingSample ? "Signing and checking…" : "Load Sample Offline Authorization"}
          </button>
          <span className="faint">No wallet, no faucet, no gas: everything runs in your browser and as read-only calls.</span>
        </div>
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
              <button key={a.label} type="button" className="btn small ghost" disabled={!last} onClick={a.run}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
        <div className="stack" style={{ gap: 12 }}>
          <h3 style={{ margin: 0 }}>Fuel station&apos;s phone · offline</h3>
          <dl className="kv">
            <dt>Line</dt>
            <dd>#1 · 5.00 tUSD8</dd>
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
        </div>
      </div>
    </section>
  );
}

/** The sample's four steps, with what is real and what is simulated spelled out. */
function SampleResult({ sample, rider, vault, networkLabel }: { sample: Sample; rider: Address; vault: Address | undefined; networkLabel: string }) {
  const { voucher, offline, digest, dryRun } = sample;
  const digestOk = digest && "local" in digest && digest.local === digest.onchain;
  return (
    <div className="card stack" style={{ gap: 14, background: "var(--bg)" }}>
      <div className="sim-banner">
        <strong>SIMULATION</strong> · A throwaway rider key made in this browser signed a {fmt(voucher.amount)} tUSD8 voucher on a credit line that
        exists only on this page. The signature and checks are real; relaying and settlement are a read-only dry run. Zero cost, no key
        leaves your browser, nothing is sent on-chain.
      </div>
      <Lifecycle status="settled" simulated={["relayed", "settled"]} />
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
              ? `no vault configured on ${networkLabel}, so this check was skipped.`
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
              ? "skipped: no vault on this network."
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
