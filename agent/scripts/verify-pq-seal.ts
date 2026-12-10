import { readFile } from "node:fs/promises";
import {
  verifyAuditProof,
  verifyAuditSignature,
  verifyQDayAuditSeal,
  type AuditProof,
  type PqAuditSeal,
  type QDayPqAuditSeal,
} from "../src/pq-seal";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isAuditValue(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isAuditValue);
  return isRecord(value) && Object.values(value).every(isAuditValue);
}

function isAuditProof(value: unknown): value is AuditProof {
  if (!isRecord(value) || !isRecord(value.record) || !isRecord(value.record.data)) return false;
  if (
    (value.record.type !== "decision" && value.record.type !== "invoice" && value.record.type !== "revert") ||
    typeof value.record.id !== "string" ||
    !isAuditValue(value.record.data) ||
    typeof value.leafHash !== "string" ||
    !/^0x[\da-f]{64}$/i.test(value.leafHash) ||
    !Array.isArray(value.path)
  ) return false;
  return value.path.every(
    (step) =>
      isRecord(step) &&
      (step.side === "left" || step.side === "right") &&
      typeof step.hash === "string" &&
      /^0x[\da-f]{64}$/i.test(step.hash),
  );
}

function isPqAuditSeal(value: unknown): value is PqAuditSeal {
  return (
    isRecord(value) &&
    value.version === 1 &&
    value.algorithm === "ML-DSA-65" &&
    value.hash === "SHA-256" &&
    typeof value.chainId === "number" &&
    typeof value.vault === "string" &&
    typeof value.root === "string" &&
    typeof value.leafCount === "number" &&
    typeof value.message === "string" &&
    (value.publicKey === null || typeof value.publicKey === "string") &&
    (value.signature === null || typeof value.signature === "string") &&
    (value.keyFingerprint === null || typeof value.keyFingerprint === "string") &&
    typeof value.verified === "boolean" &&
    (value.verificationStatus === "verified" || value.verificationStatus === "unconfigured")
  );
}

function isQDayPqAuditSeal(value: unknown): value is QDayPqAuditSeal {
  const statuses = [
    "not-configured",
    "precompile-unavailable",
    "key-not-registered",
    "unsupported-algorithm",
    "possession-unproven",
    "registered-key-mismatch",
    "signature-not-configured",
    "precompile-rejected-signature",
    "ready",
  ];
  return (
    isRecord(value) &&
    value.version === 1 &&
    value.algorithm === "ML-DSA-87" &&
    value.hash === "SHA-256" &&
    typeof value.chainId === "number" &&
    (value.account === null || typeof value.account === "string") &&
    (value.verifier === null || typeof value.verifier === "string") &&
    typeof value.vault === "string" &&
    typeof value.root === "string" &&
    typeof value.leafCount === "number" &&
    (value.message === null || typeof value.message === "string") &&
    (value.publicKey === null || typeof value.publicKey === "string") &&
    (value.signature === null || typeof value.signature === "string") &&
    (value.keyFingerprint === null || typeof value.keyFingerprint === "string") &&
    typeof value.signatureVerified === "boolean" &&
    typeof value.identityStatus === "string" &&
    statuses.includes(value.identityStatus) &&
    typeof value.anchorReady === "boolean"
  );
}

function proofsFrom(value: unknown, label: string): AuditProof[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value.map((entry, index) => {
    if (!isRecord(entry) || !isAuditProof(entry.auditProof)) throw new Error(`${label}[${index}] has no valid auditProof`);
    return entry.auditProof;
  });
}

const file = process.argv[2];
if (!file) throw new Error("Usage: pnpm --filter agent pq:verify -- <evidence.json>");

const payload = JSON.parse(await readFile(file, "utf8")) as JsonRecord;
const seal = isPqAuditSeal(payload.auditSeal) ? payload.auditSeal : null;
const sealVerified = seal ? verifyAuditSignature(seal) : false;
let qdaySeal: QDayPqAuditSeal | null = null;
let qdaySignatureVerified = false;

if (payload.qdayAuditSeal !== undefined) {
  if (!isQDayPqAuditSeal(payload.qdayAuditSeal)) throw new Error("The JSON has an invalid qdayAuditSeal");
  qdaySeal = payload.qdayAuditSeal;
  qdaySignatureVerified = Boolean(qdaySeal.signature && verifyQDayAuditSeal(qdaySeal));
  if (qdaySeal.signature && !qdaySignatureVerified) {
    throw new Error("The QDay ML-DSA-87 signature is invalid");
  }
  if (!qdaySeal.signature && qdaySeal.signatureVerified) {
    throw new Error("The QDay ML-DSA-87 signature status is inconsistent");
  }
  if (sealVerified && (
    qdaySeal.root.toLowerCase() !== seal!.root.toLowerCase() ||
    qdaySeal.leafCount !== seal!.leafCount ||
    qdaySeal.chainId !== seal!.chainId ||
    qdaySeal.vault.toLowerCase() !== seal!.vault.toLowerCase()
  )) {
    throw new Error("The QDay ML-DSA-87 receipt does not bind the same evidence root as the ML-DSA-65 seal");
  }
  console.log(
    qdaySignatureVerified
      ? `ML-DSA-87 receipt signature verified locally; agent-reported QDay identity status: ${qdaySeal.identityStatus}`
      : `No ML-DSA-87 receipt signature is configured; agent-reported QDay identity status: ${qdaySeal.identityStatus}`,
  );
}

if (!sealVerified && !qdaySignatureVerified) {
  throw new Error("Neither the ML-DSA-65 seal nor the QDay ML-DSA-87 receipt has a valid signature");
}

const root = sealVerified ? seal!.root : qdaySeal!.root;
const leafCount = sealVerified ? seal!.leafCount : qdaySeal!.leafCount;
const redTeam = isRecord(payload.redTeam) ? payload.redTeam : {};
const witnesses = [
  ...proofsFrom(payload.invoices, "invoices"),
  ...proofsFrom(payload.log, "log"),
  ...proofsFrom(payload.rows, "rows"),
  ...proofsFrom(redTeam.attempts, "redTeam.attempts"),
];
if (witnesses.length === 0) throw new Error("The JSON contains no Merkle witnesses to verify");
for (const witness of witnesses) {
  if (!(await verifyAuditProof(witness, root))) {
    throw new Error(`Invalid Merkle witness for ${witness.record.type}:${witness.record.id}`);
  }
}

if (sealVerified) console.log(`ML-DSA-65 signature verified for SHA-256 root ${root}`);
if (qdaySignatureVerified) console.log(`QDay ML-DSA-87 signature verified for SHA-256 root ${root}`);
console.log(`Verified ${witnesses.length} Merkle inclusion proof(s) from ${leafCount} committed record(s).`);
