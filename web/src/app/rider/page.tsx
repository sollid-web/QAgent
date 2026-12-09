"use client";

import { ErrorNote } from "@/components/ErrorNote";
import {
  createPasskeyRider,
  encodeVoucher,
  passkeyPublicKey,
  signVoucherWithPasskey,
  type PasskeyRider,
  isSealedKey,
  pinProblem,
  qagentVaultAbi,
  sealKey,
  signVoucher,
  unsealKey,
  WrongPinError,
  type SealedKey,
  type Voucher,
} from "@aevum-kit/aevum";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { useReadContract } from "wagmi";
import { Lifecycle } from "@/components/Lifecycle";
import { PayloadInspector } from "@/components/PayloadInspector";
import { QR } from "@/components/QR";
import { Scanner } from "@/components/Scanner";
import { toast } from "@/components/Toasts";
import { useOnline } from "@/components/useOnline";
import { short } from "@/lib/order";
import { fmt, store, toUnits, useVault } from "@/lib/qagent";

/** Before PINs, the key was stored here in the clear. Migrated to SEALED, then removed. */
const LEGACY_KEY = "qagent:rider:key";
/** The voucher key, encrypted with the rider's PIN. */
const SEALED = "qagent:rider:sealed";
/** Lock again after this long without signing. */
const AUTO_LOCK_MS = 10 * 60_000;
const ISSUED = "qagent:rider:issued";
const MERCHANTS = "qagent:rider:merchants";
/** Line ids per merchant, saved while online so the rider can still sign offline. */
// v2 also keeps each line's end: a voucher is valid until then (its validBefore). The v1 entries
// (line id only) are ignored, so the phone saves the line again the next time it's online.
const LINES = "qagent:rider:lines:v2";
type SavedLine = { id: number; expiresAt: number };
/** The rider's passkey: only its id and public key. The private key never leaves the phone's chip. */
const PASSKEY = "qagent:rider:passkey";

const passkeysSupported = () => typeof window !== "undefined" && "PublicKeyCredential" in window && window.isSecureContext;

