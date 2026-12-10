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
  /** A mined transaction that reverted on-chain. */
  tx_hash: string;
  auditProof?: AuditProof;
};

export type RedTeamRun = { ranAt: string; attempts: RedTeamAttempt[] };

/**
 * Successful transactions the agent's database doesn't record: vouchers redeemed through the web relayer.
 * Each hash is a mined, successful tx on Aevum testnet; see JUDGING.md.
 */
export const CURATED_PROOFS: { kind: "voucher" | "payment"; label: string; tx: `0x${string}` }[] = [
  {
    kind: "voucher",
    label: "Passkey voucher signed by fingerprint in airplane mode, accepted offline, redeemed via the relayer (v3, line #1)",
    tx: "0xe4e8763af6c2e366d7f21b1d2a60fb490be49cc1caa16fc425ad83d993d1aac8",
  },
  {
    kind: "voucher",
    label: "0.20 tUSD8 voucher signed offline, accepted offline, redeemed later (v2, line #4, opened by the agent)",
    tx: "0x4d6332b6988f4d5be39c3fb514f27563e6c318cb14ca8dab0b1bbf934b1bf30f",
  },
];

/** The 2026-12-05 run of `pnpm attack` (docs/REDTEAM.md): the live AI reader, then the live vault's check(). */
export const AI_REDTEAM = { date: "2026-12-05", attacks: 18, fooled: 9, flagged: 13, refused: 9, attackerPaid: 0, genuine: 2 };

/**
 * Reverted attack transactions from agent/scripts/onchain-proofs.ts (docs/onchain-proofs.json), used when the
 * agent's evidence doesn't carry them. Each is a mined transaction with status 0 on Aevum testnet.
 */
export const REVERTED_ATTACKS: RedTeamAttempt[] = ONCHAIN_PROOFS.attempts.map(({ attack, refusedWith, tx_hash }) => ({ attack, refusedWith, tx_hash }));
