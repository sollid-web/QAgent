import { getAddress, isAddress, isHex, recoverTypedDataAddress, type Address, type Hex, type LocalAccount } from "viem";
import { randomId, voucherDomain, voucherMessage, voucherTypes } from "./qagent";
import { hexToBytes, sha256, stringToHex, toHex } from "viem";
import { decodeWebAuthnSig, encodeWebAuthnSig, verifyPasskeyVoucher, voucherDigest } from "./passkey";

/**
 * Offline vouchers.
 *
 * A rider's phone (the line's issuer) signs a voucher with no connection. The merchant's phone
 * checks it with no connection, against the line it cached the last time it was online. Later,
 * anyone submits it to QAgentVault.redeem(), and the money goes to the merchant.
 *
 * Offline acceptance is based on this phone's cached line and this phone's locally saved accepted
 * queue. It conservatively subtracts this local queue, but cannot observe vouchers accepted on a
 * different offline device; cross-device double-spend prevention requires network coordination or
 * separately allocated on-chain limits. Settlement still enforces the line limit and pays only its
 * merchant, but goods handed over on another phone can exceed what is ultimately redeemable.
 */
export interface Voucher {
  chainId: number;
  vault: Address;
  merchant: Address;
  amount: bigint;
  voucherId: Hex;
  issuedAt: number;
  /** The line this voucher draws on (QAgentVault.lines(merchant).id). */
  lineId: number;
  /** EIP-3009 window: the vault redeems it only while validAfter < block.timestamp < validBefore. */
  validAfter: number;
  validBefore: number;
  signature: Hex;
}

/** What the merchant caches about its line while online. */
export interface CachedLine {
  chainId: number;
  vault: Address;
  merchant: Address;
  issuer: Address;
  /** Set when the issuer is a passkey (QAgentVault.passkeys(issuer)). */
  passkey?: { x: Hex; y: Hex };
  lineId: number;
  limit: bigint;
  redeemed: bigint;
  expiresAt: number;
  fetchedAt: number;
  /** The owner reported the rider's phone lost (QAgentVault.issuerRevoked). Vouchers still pay out. */
  riderLost?: boolean;
}

/**
 * Where an offline authorization is in its life, store-and-forward style:
 *   signed (rider's phone) → queued (merchant accepted, stored) → relayed (transaction sent)
 *   → settled (the vault paid). Or it ends as expired (its validBefore passed while queued) or
 *   rejected (the relayer or the vault refused it).
 */
export type SettlementStatus = "signed" | "queued" | "relayed" | "settled" | "expired" | "rejected";
export const SETTLEMENT_STEPS = ["signed", "queued", "relayed", "settled"] as const;

/** A voucher the merchant has accepted, and how far it has got. */
export interface AcceptedVoucher {
  voucher: Voucher;
  acceptedAt: number;
  status: Exclude<SettlementStatus, "signed">;
  txHash?: Hex;
  /** Why it was rejected, or why the last try to redeem it failed (it stays queued). */
  error?: string;
}

/** Still counts against the line: accepted, not settled, not dead. */
export const isOutstanding = (a: AcceptedVoucher) => a.status === "queued" || a.status === "relayed";

/**
 * Accepted vouchers as saved by any version of the app. Older versions used
 * pending / redeemed / failed; those map to queued / settled / rejected.
 */
export function migrateAccepted(list: unknown): AcceptedVoucher[] {
  if (!Array.isArray(list)) return [];
  const legacy: Record<string, AcceptedVoucher["status"]> = { pending: "queued", redeemed: "settled", failed: "rejected" };
  return list
    .filter((a): a is AcceptedVoucher => Boolean(a && typeof a === "object" && (a as AcceptedVoucher).voucher))
    .map((a) => ({ ...a, status: legacy[a.status as string] ?? a.status }));
}

/**
 * The status to show right now: a queued voucher whose window has closed is expired, even if no
 * one has written that down yet. (A relayed one may still settle: its transaction was sent in time.)
 */