export default function RiderPage() {
  const { vault, chainId, net } = useVault();
  const online = useOnline();
  /** The decrypted key: in memory only, while unlocked. */
  const [key, setKey] = useState<Hex | null>(null);
  const [sealed, setSealed] = useState<SealedKey | null>(null);
  const [legacy, setLegacy] = useState<Hex | null>(null);
  const [passkey, setPasskey] = useState<PasskeyRider | null>(null);
  const [usePin, setUsePin] = useState(false);
  const [canPasskey, setCanPasskey] = useState(false);
  const [merchant, setMerchant] = useState("");
  const [amount, setAmount] = useState("");
  const [issued, setIssued] = useState<Voucher[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [current, setCurrent] = useState<Voucher | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setPasskey(store.get<PasskeyRider | null>(PASSKEY, null));
    setCanPasskey(passkeysSupported());
    const s = store.get<unknown>(SEALED, null);
    setSealed(isSealedKey(s) ? s : null);
    const k = store.get<string | null>(LEGACY_KEY, null);
    setLegacy(k && isHex(k) && k.length === 66 ? (k as Hex) : null);
    setIssued(store.get<Voucher[]>(ISSUED, []));
    const r = store.get<string[]>(MERCHANTS, []);
    setRecent(r);
    if (r[0]) setMerchant(r[0]);
  }, []);

  const account = useMemo(() => (key ? privateKeyToAccount(key) : null), [key]);
  const myAddress = passkey?.address ?? account?.address ?? sealed?.address ?? (legacy ? privateKeyToAccount(legacy).address : undefined);

  // Lock again after a while without signing.
  const lockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touch = useCallback(() => {
    if (lockTimer.current) clearTimeout(lockTimer.current);
    lockTimer.current = setTimeout(() => setKey(null), AUTO_LOCK_MS);
  }, []);
  useEffect(() => {
    if (key) touch();
    return () => {
      if (lockTimer.current) clearTimeout(lockTimer.current);
    };
  }, [key, touch]);

  const [making, setMaking] = useState(false);
  const [scanMerchant, setScanMerchant] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  async function makePasskey() {
    setError(null);
    setMaking(true);
    try {
      const p = await createPasskeyRider("QAgent rider");
      store.set(PASSKEY, p);
      try {
        localStorage.removeItem(LINES);
      } catch {
        /* ignore */
      }
      setSavedLines({});
      setPasskey(p);
      setKey(null);
    } catch (e) {
      setError(friendly(e));
    } finally {
      setMaking(false);
    }
  }

  async function protect(pin: string) {
    const pk = legacy ?? generatePrivateKey();
    const s = await sealKey(pk, pin);
    store.set(SEALED, s);
    try {
      localStorage.removeItem(LEGACY_KEY);
    } catch {
      /* ignore */
    }
    setSealed(s);
    setLegacy(null);
    setKey(pk);
  }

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
  const lineForMe = l && l[2] > 0n && myAddress && l[0].toLowerCase() === myAddress.toLowerCase();
  const [savedLines, setSavedLines] = useState<Record<string, SavedLine>>({});
  useEffect(() => setSavedLines(store.get<Record<string, SavedLine>>(LINES, {})), []);
  // Remember this merchant's line (id and end) whenever we can see it online. Topping a line up
  // can push its end later, so a changed end is saved too.
  useEffect(() => {
    if (!lineForMe || !l || !isAddress(merchant)) return;
    const key = getAddress(merchant).toLowerCase();
    const saved = { id: Number(l[4]), expiresAt: Number(l[1]) };
    if (savedLines[key]?.id === saved.id && savedLines[key]?.expiresAt === saved.expiresAt) return;
    const next = { ...savedLines, [key]: saved };
    store.set(LINES, next);
    setSavedLines(next);
  }, [lineForMe, l, merchant, savedLines]);
  const savedLine = isAddress(merchant) ? savedLines[getAddress(merchant).toLowerCase()] : undefined;
  const lineId = savedLine?.id;

  const [signing, setSigning] = useState(false);
  async function sign() {
    if ((!account && !passkey) || !vault) return;
    setError(null);
    setSigning(true);
    try {
      if (!savedLine) throw new Error("Go online once with this merchant entered, so this phone can save their line.");
      const args = { chainId, vault, merchant: getAddress(merchant), amount: toUnits(amount), lineId: savedLine.id, validBefore: savedLine.expiresAt };
      const v = passkey ? await signVoucherWithPasskey(passkey, args) : await signVoucher(account!, args);
      const list = [v, ...issued].slice(0, 50);
      store.set(ISSUED, list);
      setIssued(list);
      const r = [getAddress(merchant), ...recent.filter((m) => m.toLowerCase() !== merchant.toLowerCase())].slice(0, 5);
      store.set(MERCHANTS, r);
      setRecent(r);
      setCurrent(v);
      toast({ tone: "good", title: `Signed ${fmt(v.amount)} tUSD8`, detail: online ? "Show the code to the merchant" : "No signal needed: show the code to the merchant" });
      setAmount("");
      setCopied(false);
      if (!passkey) touch();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setSigning(false);
    }
  }

  const code = current ? encodeVoucher(current) : "";
  // Online, the rider can see when the merchant's phone has redeemed it.
  const settled = useReadContract({
    address: vault,
    abi: qagentVaultAbi,
    functionName: "voucherUsed",
    args: current ? [current.merchant, current.voucherId] : undefined,
    chainId,
    query: { enabled: Boolean(vault && current && online), refetchInterval: 10_000 },
  });
  const nowS = Math.floor(Date.now() / 1000);
  const currentStage = settled.data ? "settled" : current && nowS >= current.validBefore ? "expired" : "signed";

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Rider · works offline</p>
          <h1>{current ? "Show this to the merchant" : "Pay with a voucher"}</h1>
          <p className="lede" hidden={Boolean(current || passkey || account)}>
            Sign a voucher on this phone, no signal needed. The merchant scans it, checks it on their phone, and gets paid from money the
            business has already set aside.
          </p>
        </div>
        <span className={online ? "online-pill" : "offline-pill"}>{online ? "Online" : "Offline: signing still works"}</span>
      </div>

      {!vault && <ErrorNote error={`This app has no vault on ${net.label}. Switch to Aevum Testnet with the network picker at the top.`} />}

      {current ? (
        <div className="card" style={{ maxWidth: 480, margin: "0 auto", width: "100%" }}>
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
          <Link className="btn ghost small block" style={{ marginTop: 12 }} href={`/merchant#v=${code}`}>
            Only one phone? Open it in Get paid →
          </Link>
          <div style={{ marginTop: 16 }}>
            <Lifecycle
              status={currentStage}
              reason={
                currentStage === "signed"
                  ? `Valid until ${new Date(current.validBefore * 1000).toLocaleString()}. The merchant's phone stores it and relays it when online.`
                  : currentStage === "settled"
                    ? "The merchant redeemed it: the vault paid them."
                    : "Its time window closed before anyone redeemed it."
              }
            />
          </div>
          <PayloadInspector voucher={current} />
        </div>
      ) : (
        <div className="grid-2">
          <div className="card">
            <h2>New voucher</h2>
            {!account && !passkey && !usePin && !legacy ? (
              <div className="form">
                <p className="sub">
                  {sealed
                    ? "This phone has a PIN key. You can switch to a passkey: a new key kept in the phone's secure chip, unlocked by your fingerprint."
                    : "Make this phone's voucher key. It's a passkey: created inside the phone's secure chip, it never leaves it, and every voucher needs your fingerprint, face or screen lock. Works with no signal."}
                </p>
                {canPasskey ? (
                  <button type="button" className="btn big" disabled={making} onClick={makePasskey}>
                    {making ? "Waiting for your fingerprint…" : sealed ? "Switch to a passkey" : "Create passkey"}
                  </button>
                ) : (
                  <p className="faint">This browser can&apos;t make passkeys. Use a PIN instead.</p>
                )}
                <ErrorNote error={error} />
                <button type="button" className="btn ghost small" onClick={() => setUsePin(true)}>
                  {sealed ? "Unlock my PIN key instead" : "Use a PIN instead"}
                </button>
              </div>
            ) : !account && !passkey ? (
              <KeyGate
                mode={sealed ? "unlock" : legacy ? "protect" : "create"}
                onPin={async (pin) => {
                  if (sealed) setKey(await unsealKey(sealed, pin));
                  else await protect(pin);
                }}
                onForget={
                  sealed
                    ? () => {
                        try {
                          localStorage.removeItem(SEALED);
                          localStorage.removeItem(LINES);
                        } catch {
                          /* ignore */
                        }
                        setSealed(null);
                        setKey(null);
                        setSavedLines({});
                      }
                    : undefined
                }
              />
            ) : (
              <div className="form">
                {scanMerchant ? (
                  <Scanner
                    onResult={(text) => {
                      setScanMerchant(false);
                      const a = text.trim().replace(/^ethereum:/i, "").split(/[@?]/)[0];
                      if (isAddress(a)) {
                        setMerchant(getAddress(a));
                        setScanError(null);
                      } else setScanError("That isn't a merchant's code. Ask them to open Get paid → Show my code.");
                    }}
                    onClose={() => setScanMerchant(false)}
                  />
                ) : (
                  <button type="button" className="btn secondary" onClick={() => setScanMerchant(true)}>
                    {isAddress(merchant) ? `Paying ${short(merchant)} · scan another` : "Scan the merchant's code"}
                  </button>
                )}
                <ErrorNote error={scanError} />
                <details className="more" open={!isAddress(merchant) && recent.length > 0}>
                  <summary>{recent.length ? "Or pick a merchant you've paid, or type the address" : "Or type the merchant's address"}</summary>
                  <div className="form" style={{ marginTop: 10 }}>
                    {recent.length > 0 && (
                      <div className="chips">
                        {recent.slice(0, 4).map((m) => (
                          <button key={m} type="button" aria-pressed={merchant.toLowerCase() === m.toLowerCase()} onClick={() => setMerchant(m)}>
                            {short(m)}
                          </button>
                        ))}
                      </div>
                    )}
                    <input
                      className="field"
                      value={merchant}
                      onChange={(e) => setMerchant(e.target.value.trim())}
                      placeholder="0x… merchant address"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                </details>
                <label>
                  Amount (tUSD8)
                  <input className="field amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" />
                </label>
                <div className="chips" role="group" aria-label="Quick amounts">
                  {["0.10", "0.20", "0.50", "1.00"].map((a) => (
                    <button key={a} type="button" aria-pressed={amount === a} onClick={() => setAmount(a)}>
                      {a}
                    </button>
                  ))}
                </div>
                {isAddress(merchant) && !lineId && !(online && l) && (
                  <p className="err">
                    {online
                      ? "No line for this phone's key at this merchant yet. Send the business your key (Copy key below) and ask them to open one."
                      : "This phone hasn't saved this merchant's line. Go online once with the merchant entered."}
                  </p>
                )}
                {online && isAddress(merchant) && l && (
                  <p className={lineForMe ? "faint" : "err"}>
                    {lineForMe
                      ? `Left on this merchant's line: ${fmt(l[2] - l[3])} tUSD8, until ${new Date(Number(l[1]) * 1000).toLocaleDateString()}.`
                      : l[2] > 0n
                        ? `This merchant's line belongs to another voucher key (${short(l[0])}), not this phone's (${myAddress ? short(myAddress) : "…"}). Each phone has its own key: use the phone the line was opened for, or ask the business to open a line for this one (copy its key below).`
                        : "This merchant has no credit line yet. The business opens one for your voucher key (copy it below)."}
                  </p>
                )}
                <button
                  type="button"
                  className="btn big"
                  disabled={signing || !vault || !isAddress(merchant) || !lineId || !(Number(amount) > 0)}
                  onClick={sign}
                >
                  {signing ? (passkey ? "Waiting for your fingerprint…" : "Signing…") : passkey ? "Sign with fingerprint" : "Sign voucher"}
                </button>
                <ErrorNote error={error} />
                {!passkey && (
                  <button type="button" className="btn ghost small" onClick={() => setKey(null)}>
                    Lock
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="stack">
            {passkey ? (
              <details className="card keycard">
                <summary>
                  <span className="status-pill good">Passkey active</span>
                  <span className="faint">{short(passkey.address)} ▾</span>
                </summary>
                <p className="sub" style={{ marginTop: 12 }}>Give this key to the business owner; they register it and open a line for each merchant.</p>
                <code style={{ overflowWrap: "anywhere", fontSize: 12 }}>{passkeyPublicKey(passkey)}</code>
                <div className="row" style={{ marginTop: 10, gap: 10 }}>
                  <button type="button" className="btn small secondary" onClick={() => navigator.clipboard.writeText(passkeyPublicKey(passkey))}>
                    Copy key
                  </button>
                </div>
                <p className="faint" style={{ marginTop: 10 }}>
                  Voucher address {short(passkey.address)}. The private key is inside this phone&apos;s secure chip and can&apos;t be copied, even by
                  this app; each voucher needs your fingerprint, face or screen lock. Test networks only.
                </p>
              </details>
            ) : (
              myAddress && (
                <div className="card">
                  <h2>This phone&apos;s voucher key</h2>
                  <p className="sub">Give this address to the business owner. They open a line for each merchant with it.</p>
                  <code style={{ overflowWrap: "anywhere" }}>{myAddress}</code>
                  <div style={{ marginTop: 10 }}>
                    <button type="button" className="btn small secondary" onClick={() => navigator.clipboard.writeText(myAddress)}>
                      Copy address
                    </button>
                  </div>
                  <p className="faint" style={{ marginTop: 10 }}>
                    {sealed
                      ? "The key is encrypted with your PIN on this phone and locks after 10 minutes without signing. "
                      : "This key isn't protected by a PIN yet. "}
                    Test networks only. Lines should stay small: a phone that&apos;s lost unlocked, or a weak PIN, puts at most the lines for this key
                    at risk.
                  </p>
                </div>
              )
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

/** Plain words for passkey errors (cancelled prompts, no screen lock). */
function friendly(e: unknown): string {
  const all = `${(e as Error)?.message ?? ""} ${String((e as { cause?: unknown })?.cause ?? "")}`;
  if (/NotAllowed|cancel|timed out|denied/i.test(all)) return "Cancelled. Try again and confirm with your fingerprint, face or screen lock.";
  if (/InvalidState/i.test(all)) return "This phone already has that passkey.";
  if (/NotSupported|SecurityError/i.test(all)) return "This phone or browser can't use passkeys here. Use a PIN instead.";
  return (e as Error)?.message || "Something went wrong.";
}

/** Create, protect or unlock the voucher key with a PIN. Works offline. */
function KeyGate({
  mode,
  onPin,
  onForget,
}: {
  mode: "create" | "protect" | "unlock";
  onPin: (pin: string) => Promise<void>;
  onForget?: () => void;
}) {
  const [forgetting, setForgetting] = useState(false);
  const [pin, setPin] = useState("");
  const [show, setShow] = useState(false);
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fails, setFails] = useState(0);
  const [waitUntil, setWaitUntil] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (waitUntil <= Date.now()) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [waitUntil]);
  const waiting = Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000));
  const setting = mode !== "unlock";
  const problem = setting ? pinProblem(pin) : null;

  async function go() {
    setError(null);
    if (setting && pin !== again) return setError("The two PINs don't match.");
    setBusy(true);
    try {
      await onPin(pin);
    } catch (e) {
      if (e instanceof WrongPinError) {
        const n = fails + 1;
        setFails(n);
        if (n >= 5) setWaitUntil(Date.now() + 30_000 * 2 ** Math.min(n - 5, 5));
        setError(n >= 5 ? "Wrong PIN. Wait before trying again." : "Wrong PIN.");
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
      setPin("");
      setAgain("");
    }
  }

  return (
    <div className="form">
      <p className="sub">
        {mode === "create" && "Create this phone's voucher key and protect it with a PIN. The key never leaves the phone."}
        {mode === "protect" && "This phone's voucher key is stored without a PIN. Choose one to encrypt it."}
        {mode === "unlock" && "Enter your PIN to sign vouchers. Works with no connection."}
      </p>
      <label>
        {setting ? "Choose a PIN or passphrase" : "PIN"}
        <input
          className="field"
          type={show ? "text" : "password"}
          name="qagent-voucher-pin"
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !setting && pin && go()}
        />
      </label>
      {setting && (
        <label>
          Repeat it
          <input className="field" type={show ? "text" : "password"} name="qagent-voucher-pin-again" autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false} autoCapitalize="none" autoCorrect="off" value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
      )}
      <label className="faint" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show what I typed
      </label>
      {setting && pin && problem && <p className="faint">{problem}</p>}
      <button type="button" className="btn big" disabled={busy || !pin || Boolean(problem) || waiting > 0} onClick={go}>
        {busy ? "Working…" : waiting > 0 ? `Try again in ${waiting}s` : mode === "create" ? "Create voucher key" : mode === "protect" ? "Protect with PIN" : "Unlock"}
      </button>
      <ErrorNote error={error} />
      {setting && <p className="faint">Longer is safer. If you forget it, the business owner opens new lines for a new key.</p>}
      {onForget &&
        (forgetting ? (
          <div className="card info" style={{ padding: 14 }}>
            <p>
              Start over with a new key? This phone&apos;s current key is deleted and can&apos;t be recovered. Vouchers already given to
              merchants still count. The business owner has to approve the new key and open lines for it.
            </p>
            <div className="row" style={{ gap: 10, marginTop: 10 }}>
              <button type="button" className="btn small warn" onClick={onForget}>
                Delete key and start over
              </button>
              <button type="button" className="btn small ghost" onClick={() => setForgetting(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn small ghost" onClick={() => setForgetting(true)}>
            Forgot your PIN?
          </button>
        ))}
    </div>
  );
}
