"use client";

import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { agentUrl } from "@/lib/env";
import { useAgent, type AgentLog } from "@/lib/qagent";
import { plainText, plainTitle } from "@/lib/plain";
import { openTx } from "./TxSheet";

export interface Toast {
  id: number;
  tone: "good" | "bad" | "warn" | "info";
  title: string;
  detail?: string;
  tx?: Hex;
}

type Listener = (t: Toast) => void;
const listeners = new Set<Listener>();
let next = 1;

/** Show a short notice at the top of the screen. */
export function toast(t: Omit<Toast, "id">) {
  const full = { ...t, id: next++ };
  listeners.forEach((l) => l(full));
}

const ICON: Record<Toast["tone"], string> = { good: "✓", bad: "⛔", warn: "⏳", info: "•" };

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  const touch = useRef<{ id: number; y: number } | null>(null);

  useEffect(() => {
    const l: Listener = (t) => {
      setItems((xs) => [t, ...xs].slice(0, 3));
      try {
        navigator.vibrate?.(t.tone === "bad" ? [70, 50, 70] : 40);
      } catch {
        /* not supported */
      }
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== t.id)), 4500);
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  const dismiss = (id: number) => setItems((xs) => xs.filter((x) => x.id !== id));
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          className={`toast ${t.tone}`}
          onClick={() => {
            dismiss(t.id);
            if (t.tx) openTx(t.tx);
          }}
          onTouchStart={(e) => (touch.current = { id: t.id, y: e.touches[0].clientY })}
          onTouchMove={(e) => {
            if (touch.current?.id === t.id && touch.current.y - e.touches[0].clientY > 30) dismiss(t.id);
          }}
        >
          <span className="toast-icon" aria-hidden="true">
            {ICON[t.tone]}
          </span>
          <span className="toast-text">
            <strong>{t.title}</strong>
            {t.detail && <span>{t.detail}</span>}
          </span>
          {t.tx && <span className="toast-more">View</span>}
        </button>
      ))}
    </div>
  );
}

const TONE: Partial<Record<string, Toast["tone"]>> = { EXEC: "good", LINE: "good", BLOCK: "bad", ERROR: "bad", ALERT: "bad", APPROVAL: "warn" };
const PREFIX: Partial<Record<string, string>> = {
  EXEC: "Agent paid",
  BLOCK: "Vault refused",
  ERROR: "Payment failed",
  ALERT: "Alert",
  APPROVAL: "Waiting for the owner",
  LINE: "Voucher line",
};

/** Live notices for the agent's decisions as they happen, on every page. */
export function LiveAgentToasts() {
  const log = useAgent<AgentLog[]>("/api/log?limit=15", 8_000);
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!agentUrl || !log.data) return;
    const max = log.data.reduce((m, l) => Math.max(m, l.id), 0);
    if (seen.current === null) {
      seen.current = max; // don't replay history on first load
      return;
    }
    const fresh = log.data.filter((l) => l.id > seen.current! && TONE[l.kind]).sort((a, b) => a.id - b.id);
    seen.current = Math.max(seen.current, max);
    for (const l of fresh.slice(-2)) {
      // Only an error about an invoice is a failed payment; others are the agent's own housekeeping.
      const prefix = l.kind === "ERROR" && l.invoice_id == null ? "Agent problem" : PREFIX[l.kind];
      toast({ tone: TONE[l.kind]!, title: `${prefix}: ${plainTitle(l.title)}`, detail: l.detail ? plainText(l.detail).slice(0, 140) : undefined, tx: (l.tx_hash as Hex) || undefined });
    }
  }, [log.data]);
  return null;
}
