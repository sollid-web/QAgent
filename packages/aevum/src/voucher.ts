import { getAddress, isAddress, isHex, recoverTypedDataAddress, type Address, type Hex, type LocalAccount } from "viem";
import { randomId, voucherDomain, voucherTypes } from "./qagent";
import { hexToBytes, sha256, stringToHex, toHex } from "viem";
import { decodeWebAuthnSig, encodeWebAuthnSig, verifyPasskeyVoucher, voucherDigest } from "./passkey";

/**
 * Offline vouchers.
 *
 * A rider's phone (the line's issuer) signs a voucher with no connection. The merchant's phone
 * checks it with no connection, against the line it cached the last time it was online. Later,
 * anyone submits it to QAgentVault.redeem(), and the money goes to the merchant.
 *
 * Why the merchant can trust it offline: a line pays only its own merchant, and the vault holds
 * the line's money in reserve until it expires. So the merchant only has to make sure the vouchers
 * IT has accepted fit in what was left on the line. Even if the issuer also redeems vouchers the
 * merchant never saw, those pay the merchant too, so the merchant always receives at least the
 * total it accepted.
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
}

/** A voucher the merchant has accepted and not yet seen settle on-chain. */
export interface AcceptedVoucher {
  voucher: Voucher;
  acceptedAt: number;
  status: "pending" | "redeemed" | "failed";
  txHash?: Hex;
  error?: string;
}

const PREFIX = "qav1.";

/** Leave this long before the line expires to get back online and redeem. */
export const REDEEM_MARGIN_SECONDS = 6 * 3600;

export async function signVoucher(
  issuer: LocalAccount,
  args: { chainId: number; vault: Address; merchant: Address; amount: bigint; lineId: number; now?: number },
): Promise<Voucher> {
  const issuedAt = args.now ?? Math.floor(Date.now() / 1000);
  const voucherId = randomId();
  const signature = await issuer.signTypedData({
    domain: voucherDomain(args.chainId, args.vault),
    types: voucherTypes,
    primaryType: "Voucher",
    message: { merchant: args.merchant, amount: args.amount, voucherId, issuedAt: BigInt(issuedAt), lineId: BigInt(args.lineId) },
  });
  return { chainId: args.chainId, vault: args.vault, merchant: args.merchant, amount: args.amount, voucherId, issuedAt, lineId: args.lineId, signature };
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
  const base = { c: v.chainId, v: v.vault, m: v.merchant, a: v.amount.toString(), i: v.voucherId, t: v.issuedAt, l: v.lineId };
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

export function decodeVoucher(code: string): Voucher {
  const trimmed = code.trim();
  if (!trimmed.startsWith(PREFIX)) throw new VoucherFormatError("This isn't a QAgent voucher.");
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
    typeof o.l === "number" && Number.isSafeInteger(o.l) && o.l > 0;
  if (!ok) throw new VoucherFormatError("The voucher is damaged. Scan it again.");
  const fields = {
    chainId: o.c as number,
    vault: getAddress(o.v as string),
    merchant: getAddress(o.m as string),
    amount: BigInt(o.a as string),
    voucherId: o.i as Hex,
    issuedAt: o.t as number,
    lineId: o.l as number,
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
    message: { merchant: v.merchant, amount: v.amount, voucherId: v.voucherId, issuedAt: BigInt(v.issuedAt), lineId: BigInt(v.lineId) },
    signature: v.signature,
  });
}

/** How much the merchant can still safely accept on its cached line. */
export function spendableOffline(line: CachedLine, accepted: AcceptedVoucher[]): bigint {
  const pending = accepted
    .filter((a) => a.status === "pending")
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
  if (v.issuedAt > now + 600) return { ok: false, reason: "The voucher is dated in the future. Check the rider's phone clock." };
  if (accepted.some((a) => a.voucher.voucherId.toLowerCase() === v.voucherId.toLowerCase())) {
    return { ok: false, reason: "You already accepted this voucher." };
  }
  let signer: Address;
  if (line.passkey) {
    if (!verifyPasskeyVoucher(v, line.passkey)) {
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
  return [
    { merchant: v.merchant, amount: v.amount, voucherId: v.voucherId, issuedAt: BigInt(v.issuedAt), lineId: BigInt(v.lineId) },
    v.signature,
  ] as const;
}
