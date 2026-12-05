"use client";

import {
  checkVoucherOffline,
  decodeVoucher,
  encodeVoucher,
  qagentVaultAbi,
  REDEEM_MARGIN_SECONDS,
  spendableOffline,
  txUrl,
  VoucherFormatError,
  type AcceptedVoucher,
  type CachedLine,
  type OfflineCheck,
  type Voucher,
} from "@aevum-kit/aevum";
import { useCallback, useEffect, useRef, useState } from "react";
import { QR } from "@/components/QR";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { TxLink } from "@/components/TxSheet";
import { toast } from "@/components/Toasts";
import { useAccount, usePublicClient } from "wagmi";
import { Scanner } from "@/components/Scanner";
import { useOnline } from "@/components/useOnline";
import { short } from "@/lib/order";
import { ago, fmt, store, useVault } from "@/lib/qagent";
import { demo } from "@/lib/env";

const ME = "qagent:merchant:address";
const lineKey = (chainId: number, vault: string) => `qagent:merchant:line:${chainId}:${vault.toLowerCase()}`;
const acceptedKey = (chainId: number, vault: string) => `qagent:merchant:accepted:${chainId}:${vault.toLowerCase()}`;

export default function MerchantPage() {
  const { vault, chainId, net } = useVault();
  const online = useOnline();
  const client = usePublicClient({ chainId });
  const { address: wallet } = useAccount();

  const [me, setMe] = useState("");
  const [line, setLine] = useState<CachedLine | undefined>();
  const [accepted, setAccepted] = useState<AcceptedVoucher[]>([]);
  const [scanning, setScanning] = useState(false);
  const [paste, setPaste] = useState("");
  const [candidate, setCandidate] = useState<{ voucher: Voucher; check: OfflineCheck } | null>(null);
  const [badCode, setBadCode] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);

  // Load what this phone remembers.
  useEffect(() => {
    const saved = store.get<string>(ME, "");
    setMe(saved);
    if (vault) {
      setLine(store.get<CachedLine | undefined>(lineKey(chainId, vault), undefined));
      setAccepted(store.get<AcceptedVoucher[]>(acceptedKey(chainId, vault), []));
    }
  }, [vault, chainId]);

  useEffect(() => {
    if (!me && wallet) setMe(wallet);
  }, [wallet, me]);

  // A demo merchant that already has a line, so a first visit can see a live line straight away.
  useEffect(() => {
    if (!store.get<string>(ME, "") && !wallet && demo.merchant && net.key === "aevum") setMe((m) => m || demo.merchant!);
  }, [wallet, net.key]);

  const saveAccepted = (list: AcceptedVoucher[]) => {
    setAccepted(list);
    if (vault) store.set(acceptedKey(chainId, vault), list);
  };

  const sync = useCallback(async () => {
    if (!client || !vault || !isAddress(me)) return;
    setSyncing(true);
    setSyncError(null);
    try {
      const merchant = getAddress(me);
      const [issuer, expiresAt, limit, redeemed, id] = (await client.readContract({
        address: vault,
        abi: qagentVaultAbi,
        functionName: "lines",
        args: [merchant],
      })) as readonly [Address, bigint, bigint, bigint, bigint, boolean];
      store.set(ME, merchant);
      if (limit === 0n) {
        setLine(undefined);
        store.set(lineKey(chainId, vault), undefined);
        setSyncError("No credit line for this address yet. Ask the business to open one.");
        return;
      }
      // A passkey rider: save its public key too, so the phone can check vouchers offline.
      // (Vaults before v3 have no passkeys: treat as none.)
      const [px, py] = (await client
        .readContract({ address: vault, abi: qagentVaultAbi, functionName: "passkeys", args: [issuer] })
        .catch(() => ["0x0", "0x0"])) as readonly [Hex, Hex];
      const l: CachedLine = {
        chainId,
        vault,
        merchant,
        issuer,
        ...(BigInt(px) !== 0n ? { passkey: { x: px, y: py } } : {}),
        lineId: Number(id),
        limit,
        redeemed,
        expiresAt: Number(expiresAt),
        fetchedAt: Math.floor(Date.now() / 1000),
      };
      setLine(l);
      store.set(lineKey(chainId, vault), l);

      // Settle our own list against the chain: anything the vault already paid is done.
      const pending = store.get<AcceptedVoucher[]>(acceptedKey(chainId, vault), []);
      const used = await Promise.all(
        pending.map((a) =>
          a.status === "pending"
            ? client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "voucherUsed", args: [merchant, a.voucher.voucherId] })
            : Promise.resolve(a.status === "redeemed"),
        ),
      );
      saveAccepted(pending.map((a, i) => (a.status === "pending" && used[i] ? { ...a, status: "redeemed" } : a)));
    } catch (e) {
      setSyncError(`Couldn't reach the network: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      setSyncing(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, vault, me, chainId]);

  // Refresh the line whenever we're online.
  useEffect(() => {
    if (online && isAddress(me) && vault) sync();
  }, [online, me, vault, sync]);

  const inspect = useCallback(
    async (text: string) => {
      setScanning(false);
      setBadCode(null);
      try {
        const voucher = decodeVoucher(text);
        const check = await checkVoucherOffline(voucher, line, accepted, Math.floor(Date.now() / 1000));
        setCandidate({ voucher, check });
        try {
          navigator.vibrate?.(check.ok ? 60 : [90, 60, 90]);
        } catch {
          /* not supported */
        }
      } catch (e) {
        setBadCode(e instanceof VoucherFormatError ? e.message : "Couldn't read that code.");
      }
    },
    [line, accepted],
  );

  // One-phone demo: the rider page hands a voucher over in the URL (#v=qav1.…). It never leaves the phone.
  const [handed, setHanded] = useState<string | null>(null);
  useEffect(() => {
    const m = window.location.hash.match(/^#v=(qav1\.[A-Za-z0-9_-]+)$/);
    if (!m) return;
    history.replaceState(null, "", window.location.pathname);
    try {
      const v = decodeVoucher(m[1]);
      setMe(v.merchant);
      setHanded(m[1]);
    } catch {
      setBadCode("Couldn't read that voucher.");
    }
  }, []);
  useEffect(() => {
    if (!handed || !line) return;
    try {
      if (decodeVoucher(handed).merchant.toLowerCase() !== line.merchant.toLowerCase()) return;
    } catch {
      return;
    }
    setHanded(null);
    inspect(handed);
  }, [handed, line, inspect]);

  function accept() {
    if (!candidate?.check.ok) return;
    saveAccepted([{ voucher: candidate.voucher, acceptedAt: Math.floor(Date.now() / 1000), status: "pending" }, ...accepted]);
    toast({
      tone: "good",
      title: `Accepted ${fmt(candidate.voucher.amount)} tUSD8`,
      detail: online ? "Redeeming now" : "It redeems by itself when you're back online",
    });
    setCandidate(null);
    setPaste("");
  }

  async function redeemAll() {
    setRedeeming(true);
    let list = [...accepted];
    for (let i = 0; i < list.length; i++) {
      if (list[i].status !== "pending") continue;
      try {
        const res = await fetch("/api/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: encodeVoucher(list[i].voucher) }),
        });
        const body = (await res.json()) as { hash?: `0x${string}`; error?: string; already?: boolean };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        if (body.hash && client) await client.waitForTransactionReceipt({ hash: body.hash });
        list[i] = { ...list[i], status: "redeemed", txHash: body.hash, error: undefined };
        toast({ tone: "good", title: `Paid: ${fmt(list[i].voucher.amount)} tUSD8 is in your wallet`, detail: `Settled on ${net.label}`, tx: body.hash });
      } catch (e) {
        list[i] = { ...list[i], error: (e as Error).message };
      }
      list = [...list];
      saveAccepted(list);
    }
    setRedeeming(false);
    sync();
  }

  // Back online with vouchers waiting: redeem them without being asked.
  const autoTried = useRef(false);
  useEffect(() => {
    if (!online) {
      autoTried.current = false;
      return;
    }
    if (autoTried.current || redeeming || !accepted.some((a) => a.status === "pending" && !a.error)) return;
    autoTried.current = true;
    redeemAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, accepted]);
  const [showCode, setShowCode] = useState(false);

  const now = Math.floor(Date.now() / 1000);
  const left = line ? spendableOffline(line, accepted) : 0n;
  const pending = accepted.filter((a) => a.status === "pending");
  const pendingTotal = pending.reduce((s, a) => s + a.voucher.amount, 0n);
  const redeemBy = line ? line.expiresAt - REDEEM_MARGIN_SECONDS : 0;

  const lineCard = (
    <div className="card">
      {!line && <p className="step-label">Step 1 · while online</p>}
      <h2>{line ? "Your credit line" : "Save your credit line"}</h2>
      {!line && (
        <p className="sub">Enter your merchant address once. This phone keeps a copy of your line, so it can check vouchers with no signal.</p>
      )}
      <div className="form">
        <label>
          Your merchant address
          <input className="field" value={me} onChange={(e) => setMe(e.target.value.trim())} placeholder="0x…" autoComplete="off" spellCheck={false} />
        </label>
        <button type="button" className={`btn ${line ? "secondary" : "big"}`} disabled={!online || !isAddress(me) || syncing || !vault} onClick={sync}>
          {syncing ? "Saving…" : !online ? "Go online to save the line" : line ? "Refresh line" : "Save line to this phone"}
        </button>
        {syncError && <p className="err">{syncError}</p>}
      </div>
      {line && (
        <details className="more" style={{ marginTop: 14 }}>
          <summary>Line details</summary>
          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Line limit</dt>
            <dd>{fmt(line.limit)} tUSD8</dd>
            <dt>Already paid out</dt>
            <dd>{fmt(line.redeemed)} tUSD8</dd>
            <dt>Waiting to redeem</dt>
            <dd>{fmt(pendingTotal)} tUSD8</dd>
            <dt>Vouchers from</dt>
            <dd>
              {short(line.issuer)}
              {line.passkey ? " · passkey" : ""}
            </dd>
            <dt>Redeem before</dt>
            <dd style={redeemBy < now ? { color: "var(--bad)" } : undefined}>{new Date(redeemBy * 1000).toLocaleString()}</dd>
            <dt>Saved</dt>
            <dd>{ago(line.fetchedAt)}</dd>
          </dl>
        </details>
      )}
      {isAddress(me) && (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="btn ghost small" onClick={() => setShowCode((v) => !v)}>
            {showCode ? "Hide my code" : "Show my code to riders"}
          </button>
          {showCode && (
            <div style={{ marginTop: 12 }}>
              <QR value={getAddress(me)} label="Merchant address" />
              <p className="faint" style={{ textAlign: "center", marginTop: 8 }}>
                Riders scan this to pay you. Works offline.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Merchant · works offline</p>
          <h1>Accept a voucher</h1>
          <p className="lede" hidden={Boolean(line)}>
            Scan the rider&apos;s voucher. This phone checks it with no connection, against the credit line it saved the last time it was
            online. The money is already set aside for you.
          </p>
        </div>
        <span className={online ? "online-pill" : "offline-pill"}>{online ? "Online" : "Offline: checking still works"}</span>
      </div>

      {!vault && <p className="err">No vault configured on {net.label}.</p>}

      <div className="grid-2">
        <div className="stack">
          {!line && lineCard}
          <div className="card">
            {candidate ? (
              <Verdict candidate={candidate} onAccept={accept} onCancel={() => setCandidate(null)} />
            ) : (
              <>
                {line ? (
                  <div className="balance">
                    <span>Safe to accept now</span>
                    <strong className="num">{fmt(left)} tUSD8</strong>
                    <span className="faint">
                      Line #{line.lineId}
                      {line.passkey ? " · rider signs with a fingerprint" : ""}
                    </span>
                  </div>
                ) : (
                  <>
                    <p className="step-label">Step 2</p>
                    <h2>Scan a voucher</h2>
                  </>
                )}
                {scanning ? (
                  <Scanner onResult={inspect} onClose={() => setScanning(false)} />
                ) : (
                  <div className="form" style={{ marginTop: line ? 14 : 8 }}>
                    <button type="button" className="btn big" disabled={!line} onClick={() => setScanning(true)}>
                      Scan rider&apos;s voucher
                    </button>
                    <details className="paste">
                      <summary>Got the code by message? Paste it</summary>
                      <div className="form" style={{ marginTop: 10 }}>
                        <textarea
                          className="field"
                          style={{ minHeight: 80 }}
                          value={paste}
                          onChange={(e) => setPaste(e.target.value)}
                          placeholder="qav1.…"
                        />
                        <button type="button" className="btn secondary" disabled={!paste.trim()} onClick={() => inspect(paste)}>
                          Check code
                        </button>
                      </div>
                    </details>
                    {!line && <p className="faint">Save your credit line first (step 1), while online.</p>}
                  </div>
                )}
                {badCode && <p className="err">{badCode}</p>}
              </>
            )}
          </div>
          {line && lineCard}
        </div>

        <div className="card">
          <h2>Accepted vouchers</h2>
          <p className="sub">
            Back online, this phone redeems them by itself, and our relayer pays the fee. The money can only ever go to you.
          </p>
          <button type="button" className="btn" disabled={!online || pending.length === 0 || redeeming} onClick={redeemAll}>
            {redeeming ? "Getting your money…" : pending.length ? `Redeem ${pending.length} (${fmt(pendingTotal)} tUSD8)` : "Nothing to redeem"}
          </button>
          {pending.length > 0 && !online && <p className="faint" style={{ marginTop: 8 }}>These redeem by themselves when this phone is back online.</p>}
          <ul className="feed" style={{ marginTop: 12 }}>
            {accepted.map((a) => (
              <li key={a.voucher.voucherId} style={{ gridTemplateColumns: "76px minmax(0,1fr) auto" }}>
                <span className="when">{ago(a.acceptedAt)}</span>
                <span>
                  <strong className="num">{fmt(a.voucher.amount)} tUSD8</strong>
                  {a.error && <div className="detail err">{a.error}</div>}
                  {a.txHash && net.hasExplorer && (
                    <div className="detail">
                      <TxLink hash={a.txHash}>
                        {short(a.txHash)}
                      </TxLink>
                    </div>
                  )}
                </span>
                <span className={`status ${a.status}`}>{a.status === "pending" ? "to redeem" : a.status}</span>
              </li>
            ))}
            {accepted.length === 0 && <li className="faint">None yet.</li>}
          </ul>
        </div>
      </div>
    </main>
  );
}

function Verdict({
  candidate,
  onAccept,
  onCancel,
}: {
  candidate: { voucher: Voucher; check: OfflineCheck };
  onAccept: () => void;
  onCancel: () => void;
}) {
  const { voucher, check } = candidate;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className={`verdict ${check.ok ? "good" : "bad"}`}>
        <div className="big-amount">{fmt(voucher.amount)} tUSD8</div>
        <h2>{check.ok ? "Good voucher" : "Don't accept"}</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          {check.ok ? `Signed by the rider for your line. ${fmt(check.leftAfter)} tUSD8 left after this.` : check.reason}
        </p>
      </div>
      <div className="row" style={{ gap: 10 }}>
        {check.ok && (
          <button type="button" className="btn big" style={{ flex: 1 }} onClick={onAccept}>
            Accept
          </button>
        )}
        <button type="button" className="btn big ghost" style={{ flex: 1 }} onClick={onCancel}>
          {check.ok ? "Cancel" : "Back"}
        </button>
      </div>
    </div>
  );
}
