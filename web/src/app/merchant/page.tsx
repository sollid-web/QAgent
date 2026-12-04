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
import { useCallback, useEffect, useState } from "react";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { Scanner } from "@/components/Scanner";
import { useOnline } from "@/components/useOnline";
import { short } from "@/lib/order";
import { ago, fmt, store, useVault } from "@/lib/qagent";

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
      } catch (e) {
        setBadCode(e instanceof VoucherFormatError ? e.message : "Couldn't read that code.");
      }
    },
    [line, accepted],
  );

  function accept() {
    if (!candidate?.check.ok) return;
    saveAccepted([{ voucher: candidate.voucher, acceptedAt: Math.floor(Date.now() / 1000), status: "pending" }, ...accepted]);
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
      } catch (e) {
        list[i] = { ...list[i], error: (e as Error).message };
      }
      list = [...list];
      saveAccepted(list);
    }
    setRedeeming(false);
    sync();
  }

  const now = Math.floor(Date.now() / 1000);
  const left = line ? spendableOffline(line, accepted) : 0n;
  const pending = accepted.filter((a) => a.status === "pending");
  const pendingTotal = pending.reduce((s, a) => s + a.voucher.amount, 0n);
  const redeemBy = line ? line.expiresAt - REDEEM_MARGIN_SECONDS : 0;

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Merchant · works offline</p>
          <h1>Accept a voucher</h1>
          <p className="lede">
            Scan the rider&apos;s voucher. This phone checks it with no connection, against the credit line it saved the last time it was
            online. The money is already set aside for you.
          </p>
        </div>
        <span className={online ? "online-pill" : "offline-pill"}>{online ? "Online" : "Offline: checking still works"}</span>
      </div>

      {!vault && <p className="err">No vault configured on {net.label}.</p>}

      <div className="grid-2">
        <div className="stack">
          <div className="card">
            {candidate ? (
              <Verdict candidate={candidate} onAccept={accept} onCancel={() => setCandidate(null)} />
            ) : (
              <>
                <h2>Scan</h2>
                <p className="sub">Point the camera at the rider&apos;s QR code, or paste the code they sent.</p>
                {scanning ? (
                  <Scanner onResult={inspect} onClose={() => setScanning(false)} />
                ) : (
                  <div className="form">
                    <button type="button" className="btn big" disabled={!line} onClick={() => setScanning(true)}>
                      Scan voucher
                    </button>
                    <textarea
                      className="field"
                      style={{ minHeight: 80 }}
                      value={paste}
                      onChange={(e) => setPaste(e.target.value)}
                      placeholder="or paste: qav1.…"
                    />
                    <button type="button" className="btn secondary" disabled={!paste.trim()} onClick={() => inspect(paste)}>
                      Check code
                    </button>
                    {!line && <p className="faint">Save your credit line first (below), while online.</p>}
                  </div>
                )}
                {badCode && <p className="err">{badCode}</p>}
              </>
            )}
          </div>

          <div className="card">
            <h2>Your credit line</h2>
            <div className="form">
              <label>
                Your merchant address
                <input className="field" value={me} onChange={(e) => setMe(e.target.value.trim())} placeholder="0x…" />
              </label>
              <button type="button" className="btn secondary" disabled={!online || !isAddress(me) || syncing || !vault} onClick={sync}>
                {syncing ? "Saving…" : online ? "Save line to this phone" : "Go online to save the line"}
              </button>
              {syncError && <p className="err">{syncError}</p>}
            </div>
            {line && (
              <dl className="kv" style={{ marginTop: 16 }}>
                <dt>Safe to accept now</dt>
                <dd style={{ color: "var(--good)" }}>{fmt(left)} tUSD8</dd>
                <dt>Line limit</dt>
                <dd>{fmt(line.limit)} tUSD8</dd>
                <dt>Already paid out</dt>
                <dd>{fmt(line.redeemed)} tUSD8</dd>
                <dt>Waiting to redeem</dt>
                <dd>{fmt(pendingTotal)} tUSD8</dd>
                <dt>Vouchers from</dt>
                <dd>
                  {short(line.issuer)}
                  {line.passkey ? " · passkey (fingerprint)" : ""}
                </dd>
                <dt>Line</dt>
                <dd>#{line.lineId}</dd>
                <dt>Redeem before</dt>
                <dd style={redeemBy < now ? { color: "var(--bad)" } : undefined}>{new Date(redeemBy * 1000).toLocaleString()}</dd>
                <dt>Saved</dt>
                <dd>{ago(line.fetchedAt)}</dd>
              </dl>
            )}
          </div>
        </div>

        <div className="card">
          <h2>Accepted vouchers</h2>
          <p className="sub">
            Redeem them when you&apos;re back online. Anyone can submit them, and the money always comes to you.
          </p>
          <button type="button" className="btn" disabled={!online || pending.length === 0 || redeeming} onClick={redeemAll}>
            {redeeming ? "Redeeming…" : pending.length ? `Redeem ${pending.length} (${fmt(pendingTotal)} tUSD8)` : "Nothing to redeem"}
          </button>
          <ul className="feed" style={{ marginTop: 12 }}>
            {accepted.map((a) => (
              <li key={a.voucher.voucherId} style={{ gridTemplateColumns: "76px minmax(0,1fr) auto" }}>
                <span className="when">{ago(a.acceptedAt)}</span>
                <span>
                  <strong className="num">{fmt(a.voucher.amount)} tUSD8</strong>
                  {a.error && <div className="detail err">{a.error}</div>}
                  {a.txHash && net.hasExplorer && (
                    <div className="detail">
                      <a href={txUrl(a.txHash)} target="_blank" rel="noreferrer">
                        {short(a.txHash)}
                      </a>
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
