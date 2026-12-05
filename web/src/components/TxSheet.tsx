"use client";

import { qagentVaultAbi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { decodeEventLog, erc20Abi, formatEther, type Address, type Hex, type PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { useNetwork } from "@/lib/network";
import { short } from "@/lib/order";
import { fmt } from "@/lib/qagent";
import { describeVaultLog } from "@/lib/vaultEvents";

/* A tiny event bus, so any link anywhere can open the one sheet. */
type Listener = (hash: Hex) => void;
const listeners = new Set<Listener>();
export function openTx(hash: Hex) {
  listeners.forEach((l) => l(hash));
}

/** A transaction link: opens the sheet in the app; long-press or ⌘-click still opens the explorer. */
export function TxLink({ hash, children, className }: { hash: Hex | string; children?: ReactNode; className?: string }) {
  return (
    <a
      href={txUrl(hash as Hex)}
      target="_blank"
      rel="noreferrer"
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        openTx(hash as Hex);
      }}
    >
      {children ?? short(hash)}
    </a>
  );
}

interface Details {
  ok: boolean;
  block: bigint;
  time: number;
  from: Address;
  fee: string;
  lines: string[];
  transfers: string[];
}

async function load(client: PublicClient, hash: Hex, vault: Address | undefined): Promise<Details> {
  const [r, tx] = await Promise.all([client.getTransactionReceipt({ hash }), client.getTransaction({ hash })]);
  const block = await client.getBlock({ blockNumber: r.blockNumber });
  const owner = vault
    ? ((await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "owner" }).catch(() => undefined)) as Address | undefined)
    : undefined;
  const who = (a: Address) => (owner && a?.toLowerCase() === owner.toLowerCase() ? "Owner" : "The agent");
  const lines: string[] = [];
  const transfers: string[] = [];
  for (const l of r.logs) {
    if (vault && l.address.toLowerCase() === vault.toLowerCase()) {
      const d = describeVaultLog({ topics: l.topics as Hex[], data: l.data, blockNumber: l.blockNumber, tx: hash, index: l.logIndex }, who);
      if (d) lines.push(d.text);
      continue;
    }
    try {
      const ev = decodeEventLog({ abi: erc20Abi, topics: l.topics, data: l.data });
      if (ev.eventName === "Transfer") transfers.push(`${fmt(ev.args.value)} tUSD8 · ${short(ev.args.from)} → ${short(ev.args.to)}`);
    } catch {
      /* not a token transfer */
    }
  }
  const gas = r.gasUsed * (r.effectiveGasPrice ?? tx.gasPrice ?? 0n);
  return {
    ok: r.status === "success",
    block: r.blockNumber,
    time: Number(block.timestamp),
    from: r.from,
    fee: `${Number(formatEther(gas)).toFixed(6)} tQDAY`,
    lines,
    transfers,
  };
}

/** The bottom sheet: what a transaction did, in words, read from the chain. Swipe down to close. */
export function TxSheet() {
  const [hash, setHash] = useState<Hex | null>(null);
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;

  useEffect(() => {
    const l: Listener = (h) => setHash(h);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  useEffect(() => {
    if (!hash) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setHash(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [hash]);

  const q = useQuery({
    queryKey: ["tx-sheet", net.chain.id, hash],
    enabled: Boolean(hash && client),
    retry: 1,
    queryFn: () => load(client!, hash!, net.vault),
  });

  if (!hash) return null;
  const close = () => {
    setHash(null);
    setDrag(0);
  };
  const d = q.data;
  return (
    <div className="sheet-backdrop tx" onClick={close}>
      <div
        className="sheet tx-sheet"
        role="dialog"
        aria-label="Transaction"
        style={{ transform: drag ? `translateY(${drag}px)` : undefined, transition: start.current === null ? undefined : "none" }}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => (start.current = e.touches[0].clientY)}
        onTouchMove={(e) => start.current !== null && setDrag(Math.max(0, e.touches[0].clientY - start.current))}
        onTouchEnd={() => {
          start.current = null;
          if (drag > 90) close();
          else setDrag(0);
        }}
      >
        <div className="grabber" aria-hidden="true" />
        <div className="tx-head">
          <span className={`status-pill ${q.isLoading ? "" : d?.ok ? "good" : "bad"}`}>
            {q.isLoading ? "Reading the chain…" : q.isError ? "Couldn't read it" : d?.ok ? `Confirmed on ${net.label}` : "Reverted"}
          </span>
          <button type="button" className="btn ghost small" onClick={close} aria-label="Close">
            Close
          </button>
        </div>
        {d && (
          <>
            {d.lines.length > 0 && (
              <ul className="tx-lines">
                {d.lines.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            )}
            {d.transfers.length > 0 && (
              <>
                <p className="step-label" style={{ marginTop: 14 }}>Money moved</p>
                <ul className="tx-lines">
                  {d.transfers.map((t, i) => (
                    <li key={i} className="num">
                      {t}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <dl className="kv" style={{ marginTop: 14 }}>
              <dt>When</dt>
              <dd>{new Date(d.time * 1000).toLocaleString()}</dd>
              <dt>Block</dt>
              <dd className="num">{d.block.toString()}</dd>
              <dt>Sent by</dt>
              <dd className="mono">{short(d.from)}</dd>
              <dt>Network fee</dt>
              <dd className="num">{d.fee}</dd>
              <dt>Transaction</dt>
              <dd className="mono">{short(hash)}</dd>
            </dl>
          </>
        )}
        {q.isError && <p className="faint">The network didn&apos;t answer. The explorer has the full record.</p>}
        {net.hasExplorer && (
          <a className="btn secondary block" style={{ marginTop: 16 }} href={txUrl(hash)} target="_blank" rel="noreferrer">
            Open in the explorer
          </a>
        )}
      </div>
    </div>
  );
}
