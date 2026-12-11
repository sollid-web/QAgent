/**
 * On-chain proof that isn't in the agent's database, and the shape of its evidence bundle.
 * Safe to import from server and client components (no hooks, no browser APIs).
 */

import { ONCHAIN_PROOFS } from "@aevum-kit/aevum";

/** The agent's GET /api/evidence (agent/src/index.ts). Every field optional where the agent can fail to fill it. */
export type AuditProof = {
  record: { type: "decision" | "invoice" | "revert"; id: string; data: Record<string, string | number | boolean | null> };
  leafHash: string;
  path: { side: "left" | "right"; hash: string }[];
};

export type PqAuditSeal = {
  version: 1;
  algorithm: "ML-DSA-65";
  hash: "SHA-256";
  chainId: number;
  vault: string;
  root: string;
  leafCount: number;
  message: string;
  publicKey: string | null;
  signature: string | null;
  keyFingerprint: string | null;
  verified: boolean;
  verificationStatus: "verified" | "unconfigured";
};

export type QDayPqAuditSeal = {
  version: 1;
  algorithm: "ML-DSA-87";
  hash: "SHA-256";
  chainId: number;
  account: string | null;
  verifier: string | null;
  vault: string;
  root: string;
  leafCount: number;
  message: string | null;
  publicKey: string | null;
  signature: string | null;
  keyFingerprint: string | null;
  signatureVerified: boolean;
  identityStatus:
    | "not-configured"
    | "precompile-unavailable"
    | "key-not-registered"
    | "unsupported-algorithm"
    | "possession-unproven"
    | "registered-key-mismatch"
    | "signature-not-configured"
    | "precompile-rejected-signature"
    | "ready";
  anchorReady: boolean;
};

export type Evidence = {
  generatedAt: string;
  network: { name: string; chainId: number };
  vault: {
    vault?: string;
    owner?: string;
    paused?: boolean;
    policy?: { maxPerPayment: string; dailyCap: string; approvalThreshold: string };
    balances?: { free: string; reservedForVouchers: string; spentToday: string };
    error?: string;
  };
  vaultUrl: string;
  daemon: { n: number; first: number | null; last: number | null } | null;
  invoices: { id: number; ref: string; ref_hash: string; invoiceHash: string; auditProof: AuditProof; payee_name: string; amount: string; status: string; reason: string | null; tx_hash: string | null; updated_at: number }[];
  managedLines: { merchant: string; label: string | null; target: string; active: number }[];
  voucherRedemptions: { tx_hash: string; merchant: string; line_id: number; amount: string; ts: number }[];
  log: { id: number; ts: number; kind: string; title: string; detail: string | null; tx_hash: string | null; auditProof: AuditProof }[];
  auditSeal: PqAuditSeal;
  qdayAuditSeal?: QDayPqAuditSeal;
  /** Filled from docs/onchain-proofs.json (agent/scripts/onchain-proofs.ts) by the agent. */
  redTeam?: RedTeamRun;
};

export type RedTeamAttempt = {
  attack: string;
  /** The vault error that stopped it, by name (UnknownPayee, VoucherUsed, …). */
  refusedWith: string;
  /** `tx-reverted` is a direct transaction failure; `userop-failed` is an included failed operation in a successful bundle. */
  outcome: "tx-reverted" | "userop-failed";
  tx_hash: string;
  auditProof?: AuditProof;
};

export type RedTeamRun = { ranAt: string; attempts: RedTeamAttempt[] };

/** The 2026-12-05 run of `pnpm attack` (docs/REDTEAM.md): the live AI reader, then the live vault's check(). */
export const AI_REDTEAM = { date: "2026-12-05", attacks: 18, fooled: 9, flagged: 13, refused: 9, attackerPaid: 0, genuine: 2 };

/**
 * Historical v4 audit proofs from agent/scripts/onchain-proofs.ts (docs/onchain-proofs.json).
 * Fifteen are reverted direct transactions; the ERC-4337 item is an included UserOperation failure
 * (`UserOperationEvent.success=false`) inside a successful bundle transaction. These are not live v5 activity.
 */
export const REVERTED_ATTACKS: RedTeamAttempt[] = ONCHAIN_PROOFS.attempts.map(({ attack, refusedWith, tx_hash, group }) => ({
  attack,
  refusedWith,
  tx_hash,
  outcome: group === "userop" ? "userop-failed" : "tx-reverted",
}));