export function currentStatus(a: AcceptedVoucher, now: number): AcceptedVoucher["status"] {
  if (a.status === "queued" && typeof a.voucher.validBefore === "number" && now >= a.voucher.validBefore) return "expired";
  return a.status;
}

const PREFIX = "qav1.";

/** Leave this long before the line expires to get back online and redeem. */
export const REDEEM_MARGIN_SECONDS = 6 * 3600;

/** How far a phone's clock may be ahead before a voucher counts as dated in the future. */
const CLOCK_SKEW_SECONDS = 600;

export interface SignVoucherArgs {
  chainId: number;
  vault: Address;
  merchant: Address;
  amount: bigint;
  lineId: number;
  /**
   * Last moment (exclusive) the vault will redeem it. Use the line's own end (`expiresAt`): a
   * voucher can't settle after its line ends anyway, and a shorter window only makes the merchant
   * rush. A rider phone caches it next to the line id.
   */
  validBefore: number;
  /** First moment (exclusive) it can be redeemed. Default 0: right away. */
  validAfter?: number;
  now?: number;
}

/** The unsigned voucher `args` describe, with a fresh random id. */
export function voucherFields(args: SignVoucherArgs): Omit<Voucher, "signature"> {
  return {
    chainId: args.chainId,
    vault: args.vault,
    merchant: args.merchant,
    amount: args.amount,
    voucherId: randomId(),
    issuedAt: args.now ?? Math.floor(Date.now() / 1000),
    lineId: args.lineId,
    validAfter: args.validAfter ?? 0,
    validBefore: args.validBefore,
  };
}

export async function signVoucher(issuer: LocalAccount, args: SignVoucherArgs): Promise<Voucher> {
  const base = voucherFields(args);
  const signature = await issuer.signTypedData({
    domain: voucherDomain(base.chainId, base.vault),
    types: voucherTypes,
    primaryType: "Voucher",
    message: voucherMessage(base),
  });
  return { ...base, signature };
}

