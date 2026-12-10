import { WebAuthnP256 } from "ox";
import {
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  hashTypedData,
  keccak256,
  numberToHex,
  sha256,
  slice,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { voucherDomain, voucherMessage, voucherTypes } from "./qagent";
import { voucherFields, type SignVoucherArgs, type Voucher } from "./voucher";

/**
 * Passkey riders.
 *
 * The rider's key is a passkey: a P-256 key made inside the phone's secure hardware. It never
 * leaves the chip and signs only after the rider's fingerprint, face or screen lock, with or
 * without a connection. QAgentVault checks the WebAuthn signature on-chain (`verifyPasskey`).
 *
 * The issuer address of a passkey is keccak256(x, y)'s last 20 bytes, the same as
 * QAgentVault.passkeyAddress. No ECDSA key can sign for it.
 */
export interface PasskeyRider {
  /** WebAuthn credential id (base64url). */
  credentialId: string;
  x: Hex;
  y: Hex;
  address: Address;
}

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const webAuthnSigType = [
  {
    type: "tuple",
    components: [
      { name: "authenticatorData", type: "bytes" },
      { name: "clientDataJSON", type: "string" },
      { name: "challengeIndex", type: "uint256" },
      { name: "typeIndex", type: "uint256" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
  },
] as const;

export interface WebAuthnSig {
  authenticatorData: Hex;
  clientDataJSON: string;
  r: bigint;
  s: bigint;
}

export function passkeyAddress(x: Hex, y: Hex): Address {
  return getAddress(slice(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [x, y])), 12));
}

/** The text a rider gives the owner: both coordinates, so the owner can register the passkey. */
export function passkeyPublicKey(p: { x: Hex; y: Hex }): Hex {
  return `0x${p.x.slice(2)}${p.y.slice(2)}`;
}

export function parsePasskeyPublicKey(text: string): { x: Hex; y: Hex } | null {
  const t = text.trim();
  if (!/^0x[0-9a-fA-F]{128}$/.test(t)) return null;
  return { x: `0x${t.slice(2, 66)}` as Hex, y: `0x${t.slice(66)}` as Hex };
}

/** The signature bytes QAgentVault.redeem() takes for a passkey line. */
export function encodeWebAuthnSig(w: WebAuthnSig): Hex {
  const s = w.s > P256_N / 2n ? P256_N - w.s : w.s;
  return encodeAbiParameters(webAuthnSigType, [
    {
      authenticatorData: w.authenticatorData,
      clientDataJSON: w.clientDataJSON,
      challengeIndex: BigInt(w.clientDataJSON.indexOf('"challenge"')),
      typeIndex: BigInt(w.clientDataJSON.indexOf('"type"')),
      r: numberToHex(w.r, { size: 32 }),
      s: numberToHex(s, { size: 32 }),
    },
  ]);
}

/** null when `signature` is a plain ECDSA signature. */
export function decodeWebAuthnSig(signature: Hex): WebAuthnSig | null {
  if (signature.length <= 2 + 65 * 2) return null;
  try {
    const [w] = decodeAbiParameters(webAuthnSigType, signature);
    return { authenticatorData: w.authenticatorData, clientDataJSON: w.clientDataJSON, r: BigInt(w.r), s: BigInt(w.s) };
  } catch {
    return null;
  }
}

/** The EIP-712 digest of a voucher: what QAgentVault.voucherDigest returns, and what a passkey signs. */
export function voucherDigest(v: Omit<Voucher, "signature">): Hex {
  return hashTypedData({
    domain: voucherDomain(v.chainId, v.vault),
    types: voucherTypes,
    primaryType: "Voucher",
    message: voucherMessage(v),
  });
}

/** Make the rider's passkey (browser only). Asks for the fingerprint, face or screen lock. */
export async function createPasskeyRider(name: string): Promise<PasskeyRider> {
  const cred = await WebAuthnP256.createCredential({ name });
  const x = numberToHex(cred.publicKey.x, { size: 32 });
  const y = numberToHex(cred.publicKey.y, { size: 32 });
  return { credentialId: cred.id, x, y, address: passkeyAddress(x, y) };
}

/** Sign a voucher with the passkey (browser only, works offline). */
export async function signVoucherWithPasskey(rider: PasskeyRider, args: SignVoucherArgs): Promise<Voucher> {
  const base = voucherFields(args);
  const { metadata, signature } = await WebAuthnP256.sign({
    credentialId: rider.credentialId,
    challenge: voucherDigest(base),
    userVerification: "required",
  });
  return {
    ...base,
    signature: encodeWebAuthnSig({ authenticatorData: metadata.authenticatorData, clientDataJSON: metadata.clientDataJSON, r: signature.r, s: signature.s }),
  };
}

/** The same check QAgentVault.verifyPasskey does, for the merchant's phone with no connection. */
export function verifyPasskeyVoucher(v: Voucher, key: { x: Hex; y: Hex }, expectedOrigin: string): boolean {
  const w = decodeWebAuthnSig(v.signature);
  if (!w) return false;
  try {
    const origin = new URL(expectedOrigin);
    if (origin.origin !== expectedOrigin || (origin.protocol !== "https:" && origin.hostname !== "localhost")) return false;
    const clientData = JSON.parse(w.clientDataJSON) as { type?: unknown; origin?: unknown; crossOrigin?: unknown };
    if (clientData.type !== "webauthn.get" || clientData.origin !== expectedOrigin || clientData.crossOrigin !== false) return false;
    const rpIdHash = sha256(stringToHex(origin.hostname));
    if (w.authenticatorData.slice(0, 66).toLowerCase() !== rpIdHash.toLowerCase()) return false;
    return WebAuthnP256.verify({
      challenge: voucherDigest(v),
      publicKey: { prefix: 4, x: BigInt(key.x), y: BigInt(key.y) },
      signature: { r: w.r, s: w.s > P256_N / 2n ? P256_N - w.s : w.s },
      metadata: {
        authenticatorData: w.authenticatorData,
        clientDataJSON: w.clientDataJSON,
        challengeIndex: w.clientDataJSON.indexOf('"challenge"'),
        typeIndex: w.clientDataJSON.indexOf('"type"'),
        userVerificationRequired: true,
      },
    });
  } catch {
    return false;
  }
}
