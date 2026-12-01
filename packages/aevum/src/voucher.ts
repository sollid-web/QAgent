import { getAddress, isAddress, isHex, recoverTypedDataAddress, type Address, type Hex, type LocalAccount } from "viem";
import { randomId, voucherDomain, voucherTypes } from "./qagent";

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
  return (
    PREFIX +
    b64url(
      JSON.stringify({ c: v.chainId, v: v.vault, m: v.merchant, a: v.amount.toString(), i: v.voucherId, t: v.issuedAt, l: v.lineId, s: v.signature }),
    )
  );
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
    typeof o.l === "number" && Number.isSafeInteger(o.l) && o.l > 0 &&
    typeof o.s === "string" && isHex(o.s);
  if (!ok) throw new VoucherFormatError("The voucher is damaged. Scan it again.");
  return {
    chainId: o.c as number,
    vault: getAddress(o.v as string),
    merchant: getAddress(o.m as string),
    amount: BigInt(o.a as string),
    voucherId: o.i as Hex,
    issuedAt: o.t as number,
    lineId: o.l as number,
    signature: o.s as Hex,
  };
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
  try {
    signer = await voucherSigner(v);
  } catch {
    return { ok: false, reason: "The signature is invalid." };
  }
  if (signer !== getAddress(line.issuer)) return { ok: false, reason: "This voucher wasn't signed by the rider for your line." };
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
