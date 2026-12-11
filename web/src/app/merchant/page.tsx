"use client";

import { ErrorNote } from "@/components/ErrorNote";
import { explain, humanize, looksTechnical } from "@/lib/errors";
import {
  checkVoucherOffline,
  currentStatus,
  decodeVoucher,
  encodeVoucher,
  isOutstanding,
  migrateAccepted,
  qagentVaultAbi,
  REDEEM_MARGIN_SECONDS,
  spendableOffline,
  VoucherFormatError,
  type AcceptedVoucher,
  type CachedLine,
  type OfflineCheck,
  type Voucher,
} from "@aevum-kit/aevum";
import { useCallback, useEffect, useRef, useState } from "react";
import { QR } from "@/components/QR";
import { getAddress, isAddress, parseEventLogs, type Address, type Hex } from "viem";
import { Lifecycle } from "@/components/Lifecycle";
import { PayloadInspector } from "@/components/PayloadInspector";
import { rejectionReason } from "@/lib/vaultEvents";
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
/** Vouchers per /api/redeem request (one redeemBatch transaction each). */
const BATCH = 20;
/** Relayer refusals worth retrying later: the voucher stays queued. */
const TRANSIENT = /already being redeemed|twice|busy|too many|daily limit|out of gas|isn't valid yet/i;
const nowSec = () => Math.floor(Date.now() / 1000);

/** The relayer answered, but not with results: say it plainly; the vouchers stay queued. */
/** Settled vouchers beyond this many are folded away (anything still open is always shown). */
const SHOWN = 8;