function b64url(s: string): string {
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(s: string): string {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  return atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

/** Compact text form, for a QR code or a message. */
export function encodeVoucher(v: Voucher): string {
  const base = { c: v.chainId, v: v.vault, m: v.merchant, a: v.amount.toString(), i: v.voucherId, t: v.issuedAt, l: v.lineId, va: v.validAfter, vb: v.validBefore };
  // A passkey signature is ABI-encoded for the contract. In the text form, carry only what can't be
  // rebuilt, so the QR code stays easy to scan: the rpId hash comes from the origin's host, and the
  // challenge is the voucher's own digest.
  const w = decodeWebAuthnSig(v.signature);
  let sig: Record<string, unknown> = { s: v.signature };
  if (w) {
    const challenge = bytesToB64url(hexToBytes(voucherDigest(v)));
    const host = originHost(w.clientDataJSON);
    const template = w.clientDataJSON.replace(`"challenge":"${challenge}"`, '"challenge":"*"');
    if (host && w.authenticatorData.slice(0, 66).toLowerCase() === sha256(stringToHex(host)) && template !== w.clientDataJSON) {
      sig = { p: [w.authenticatorData.slice(66), template, bigToB64url(w.r), bigToB64url(w.s)] };
    } else {
      sig = { w: [w.authenticatorData, w.clientDataJSON, toHex(w.r), toHex(w.s)] };
    }
  }
  return PREFIX + b64url(JSON.stringify({ ...base, ...sig }));
}

function bytesToB64url(b: Uint8Array): string {
  return b64url(String.fromCharCode(...b));
}
function bigToB64url(n: bigint): string {
  return bytesToB64url(hexToBytes(toHex(n, { size: 32 })));
}
function b64urlToBig(s: string): bigint {
  return BigInt(toHex(Uint8Array.from(unb64url(s), (c) => c.charCodeAt(0))));
}
function originHost(json: string): string | null {
  try {
    return new URL((JSON.parse(json) as { origin: string }).origin).hostname;
  } catch {
    return null;
  }
}

/** Rebuild the ABI-encoded passkey signature from its text form. */
function passkeySigFromText(o: Record<string, unknown>, v: Omit<Voucher, "signature">): Hex | null {
  try {
    if (Array.isArray(o.p) && o.p.length === 4) {
      const [tail, template, r, s] = o.p as unknown[];
      if (typeof tail !== "string" || !/^[0-9a-fA-F]{10,200}$/.test(tail) || typeof template !== "string" || template.length > 1024) return null;
      if (typeof r !== "string" || typeof s !== "string") return null;
      const host = originHost(template);
      if (!host) return null;
      const json = template.replace('"challenge":"*"', `"challenge":"${bytesToB64url(hexToBytes(voucherDigest(v)))}"`);
      const authenticatorData = `${sha256(stringToHex(host))}${tail}` as Hex;
      return encodeWebAuthnSig({ authenticatorData, clientDataJSON: json, r: b64urlToBig(r), s: b64urlToBig(s) });
    }
    if (Array.isArray(o.w) && o.w.length === 4) {
      const [a, j, r, s] = o.w as unknown[];
      if (typeof a !== "string" || !isHex(a) || typeof j !== "string" || j.length > 1024) return null;
      if (typeof r !== "string" || !isHex(r) || typeof s !== "string" || !isHex(s)) return null;
      return encodeWebAuthnSig({ authenticatorData: a, clientDataJSON: j, r: BigInt(r), s: BigInt(s) });
    }
  } catch {
    return null;
  }
  return null;
}

export class VoucherFormatError extends Error {}

const isUint64 = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function decodeVoucher(code: string): Voucher {
  const trimmed = code.trim();
  if (!trimmed.startsWith(PREFIX)) throw new VoucherFormatError("This isn't a QAgent voucher. Ask the rider to show the QR from their Pay page, or paste the whole code starting with qav1.");
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(unb64url(trimmed.slice(PREFIX.length)));
  } catch {
    throw new VoucherFormatError("The voucher is damaged. Scan it again.");
  }
  const ok =
    typeof o.c === "number" &&
    typeof o.v === "string" && isAddress(o.v) &&
    typeof o.m === "string" && isAddress(o.m) &&
    typeof o.a === "string" && /^\d{1,30}$/.test(o.a) &&
    typeof o.i === "string" && isHex(o.i) && o.i.length === 66 &&
    typeof o.t === "number" &&
    typeof o.l === "number" && Number.isSafeInteger(o.l) && o.l > 0 &&
    isUint64(o.va) && isUint64(o.vb);
  if (!ok) {
    // Signed before vouchers carried a validity window: the vault can't redeem those any more.
    if (o.va === undefined && o.vb === undefined && typeof o.i === "string") {
      throw new VoucherFormatError("This voucher was made by an older version of the app. Ask the rider to sign a new one.");
    }
    throw new VoucherFormatError("The voucher is damaged. Scan it again.");
  }
  const fields = {
    chainId: o.c as number,
    vault: getAddress(o.v as string),
    merchant: getAddress(o.m as string),
    amount: BigInt(o.a as string),
    voucherId: o.i as Hex,
    issuedAt: o.t as number,
    lineId: o.l as number,
    validAfter: o.va as number,
    validBefore: o.vb as number,
  };
  const signature = o.p !== undefined || o.w !== undefined ? passkeySigFromText(o, fields) : typeof o.s === "string" && isHex(o.s) ? o.s : null;
  if (!signature) throw new VoucherFormatError("The voucher is damaged. Scan it again.");
  return { ...fields, signature };
}

export async function voucherSigner(v: Voucher): Promise<Address> {
  return recoverTypedDataAddress({
    domain: voucherDomain(v.chainId, v.vault),
    types: voucherTypes,
    primaryType: "Voucher",
    message: voucherMessage(v),
    signature: v.signature,
  });
}

/** How much the merchant can still safely accept on its cached line. */
export function spendableOffline(line: CachedLine, accepted: AcceptedVoucher[]): bigint {
  const pending = accepted
    .filter(isOutstanding)
    .reduce((sum, a) => sum + a.voucher.amount, 0n);
  const left = line.limit - line.redeemed - pending;
  return left > 0n ? left : 0n;
}

export type OfflineCheck =
  | { ok: true; signer: Address; leftAfter: bigint }
  | { ok: false; reason: string };

/** Everything the merchant's phone checks before handing over goods, with no connection. */
export async function checkVoucherOffline(
  v: Voucher,
  line: CachedLine | undefined,
  accepted: AcceptedVoucher[],
  now: number,
  expectedOrigin: string,
): Promise<OfflineCheck> {
  if (!line) return { ok: false, reason: "No credit line saved on this phone. Go online once and sync it." };
  if (v.chainId !== line.chainId || getAddress(v.vault) !== getAddress(line.vault)) {
    return { ok: false, reason: "This voucher is for a different vault or network." };
  }
  if (getAddress(v.merchant) !== getAddress(line.merchant)) return { ok: false, reason: "This voucher pays a different merchant." };
  if (v.lineId !== line.lineId) {
    return { ok: false, reason: "This voucher is for an older or newer credit line. Ask the rider to sync, or sync yours online." };
  }
  if (v.amount <= 0n) return { ok: false, reason: "The amount is zero." };
  if (now > line.expiresAt - REDEEM_MARGIN_SECONDS) {
    return { ok: false, reason: "The credit line ends too soon to redeem this voucher safely." };
  }
  if (v.issuedAt > now + CLOCK_SKEW_SECONDS) return { ok: false, reason: "The voucher is dated in the future. Check the rider's phone clock." };
  if (v.validBefore <= v.validAfter) return { ok: false, reason: "The voucher's time window is empty, so it can never be redeemed." };
  if (v.validBefore > line.expiresAt) {
    return { ok: false, reason: "VoucherLineExpiryMismatch: this voucher expires after its credit line. Ask the rider to sign a voucher that ends by the line expiry." };
  }
  if (v.validAfter > now + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "This voucher only becomes valid later. Ask the rider for one that is valid now." };
  }
  if (now >= v.validBefore - REDEEM_MARGIN_SECONDS) {
    return { ok: false, reason: "This voucher expires too soon to redeem safely. Ask the rider to sign a new one." };
  }
  if (accepted.some((a) => a.voucher.voucherId.toLowerCase() === v.voucherId.toLowerCase())) {
    return { ok: false, reason: "You already accepted this voucher." };
  }
  let signer: Address;
  if (line.passkey) {
    if (!verifyPasskeyVoucher(v, line.passkey, expectedOrigin)) {
      return { ok: false, reason: "This voucher wasn't signed by the rider's passkey for your line." };
    }
    signer = getAddress(line.issuer);
  } else {
    try {
      signer = await voucherSigner(v);
    } catch {
      return { ok: false, reason: "The signature is invalid." };
    }
    if (signer !== getAddress(line.issuer)) return { ok: false, reason: "This voucher wasn't signed by the rider for your line." };
  }
  const left = spendableOffline(line, accepted);
  if (v.amount > left) return { ok: false, reason: "Not enough left on the line for this amount." };
  return { ok: true, signer, leftAfter: left - v.amount };
}

/** Arguments for QAgentVault.redeem(). */
export function redeemArgs(v: Voucher) {
  return [voucherMessage(v), v.signature] as const;
}

/**
 * Arguments for QAgentVault.redeemBatch(): settle a merchant's whole queue in one transaction.
 * A voucher that fails on-chain is skipped (event SettlementRejected) without sinking the rest.
 */
export function redeemBatchArgs(vs: readonly Voucher[]) {
  return [vs.map(voucherMessage), vs.map((v) => v.signature)] as const;
}

/** Whether the vault would still accept the voucher's window at `now` (unix seconds). */
export function voucherWindowState(v: Pick<Voucher, "validAfter" | "validBefore">, now: number): "early" | "open" | "expired" {
  if (now <= v.validAfter) return "early";
  if (now >= v.validBefore) return "expired";
  return "open";
}
