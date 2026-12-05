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
  signVoucher,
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
import { getAddress, zeroAddress, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { usePublicClient } from "wagmi";
import { QR } from "@/components/QR";
import { agentUrl, demo, repoUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { fmt, toUnits, useVault } from "@/lib/qagent";


type Seen = { voucher: Voucher; check: OfflineCheck; label: string };

export function VoucherSandbox() {
  const { vault, chainId } = useVault();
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

  const base = { chainId, vault: line.vault, merchant };

  async function inspect(voucher: Voucher, label: string) {
    const check = await checkVoucherOffline(voucher, line, accepted, Math.floor(Date.now() / 1000));
    setSeen({ voucher, check, label });
  }

  async function sign() {
    const v = await signVoucher(rider, { ...base, amount: toUnits(amount || "0"), lineId: 1 });
    setLast(v);
    await inspect(v, "The rider's voucher");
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
              {seen.check.ok && (
                <button
                  type="button"
                  className="btn"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    setAccepted([{ voucher: seen.voucher, acceptedAt: Math.floor(Date.now() / 1000), status: "pending" }, ...accepted]);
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