class RelayDown extends Error {
  constructor(detail?: string) {
    super(
      detail && !looksTechnical(detail)
        ? `${detail} Your vouchers are safe and stay queued.`
        : "The payment service is having a problem right now. Your vouchers are safe and stay queued; try Redeem again in a minute.",
    );
  }
}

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
  const [syncDown, setSyncDown] = useState(false); // the read failed (network), as opposed to "no line for this address"
  const [redeeming, setRedeeming] = useState(false);
  const [showAll, setShowAll] = useState(false);

  // Load what this phone remembers.
  useEffect(() => {
    const saved = store.get<string>(ME, "");
    setMe(saved);
    if (vault) {
      setLine(store.get<CachedLine | undefined>(lineKey(chainId, vault), undefined));
      setAccepted(migrateAccepted(store.get<unknown>(acceptedKey(chainId, vault), [])));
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
    setSyncDown(false);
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
        setSyncError(
          wallet && merchant.toLowerCase() === wallet.toLowerCase()
            ? "Your connected wallet isn't a merchant with a credit line. Enter the merchant's address (the business opens a line for it)."
            : "No credit line for this address yet. Ask the business to open one.",
        );
        return;
      }
      // A passkey rider: save its public key too, so the phone can check vouchers offline.
      // (Vaults before v3 have no passkeys: treat as none.)
      const [px, py] = (await client
        .readContract({ address: vault, abi: qagentVaultAbi, functionName: "passkeys", args: [issuer] })
        .catch(() => ["0x0", "0x0"])) as readonly [Hex, Hex];
      const riderLost = await client
        .readContract({ address: vault, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [issuer] })
        .catch(() => false);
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
        ...(riderLost ? { riderLost: true } : {}),
      };
      setLine(l);
      store.set(lineKey(chainId, vault), l);

      // Settle our own list against the chain: anything the vault already paid is done.
      const list = migrateAccepted(store.get<unknown>(acceptedKey(chainId, vault), []));
      const next = await Promise.all(
        list.map(async (a): Promise<AcceptedVoucher> => {
          if (!isOutstanding(a)) return a;
          const used = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "voucherUsed", args: [merchant, a.voucher.voucherId] });
          if (used) return { ...a, status: "settled", error: undefined };
          // Relayed earlier but this phone never saw the outcome (closed tab, lost signal).
          if (a.status === "relayed" && a.txHash) {
            const rc = await client.getTransactionReceipt({ hash: a.txHash }).catch(() => null);
            if (rc) return { ...a, ...outcome(a.voucher.voucherId, rc.status, rc.logs) };
          }
          return a;
        }),
      );
      saveAccepted(next);
    } catch (e) {
      const why = explain(e);
      setSyncDown(true);
      setSyncError(
        /Couldn't reach|slow to answer|busy|offline/.test(why)
          ? `${why} Vouchers you've accepted are safe on this phone.`
          : `Couldn't read your line from ${net.label} just now. Check your connection, then tap Refresh line. Vouchers you've accepted are safe on this phone.`,
      );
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
        const check = await checkVoucherOffline(voucher, line, accepted, Math.floor(Date.now() / 1000), window.location.origin);
        setCandidate({ voucher, check });
        try {
          navigator.vibrate?.(check.ok ? 60 : [90, 60, 90]);
        } catch {
          /* not supported */
        }
      } catch (e) {
        setBadCode(e instanceof VoucherFormatError ? e.message : "Couldn't read that code. Ask the rider to show the QR again, or paste the whole code starting with qav1.");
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
    saveAccepted([{ voucher: candidate.voucher, acceptedAt: nowSec(), status: "queued" }, ...accepted]);
    toast({
      tone: "good",
      title: `Accepted ${fmt(candidate.voucher.amount)} tUSD8`,
      detail: online ? "Redeeming now" : "It redeems by itself when you're back online",
    });
    setCandidate(null);
    setPaste("");
  }

  /**
   * Store-and-forward: send every queued voucher to the relayer, up to 20 per redeemBatch
   * transaction. Each one moves queued → relayed (transaction sent) → settled (VoucherRedeemed in
   * the receipt), or to rejected (refused by the relayer's checks, or skipped by the vault).
   */
  async function redeemAll() {
    setRedeeming(true);
    const now = nowSec();
    let list: AcceptedVoucher[] = accepted.map((a) =>
      a.status === "queued" && currentStatus(a, now) === "expired" ? { ...a, status: "expired", error: "Its time window closed before it was redeemed." } : a,
    );
    const update = (id: Hex, patch: Partial<AcceptedVoucher>) => {
      list = list.map((a) => (a.voucher.voucherId === id ? { ...a, ...patch } : a));
      saveAccepted(list);
    };
    saveAccepted(list);
    const due = list.filter((a) => a.status === "queued");
    for (let i = 0; i < due.length; i += BATCH) {
      const chunk = due.slice(i, i + BATCH);
      try {
        const res = await fetch("/api/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ codes: chunk.map((a) => encodeVoucher(a.voucher)) }),
        });
        const body = (await res.json().catch(() => ({}))) as { hash?: Hex; error?: string; results?: { status: "submitted" | "already" | "refused"; reason?: string }[] };
        if (!body.results) throw new RelayDown(body.error);
        body.results.forEach((r, k) => {
          const id = chunk[k].voucher.voucherId;
          if (r.status === "submitted") update(id, { status: "relayed", txHash: body.hash, error: undefined });
          else if (r.status === "already") update(id, { status: "settled", error: undefined });
          else if (TRANSIENT.test(r.reason ?? "")) update(id, { error: r.reason });
          else update(id, { status: "rejected", error: r.reason });
        });
        if (body.hash && client) {
          // Sent: if the network is slow to confirm, don't call it a failure; Refresh line picks the outcome up later.
          const rc = await client.waitForTransactionReceipt({ hash: body.hash, timeout: 90_000 }).catch(() => null);
          if (!rc) {
            for (const a of chunk)
              if (list.find((x) => x.voucher.voucherId === a.voucher.voucherId)?.status === "relayed")
                update(a.voucher.voucherId, { error: "Sent to the network; still waiting for it to confirm. Nothing to do: tap Refresh line in a minute." });
            continue;
          }
          let paid = 0n;
          for (const a of chunk) {
            if (list.find((x) => x.voucher.voucherId === a.voucher.voucherId)?.status !== "relayed") continue;
            const o = outcome(a.voucher.voucherId, rc.status, rc.logs);
            update(a.voucher.voucherId, o);
            if (o.status === "settled") paid += a.voucher.amount;
          }
          if (paid > 0n) toast({ tone: "good", title: `Paid: ${fmt(paid)} tUSD8 is in your wallet`, detail: `Settled on ${net.label}`, tx: body.hash });
        }
      } catch (e) {
        // The request itself failed (offline, relayer down): everything stays queued for next time.
        console.error("redeem failed", e);
        const why =
          e instanceof RelayDown
            ? e.message
            : "Couldn't reach the payment service. Your vouchers are safe and stay queued; this phone tries again by itself every 30 seconds, or tap Redeem.";
        for (const a of chunk) update(a.voucher.voucherId, { error: why });
      }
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
    if (autoTried.current || redeeming || !accepted.some((a) => currentStatus(a, nowSec()) === "queued")) return;
    autoTried.current = true;
    redeemAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, accepted]);

  // Still waiting after a failed try (relayer or network hiccup): keep retrying quietly while online.
  useEffect(() => {
    if (!online || redeeming || !accepted.some((a) => currentStatus(a, nowSec()) === "queued")) return;
    const t = setTimeout(() => void redeemAll(), 30_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, redeeming, accepted]);
  const [showCode, setShowCode] = useState(false);

  const now = Math.floor(Date.now() / 1000);
  const left = line ? spendableOffline(line, accepted) : 0n;
  const pending = accepted.filter((a) => currentStatus(a, now) === "queued");
  const pendingTotal = accepted.filter(isOutstanding).reduce((s, a) => s + a.voucher.amount, 0n);
  const queuedTotal = pending.reduce((s, a) => s + a.voucher.amount, 0n);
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
        <ErrorNote error={syncError} />
        {syncError && !syncDown && demo.merchant && me.toLowerCase() !== demo.merchant.toLowerCase() && net.key === "aevum" && (
          <button type="button" className="btn ghost small" onClick={() => setMe(demo.merchant!)}>
            Try with the demo merchant (Fuel station, Ikeja)
          </button>
        )}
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
      <p className="notice warn" role="note">
        Offline safety is local to this phone. Other merchant phones do not share this queue while offline; do not use multiple terminals
        for the same credit line without network coordination. The vault enforces the line limit at settlement, but a separate device may
        accept vouchers that later cannot all be paid.
      </p>

      {!vault && <ErrorNote error={`This app has no vault on ${net.label}. Switch to Aevum Testnet with the network picker at the top.`} />}

      <div className="grid-2">
        <div className="stack">
          {!line && lineCard}
          <div className="card">
            {candidate ? (
              <Verdict candidate={candidate} passkey={line?.passkey} onAccept={accept} onCancel={() => setCandidate(null)} />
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
                ) : null}
                {line?.riderLost ? (
                  <p className="notice warn" role="status">
                    The business reported this line&apos;s rider phone lost. Vouchers on it still pay you, but make sure it&apos;s really the rider
                    before you accept one, and tell the business if someone else shows up with it.
                  </p>
                ) : null}
                {!line && (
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
                <ErrorNote error={badCode} />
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
            {redeeming ? "Getting your money…" : pending.length ? `Redeem ${pending.length} (${fmt(queuedTotal)} tUSD8)` : "Nothing to redeem"}
          </button>
          {pending.length > 0 && !online && <p className="faint" style={{ marginTop: 8 }}>These redeem by themselves when this phone is back online.</p>}
          <ul className="feed" style={{ marginTop: 12 }}>
            {(showAll ? accepted : accepted.filter((a, i) => i < SHOWN || currentStatus(a, now) !== "settled")).map((a) => {
              const status = currentStatus(a, now);
              return (
                <li key={a.voucher.voucherId} style={{ gridTemplateColumns: "76px minmax(0,1fr) auto" }}>
                  <span className="when">{ago(a.acceptedAt)}</span>
                  <span className="stack" style={{ gap: 6 }}>
                    <strong className="num">{fmt(a.voucher.amount)} tUSD8</strong>
                    <Lifecycle status={status} txHash={a.txHash} compact />
                    {a.error && <div className="detail err">{humanize(a.error)}</div>}
                    {status === "expired" && !a.error && <div className="detail err">Its time window closed before it was redeemed. Ask the rider for a new voucher.</div>}
                    {a.txHash && (
                      <div className="detail">
                        <TxLink hash={a.txHash}>{net.hasExplorer ? `View on explorer · ${short(a.txHash)}` : short(a.txHash)}</TxLink>
                      </div>
                    )}
                    <PayloadInspector voucher={a.voucher} passkey={line?.passkey} />
                  </span>
                  <span className={`status ${status}`}>{status === "queued" ? "to redeem" : status}</span>
                </li>
              );
            })}
            {accepted.length === 0 && <li className="faint">None yet.</li>}
          </ul>
          {accepted.length > SHOWN && (
            <button type="button" className="btn ghost small" style={{ marginTop: 8 }} onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show fewer" : `Show all ${accepted.length}`}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

/** What the receipt says happened to one voucher in a redeem / redeemBatch transaction. */
function outcome(voucherId: Hex, status: "success" | "reverted", logs: Parameters<typeof parseEventLogs>[0]["logs"]): Partial<AcceptedVoucher> {
  if (status !== "success") return { status: "queued", txHash: undefined, error: "The payment didn't go through this time. Nothing was lost; it stays queued and is retried automatically." };
  const events = parseEventLogs({ abi: qagentVaultAbi, logs });
  const id = voucherId.toLowerCase();
  if (events.some((e) => e.eventName === "VoucherRedeemed" && e.args.voucherId.toLowerCase() === id)) return { status: "settled", error: undefined };
  const skipped = events.find((e) => e.eventName === "SettlementRejected" && e.args.key.toLowerCase() === id);
  return { status: "rejected", error: skipped && skipped.eventName === "SettlementRejected" ? rejectionReason(skipped.args.errorSelector) : "The vault didn't settle it. Ask the rider for a new voucher." };
}

function Verdict({
  candidate,
  passkey,
  onAccept,
  onCancel,
}: {
  candidate: { voucher: Voucher; check: OfflineCheck };
  passkey?: { x: Hex; y: Hex };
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
      <Lifecycle status="signed" />
      <PayloadInspector voucher={voucher} passkey={passkey} />
    </div>
  );
}
