import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { mldsa87, shake256 } from "@qorechain/pqc";
import { encodeAbiParameters, getAddress, isAddress, type Address } from "viem";

const encoder = new TextEncoder();
const SIGNING_CONTEXT = encoder.encode("QAgent Audit Receipt v1");

export type AuditItemType = "decision" | "invoice" | "revert";
export type AuditValue = null | boolean | number | string | AuditValue[] | { [key: string]: AuditValue };

export type AuditItem = {
  type: AuditItemType;
  id: string;
  data: { [key: string]: AuditValue };
};

export type AuditProof = {
  record: AuditItem;
  leafHash: `0x${string}`;
  path: { side: "left" | "right"; hash: `0x${string}` }[];
};

export type PqAuditSeal = {
  version: 1;
  algorithm: "ML-DSA-65";
  hash: "SHA-256";
  chainId: number;
  vault: string;
  root: `0x${string}`;
  leafCount: number;
  message: string;
  publicKey: `0x${string}` | null;
  signature: `0x${string}` | null;
  keyFingerprint: `0x${string}` | null;
  verified: boolean;
  verificationStatus: "verified" | "unconfigured";
};

export type QDayIdentityStatus =
  | "not-configured"
  | "precompile-unavailable"
  | "key-not-registered"
  | "unsupported-algorithm"
  | "possession-unproven"
  | "registered-key-mismatch"
  | "signature-not-configured"
  | "precompile-rejected-signature"
  | "ready";

export type QDayPqAuditSeal = {
  version: 1;
  algorithm: "ML-DSA-87";
  hash: "SHA-256";
  chainId: number;
  account: string | null;
  verifier: string | null;
  vault: string;
  root: `0x${string}`;
  leafCount: number;
  message: `0x${string}` | null;
  publicKey: `0x${string}` | null;
  signature: `0x${string}` | null;
  keyFingerprint: `0x${string}` | null;
  signatureVerified: boolean;
  identityStatus: QDayIdentityStatus;
  anchorReady: boolean;
};

export type SealedAudit = {
  seal: PqAuditSeal;
  proofs: ReadonlyMap<string, AuditProof>;
};

function bytesToHex(bytes: Uint8Array): `0x${string}` {
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function hexToBytes(value: string): Uint8Array {
  const hex = value.startsWith("0x") ? value.slice(2) : value;
  if (hex.length % 2 !== 0 || !/^[\da-f]*$/i.test(hex)) throw new Error("Invalid hexadecimal audit key or signature");
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16));
}

