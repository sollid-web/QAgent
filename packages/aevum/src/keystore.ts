import { getAddress, isHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * A rider's voucher key, encrypted with a PIN or passphrase, for keeping in browser storage.
 *
 * PBKDF2-SHA256 (310,000 iterations) turns the PIN into an AES-256-GCM key; AES-GCM encrypts the
 * private key and detects tampering or a wrong PIN. It uses WebCrypto only, so it works offline.
 *
 * What this protects against: someone who picks up an unlocked phone, opens the browser and tries
 * to sign vouchers, or a casual look through browser storage. What it doesn't: an attacker who
 * copies the storage and brute-forces a short PIN offline. That's why lines stay small, and why a
 * longer passphrase is better than six digits.
 */
export interface SealedKey {
  v: 1;
  address: Address; // public, so the app can show it while locked
  salt: string; // base64
  iv: string; // base64
  ct: string; // base64: AES-GCM(privateKey hex)
  iterations: number;
}

export const PIN_ITERATIONS = 310_000;
export const MIN_PIN_LENGTH = 6;

export class WrongPinError extends Error {
  constructor() {
    super("Wrong PIN.");
  }
}

export function pinProblem(pin: string): string | null {
  if (pin.length < MIN_PIN_LENGTH) return `Use at least ${MIN_PIN_LENGTH} characters.`;
  if (/^(\d)\1+$/.test(pin)) return "Don't use the same digit repeated.";
  if ("0123456789".includes(pin) || "9876543210".includes(pin)) return "Don't use a simple sequence.";
  return null;
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(pin: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealKey(privateKey: Hex, pin: string, iterations = PIN_ITERATIONS): Promise<SealedKey> {
  const problem = pinProblem(pin);
  if (problem) throw new Error(problem);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pin, salt, iterations);
  const address = privateKeyToAccount(privateKey).address;
  // The address is bound in as associated data: swapping in another sealed key's address fails.
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: new TextEncoder().encode(address) },
      key,
      new TextEncoder().encode(privateKey),
    ),
  );
  return { v: 1, address, salt: b64(salt), iv: b64(iv), ct: b64(ct), iterations };
}

export async function unsealKey(sealed: SealedKey, pin: string): Promise<Hex> {
  const key = await deriveKey(pin, unb64(sealed.salt), sealed.iterations);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(sealed.iv) as BufferSource, additionalData: new TextEncoder().encode(sealed.address) },
      key,
      unb64(sealed.ct) as BufferSource,
    );
  } catch {
    throw new WrongPinError();
  }
  const pk = new TextDecoder().decode(plain);
  if (!isHex(pk) || pk.length !== 66 || getAddress(privateKeyToAccount(pk as Hex).address) !== getAddress(sealed.address)) {
    throw new WrongPinError();
  }
  return pk as Hex;
}

export function isSealedKey(x: unknown): x is SealedKey {
  const o = x as Partial<SealedKey> | null;
  return (
    !!o &&
    o.v === 1 &&
    typeof o.address === "string" &&
    typeof o.salt === "string" &&
    typeof o.iv === "string" &&
    typeof o.ct === "string" &&
    typeof o.iterations === "number"
  );
}
