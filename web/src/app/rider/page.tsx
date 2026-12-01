"use client";

import { encodeVoucher, qagentVaultAbi, signVoucher, type Voucher } from "@aevum-kit/aevum";
import { useEffect, useMemo, useState } from "react";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { useReadContract } from "wagmi";
import { QR } from "@/components/QR";
import { useOnline } from "@/components/useOnline";
import { short } from "@/lib/order";
import { fmt, store, toUnits, useVault } from "@/lib/qagent";

const KEY = "qagent:rider:key";
const ISSUED = "qagent:rider:issued";
const MERCHANTS = "qagent:rider:merchants";
/** Line ids per merchant, saved while online so the rider can still sign offline. */
const LINES = "qagent:rider:lines";

export default function RiderPage() {
  const { vault, chainId, net } = useVault();
  const online = useOnline();
  const [key, setKey] = useState<Hex | null>(null);
  const [merchant, setMerchant] = useState("");
  const [amount, setAmount] = useState("");
  const [issued, setIssued] = useState<Voucher[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [current, setCurrent] = useState<Voucher | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const k = store.get<string | null>(KEY, null);
    setKey(k && isHex(k) && k.length === 66 ? (k as Hex) : null);
    setIssued(store.get<Voucher[]>(ISSUED, []));
    const r = store.get<string[]>(MERCHANTS, []);
    setRecent(r);
    if (r[0]) setMerchant(r[0]);
  }, []);

  const account = useMemo(() => (key ? privateKeyToAccount(key) : null), [key]);

  // Online only: show how much is left on this merchant's line. Offline, the rider signs anyway;
  // the merchant's phone is the one that refuses an overdraw.
  const line = useReadContract({
    address: vault,
    abi: qagentVaultAbi,
    functionName: "lines",
    args: isAddress(merchant) ? [getAddress(merchant)] : undefined,
    chainId,
    query: { enabled: Boolean(vault && isAddress(merchant) && online) },
  });
  const l = line.data as readonly [Address, bigint, bigint, bigint, bigint, boolean] | undefined;
  const lineForMe = l && l[2] > 0n && account && l[0].toLowerCase() === account.address.toLowerCase();
  const [savedLines, setSavedLines] = useState<Record<string, number>>({});
  useEffect(() => setSavedLines(store.get<Record<string, number>>(LINES, {})), []);
  // Remember this merchant's line id whenever we can see it online.
  useEffect(() => {
    if (!lineForMe || !l || !isAddress(merchant)) return;
    const key = getAddress(merchant).toLowerCase();
    const id = Number(l[4]);
    if (savedLines[key] === id) return;
    const next = { ...savedLines, [key]: id };
    store.set(LINES, next);
    setSavedLines(next);
  }, [lineForMe, l, merchant, savedLines]);
  const lineId = isAddress(merchant) ? savedLines[getAddress(merchant).toLowerCase()] : undefined;

  function createKey() {
    const k = generatePrivateKey();
    store.set(KEY, k);
    setKey(k);
  }

  async function sign() {
    if (!account || !vault) return;
    setError(null);
    try {
      if (!lineId) throw new Error("Go online once with this merchant entered, so this phone can save their line.");
      const v = await signVoucher(account, { chainId, vault, merchant: getAddress(merchant), amount: toUnits(amount), lineId });
      const list = [v, ...issued].slice(0, 50);
      store.set(ISSUED, list);
      setIssued(list);
      const r = [getAddress(merchant), ...recent.filter((m) => m.toLowerCase() !== merchant.toLowerCase())].slice(0, 5);
      store.set(MERCHANTS, r);
      setRecent(r);
      setCurrent(v);
      setAmount("");
      setCopied(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const code = current ? encodeVoucher(current) : "";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Rider · works offline</p>
          <h1>Pay with a voucher</h1>
          <p className="lede">
            Sign a voucher on this phone, no signal needed. The merchant scans it, checks it on their phone, and gets paid from money the
            business has already set aside.
          </p>
        </div>
        <span className={online ? "online-pill" : "offline-pill"}>{online ? "Online" : "Offline: signing still works"}</span>
      </div>

      {!vault && <p className="err">No vault configured on {net.label}.</p>}

      {current ? (
        <div className="card" style={{ maxWidth: 480, margin: "0 auto", width: "100%" }}>
          <p className="eyebrow" style={{ textAlign: "center" }}>Show this to the merchant</p>
          <div className="big-amount">{fmt(current.amount)} tUSD8</div>
          <p className="faint" style={{ textAlign: "center", marginBottom: 14 }}>
            to {short(current.merchant)}
          </p>
          <QR value={code} label={`Voucher for ${fmt(current.amount)} tUSD8`} />
          <div className="row" style={{ justifyContent: "center", marginTop: 16, gap: 10 }}>
            <button
              type="button"
              className="btn secondary small"
              onClick={() => navigator.clipboard.writeText(code).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy code"}
            </button>
            {typeof navigator !== "undefined" && "share" in navigator && (
              <button type="button" className="btn secondary small" onClick={() => navigator.share({ text: code }).catch(() => undefined)}>
                Share
              </button>
            )}
            <button type="button" className="btn small" onClick={() => setCurrent(null)}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <div className="grid-2">
          <div className="card">
            <h2>New voucher</h2>
            {!account ? (
              <>
                <p className="sub">This phone needs a voucher key first. It never leaves the phone.</p>
                <button type="button" className="btn" onClick={createKey}>
                  Create voucher key
                </button>
              </>
            ) : (
              <div className="form">
                <label>
                  Merchant
                  <input className="field" value={merchant} onChange={(e) => setMerchant(e.target.value.trim())} placeholder="0x… merchant address" list="merchants" />
                  <datalist id="merchants">
                    {recent.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </label>
                <label>
                  Amount (tUSD8)
                  <input className="field" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" />
                </label>
                {isAddress(merchant) && !lineId && (
                  <p className="err">
                    {online
                      ? "No line for this phone's key at this merchant yet."
                      : "This phone hasn't saved this merchant's line. Go online once with the merchant entered."}
                  </p>
                )}
                {online && isAddress(merchant) && l && (
                  <p className={lineForMe ? "faint" : "err"}>
                    {lineForMe
                      ? `Left on this merchant's line: ${fmt(l[2] - l[3])} tUSD8, until ${new Date(Number(l[1]) * 1000).toLocaleDateString()}.`
                      : "This merchant has no line for your voucher key. Their phone will refuse the voucher."}
                  </p>
                )}
                <button
                  type="button"
                  className="btn big"
                  disabled={!vault || !isAddress(merchant) || !lineId || !(Number(amount) > 0)}
                  onClick={sign}
                >
                  Sign voucher
                </button>
                {error && <p className="err">{error}</p>}
              </div>
            )}
          </div>

          <div className="stack">
            {account && (
              <div className="card">
                <h2>This phone&apos;s voucher key</h2>
                <p className="sub">Give this address to the business owner. They open a line for each merchant with it.</p>
                <code style={{ overflowWrap: "anywhere" }}>{account.address}</code>
                <div style={{ marginTop: 10 }}>
                  <button type="button" className="btn small secondary" onClick={() => navigator.clipboard.writeText(account.address)}>
                    Copy address
                  </button>
                </div>
                <p className="faint" style={{ marginTop: 10 }}>
                  Test networks only. Anyone holding this phone can sign vouchers up to the lines opened for this key, so lines should stay
                  small.
                </p>
              </div>
            )}
            <div className="card">
              <h2>Issued on this phone</h2>
              {issued.length === 0 ? (
                <p className="faint">None yet.</p>
              ) : (
                <ul className="feed">
                  {issued.slice(0, 10).map((v) => (
                    <li key={v.voucherId} style={{ gridTemplateColumns: "90px minmax(0,1fr) auto" }}>
                      <span className="when">{new Date(v.issuedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                      <span className="mono">{short(v.merchant)}</span>
                      <button type="button" className="btn small ghost" onClick={() => setCurrent(v)}>
                        {fmt(v.amount)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