function canonicalJson(value: AuditValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Audit records cannot contain non-finite numbers");
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function concatBytes(...values: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(values.reduce((length, value) => length + value.length, 0));
  let offset = 0;
  for (const value of values) {
    out.set(value, offset);
    offset += value.length;
  }
  return out;
}

async function sha256(value: Uint8Array): Promise<Uint8Array> {
  const input = new ArrayBuffer(value.byteLength);
  new Uint8Array(input).set(value);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
}

async function hashItem(item: AuditItem): Promise<Uint8Array> {
  return sha256(concatBytes(encoder.encode("QAgentAuditLeaf/v1\0"), encoder.encode(canonicalJson(item))));
}

async function hashBranch(left: Uint8Array, right: Uint8Array): Promise<Uint8Array> {
  return sha256(concatBytes(Uint8Array.of(1), left, right));
}

function proofKey(item: AuditItem): string {
  return `${item.type}:${item.id}`;
}

export async function sha256Hex(value: string): Promise<`0x${string}`> {
  return bytesToHex(await sha256(encoder.encode(value)));
}

function qdayReceiptMessage(
  chainId: number,
  verifier: string,
  account: string,
  vault: string,
  root: `0x${string}`,
  leafCount: number,
): `0x${string}` {
  if (!Number.isSafeInteger(chainId) || chainId < 1) throw new Error("QDay receipt chain ID must be a positive safe integer");
  if (!Number.isSafeInteger(leafCount) || leafCount < 1) throw new Error("QDay receipt leaf count must be a positive safe integer");
  if (!isAddress(verifier) || !isAddress(account) || !isAddress(vault)) throw new Error("QDay receipt requires valid account, vault, and verifier addresses");
  return encodeAbiParameters(
    [
      { type: "string" },
      { type: "uint256" },
      { type: "address" },
      { type: "address" },
      { type: "address" },
      { type: "bytes32" },
      { type: "uint64" },
    ],
    ["QAgentPQReceiptAnchor/v1", BigInt(chainId), getAddress(verifier), getAddress(account), getAddress(vault), root, BigInt(leafCount)],
  );
}

export function qdayProofOfPossessionMessage(chainId: string, account: string, publicKey: `0x${string}`): string {
  if (!chainId || chainId.trim() !== chainId || /[|\s]/.test(chainId)) {
    throw new Error("QDay proof of possession requires the exact native chain ID used for registration");
  }
  if (!account || account.trim() !== account || /[|\s]/.test(account)) {
    throw new Error("QDay proof of possession requires the exact native account address used for registration");
  }
  if (!/^0x[\da-f]{5184}$/i.test(publicKey)) throw new Error("ML-DSA-87 public keys must be 2592 bytes");
  return `qorechain-pqc-pop-v1|${chainId}|1|${account}|${publicKey.slice(2).toLowerCase()}`;
}

export function deriveQDayPqSeed(account: string, mnemonic: string): Uint8Array {
  if (!account || account.trim() !== account || /[|\s]/.test(account)) {
    throw new Error("QDay key derivation requires the exact native account address used for registration");
  }
  if (!mnemonic || mnemonic.trim() !== mnemonic) throw new Error("QDay key derivation requires a normalized dedicated mnemonic");
  return shake256(encoder.encode(`qorechain:pqc:v1|${account}|${mnemonic}`), 32);
}

export async function createQDayAuditSeal(
  options: {
    chainId: number;
    account?: string;
    verifier?: string;
    vault: string;
    root: `0x${string}`;
    leafCount: number;
    seed?: string;
  },
): Promise<QDayPqAuditSeal> {
  const identityConfigured = Boolean(options.account && options.verifier);
  if (Boolean(options.account) !== Boolean(options.verifier)) {
    throw new Error("PQ_ML_DSA87_ACCOUNT and PQ_RECEIPT_VERIFIER_ADDRESS must be configured together");
  }
  const message = identityConfigured
    ? qdayReceiptMessage(options.chainId, options.verifier!, options.account!, options.vault, options.root, options.leafCount)
    : null;
  const seal: QDayPqAuditSeal = {
    version: 1,
    algorithm: "ML-DSA-87",
    hash: "SHA-256",
    chainId: options.chainId,
    account: identityConfigured ? getAddress(options.account!) : null,
    verifier: identityConfigured ? getAddress(options.verifier!) : null,
    vault: options.vault,
    root: options.root,
    leafCount: options.leafCount,
    message,
    publicKey: null,
    signature: null,
    keyFingerprint: null,
    signatureVerified: false,
    identityStatus: identityConfigured ? "signature-not-configured" : "not-configured",
    anchorReady: false,
  };

  if (!options.seed?.trim()) return seal;
  if (!message) throw new Error("PQ_ML_DSA87_ACCOUNT and PQ_RECEIPT_VERIFIER_ADDRESS are required when signing QDay receipts");

  const seed = hexToBytes(options.seed.trim());
  if (seed.length !== 32) throw new Error("PQ_ML_DSA87_SEED must contain a 32-byte hexadecimal seed");
  const keys = mldsa87.keygen(seed);
  let signature: Uint8Array;
  try {
    signature = mldsa87.sign(keys.secretKey, hexToBytes(message));
    if (!mldsa87.verify(keys.publicKey, hexToBytes(message), signature)) {
      throw new Error("ML-DSA-87 audit seal failed self-verification");
    }
  } finally {
    seed.fill(0);
    keys.secretKey.fill(0);
  }

  seal.publicKey = bytesToHex(keys.publicKey);
  seal.signature = bytesToHex(signature);
  seal.keyFingerprint = bytesToHex((await sha256(keys.publicKey)).slice(0, 16));
  seal.signatureVerified = verifyQDayAuditSeal(seal);
  return seal;
}

export function verifyQDayAuditSeal(seal: QDayPqAuditSeal): boolean {
  if (!seal.account || !seal.verifier || !seal.message || !seal.publicKey || !seal.signature) return false;
  const expectedMessage = qdayReceiptMessage(seal.chainId, seal.verifier, seal.account, seal.vault, seal.root, seal.leafCount);
  if (seal.message !== expectedMessage || !/^0x[\da-f]{64}$/i.test(seal.root)) return false;
  const publicKey = hexToBytes(seal.publicKey);
  const signature = hexToBytes(seal.signature);
  if (publicKey.length !== 2592 || signature.length !== 4627) return false;
  return mldsa87.verify(publicKey, hexToBytes(seal.message), signature);
}

export async function sealAudit(
  items: AuditItem[],
  options: { chainId: number; vault: string; seed?: string },
): Promise<SealedAudit> {
  const sorted = items.slice().sort((a, b) => {
    const left = proofKey(a);
    const right = proofKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const identities = new Set<string>();
  for (const item of sorted) {
    const identity = proofKey(item);
    if (identities.has(identity)) throw new Error(`Duplicate audit record: ${identity}`);
    identities.add(identity);
  }

  const leaves = await Promise.all(sorted.map(hashItem));
  const levels = [leaves];
  if (leaves.length === 0) levels.push([await sha256(encoder.encode("QAgentAuditEmpty/v1"))]);
  while (levels[levels.length - 1].length > 1) {
    const current = levels[levels.length - 1];
    const next: Uint8Array[] = [];
    for (let index = 0; index < current.length; index += 2) {
      next.push(await hashBranch(current[index], current[index + 1] ?? current[index]));
    }
    levels.push(next);
  }

  const root = bytesToHex(levels[levels.length - 1][0]);
  const proofs = new Map<string, AuditProof>();
  for (let leafIndex = 0; leafIndex < sorted.length; leafIndex++) {
    let index = leafIndex;
    const path: AuditProof["path"] = [];
    for (let levelIndex = 0; levelIndex < levels.length - 1; levelIndex++) {
      const current = levels[levelIndex];
      const siblingIndex = index ^ 1;
      const sibling = current[siblingIndex] ?? current[index];
      path.push({ side: index % 2 === 0 ? "right" : "left", hash: bytesToHex(sibling) });
      index = Math.floor(index / 2);
    }
    proofs.set(proofKey(sorted[leafIndex]), {
      record: sorted[leafIndex],
      leafHash: bytesToHex(leaves[leafIndex]),
      path,
    });
  }

  const message = `QAgentPQAuditSeal/v1|chainId=${options.chainId}|vault=${options.vault.toLowerCase()}|root=${root}|leafCount=${sorted.length}`;
  const seal: PqAuditSeal = {
    version: 1,
    algorithm: "ML-DSA-65",
    hash: "SHA-256",
    chainId: options.chainId,
    vault: options.vault,
    root,
    leafCount: sorted.length,
    message,
    publicKey: null,
    signature: null,
    keyFingerprint: null,
    verified: false,
    verificationStatus: "unconfigured",
  };

  if (options.seed?.trim()) {
    const seed = hexToBytes(options.seed.trim());
    if (seed.length !== 32) throw new Error("PQ_ML_DSA65_SEED must contain a 32-byte hexadecimal seed");
    const keys = ml_dsa65.keygen(seed);
    const messageBytes = encoder.encode(message);
    let signature: Uint8Array;
    try {
      signature = ml_dsa65.sign(messageBytes, keys.secretKey, { context: SIGNING_CONTEXT, extraEntropy: false });
      if (!ml_dsa65.verify(signature, messageBytes, keys.publicKey, { context: SIGNING_CONTEXT })) {
        throw new Error("ML-DSA-65 audit seal failed self-verification");
      }
    } finally {
      seed.fill(0);
      keys.secretKey.fill(0);
    }
    seal.publicKey = bytesToHex(keys.publicKey);
    seal.signature = bytesToHex(signature);
    seal.keyFingerprint = bytesToHex((await sha256(keys.publicKey)).slice(0, 16));
    seal.verified = true;
    seal.verificationStatus = "verified";
  }

  return { seal, proofs };
}

export async function verifyAuditProof(proof: AuditProof, expectedRoot: string): Promise<boolean> {
  const leaf = await hashItem(proof.record);
  if (bytesToHex(leaf).toLowerCase() !== proof.leafHash.toLowerCase()) return false;
  let current = leaf;
  for (const step of proof.path) {
    if (step.side !== "left" && step.side !== "right") return false;
    const sibling = hexToBytes(step.hash);
    if (sibling.length !== 32) return false;
    current = step.side === "left" ? await hashBranch(sibling, current) : await hashBranch(current, sibling);
  }
  return bytesToHex(current).toLowerCase() === expectedRoot.toLowerCase();
}

export function verifyAuditSignature(seal: PqAuditSeal): boolean {
  if (!seal.publicKey || !seal.signature) return false;
  const expectedMessage = `QAgentPQAuditSeal/v1|chainId=${seal.chainId}|vault=${seal.vault.toLowerCase()}|root=${seal.root}|leafCount=${seal.leafCount}`;
  if (seal.message !== expectedMessage || !/^0x[\da-f]{64}$/i.test(seal.root)) return false;
  const publicKey = hexToBytes(seal.publicKey);
  const signature = hexToBytes(seal.signature);
  if (publicKey.length !== 1952 || signature.length !== 3309) return false;
  return ml_dsa65.verify(signature, encoder.encode(seal.message), publicKey, { context: SIGNING_CONTEXT });
}
