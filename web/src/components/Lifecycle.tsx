"use client";

import { SETTLEMENT_STEPS, type SettlementStatus } from "@aevum-kit/aevum";
import type { Hex } from "viem";
import { TxLink } from "./TxSheet";

const LABELS: Record<(typeof SETTLEMENT_STEPS)[number], string> = {
  signed: "Signed offline",
  queued: "Stored / queued",
  relayed: "Relayed",
  settled: "Settled on-chain",
};

/**
 * The store-and-forward lifecycle of one offline authorization:
 *   1. Signed offline → 2. Stored / queued → 3. Relayed → 4. Settled on-chain, or Expired / Rejected.
 * `simulated` marks steps that were only dry-run (the /try sample), so they never pass for real ones.
 */
export function Lifecycle({
  status,
  txHash,
  reason,
  simulated = [],
  compact = false,
}: {
  status: SettlementStatus;
  txHash?: Hex;
  reason?: string;
  simulated?: SettlementStatus[];
  compact?: boolean;
}) {
  const dead = status === "expired" || status === "rejected";
  // How many steps were completed. A rejection after a transaction was sent happened on-chain.
  const reached = dead ? (status === "rejected" && txHash ? 3 : 2) : SETTLEMENT_STEPS.indexOf(status) + 1;
  return (
    <div className={`lifecycle${compact ? " compact" : ""}`}>
      <ol aria-label="Payment lifecycle">
        {SETTLEMENT_STEPS.map((step, i) => {
          const done = i < reached;
          const current = !dead && i === reached - 1;
          const sim = simulated.includes(step);
          return (
            <li key={step} className={`${done ? "done" : ""} ${current ? "current" : ""} ${sim ? "sim" : ""}`} aria-current={current ? "step" : undefined}>
              <span className="dot" aria-hidden="true">
                {done ? "✓" : i + 1}
              </span>
              <span className="label">
                {LABELS[step]}
                {sim && <em> (simulated)</em>}
              </span>
            </li>
          );
        })}
        {dead && (
          <li className="dead current" aria-current="step">
            <span className="dot" aria-hidden="true">
              ✕
            </span>
            <span className="label">{status === "expired" ? "Expired" : "Rejected"}</span>
          </li>
        )}
      </ol>
      {(reason || txHash) && !compact && (
        <p className="faint lifecycle-note">
          {reason}
          {reason && txHash ? " · " : ""}
          {txHash && <TxLink hash={txHash}>View transaction</TxLink>}
        </p>
      )}
    </div>
  );
}
