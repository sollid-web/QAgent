// Phone notifications to the owner (Web Push), with no third-party service and no library:
// payloads are encrypted for each phone (RFC 8291, aes128gcm) and signed with the agent's VAPID
// key (RFC 8292), all with WebCrypto, so this runs as-is in the Worker.
//
// The VAPID key is generated on first use and kept in the database (config 'vapid'). It only lets
// this agent send to phones that subscribed to it; it can't move money or sign anything else.
// Only the vault's owner can subscribe a phone: the subscription carries an owner signature.

import { type Address, type Hex, type PublicClient } from "viem";
import { alertConsentMessage, qagentVaultAbi } from "@aevum-kit/aevum";
import type { Database } from "./db";

export interface PushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

// ---------- base64url ----------

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

const enc = new TextEncoder();
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", buf(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, buf(data)));
}

// ---------- the agent's VAPID key ----------

export interface Vapid {
  privateKey: CryptoKey;
  /** Uncompressed P-256 point, base64url: what browsers take as applicationServerKey. */
  publicKey: string;
}

let cached: Vapid | null = null;

export async function vapid(db: Database): Promise<Vapid> {
  if (cached) return cached;
  let row = await db.prepare("SELECT value FROM config WHERE key = 'vapid'").first<{ value: string }>();
  if (!row) {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    // INSERT OR IGNORE: if two isolates race, both end up using whichever key landed first.
    await db.prepare("INSERT OR IGNORE INTO config (key, value, updated_at) VALUES ('vapid', ?, ?)").bind(JSON.stringify(jwk), Math.floor(Date.now() / 1000)).run();
    row = await db.prepare("SELECT value FROM config WHERE key = 'vapid'").first<{ value: string }>();
  }
  const jwk = JSON.parse(row!.value) as JsonWebKey;
  const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const publicKey = b64u(concat(new Uint8Array([4]), unb64u(jwk.x!), unb64u(jwk.y!)));
  cached = { privateKey, publicKey };
  return cached;
}

/** The VAPID JWT for one push service (its origin is the audience). */
async function vapidAuth(v: Vapid, endpoint: string, subject: string): Promise<string> {
  const header = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const unsigned = `${header}.${claims}`;
  // WebCrypto's ECDSA signature is already r||s (64 bytes), which is what JWT's ES256 wants.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.privateKey, buf(enc.encode(unsigned))));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${v.publicKey}`;
}

// ---------- RFC 8291 payload encryption ----------

export async function encryptPayload(sub: PushSubscriptionJSON, plaintext: Uint8Array, salt = crypto.getRandomValues(new Uint8Array(16))): Promise<Uint8Array> {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const local = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", buf(uaPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));

  // IKM = HKDF(auth_secret, ecdh, "WebPush: info" || 0 || ua_public || as_public, 32)
  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  // CEK and nonce from HKDF(salt, IKM)
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const key = await crypto.subtle.importKey("raw", buf(cek), "AES-GCM", false, ["encrypt"]);
  // One record: the payload then the 0x02 "last record" delimiter.
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(nonce) }, key, buf(concat(plaintext, new Uint8Array([2])))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

/** Send one notification. Returns the push service's HTTP status (201 = accepted). */
export async function sendPush(
  db: Database,
  sub: PushSubscriptionJSON,
  msg: PushMessage,
  opts: { subject?: string; fetchFn?: typeof fetch; ttl?: number } = {},
): Promise<number> {
  const v = await vapid(db);
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(msg)));
  const res = await (opts.fetchFn ?? fetch)(sub.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidAuth(v, sub.endpoint, opts.subject ?? "https://qagent-testnet.vercel.app"),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(opts.ttl ?? 86400),
      urgency: "high",
      ...(msg.tag ? { topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) } : {}),
    },
    body: buf(body),
  });
  return res.status;
}

// ---------- subscriptions (owner only) ----------

export { alertConsentMessage as consentMessage };

export function validSubscription(s: unknown): s is PushSubscriptionJSON {
  const x = s as PushSubscriptionJSON;
  if (!x || typeof x.endpoint !== "string" || !x.keys || typeof x.keys.p256dh !== "string" || typeof x.keys.auth !== "string") return false;
  try {
    const u = new URL(x.endpoint);
    if (u.protocol !== "https:" || x.endpoint.length > 1000) return false;
    return unb64u(x.keys.p256dh).length === 65 && unb64u(x.keys.auth).length === 16;
  } catch {
    return false;
  }
}

export async function subscribe(
  db: Database,
  client: PublicClient,
  vault: Address,
  chainId: number,
  body: { subscription?: unknown; address?: string; signature?: string; issuedAt?: number },
  now: number,
): Promise<{ ok: true } | { error: string; status: number }> {
  if (!validSubscription(body.subscription)) return { error: "This browser's notification details didn't come through. Refresh the page and try again.", status: 400 };
  if (typeof body.issuedAt !== "number" || Math.abs(now - body.issuedAt) > 600) return { error: "That signature is too old. Tap the button again and sign the new message.", status: 400 };
  if (typeof body.address !== "string" || typeof body.signature !== "string") return { error: "The owner's signature is missing. Tap the button again and sign in your wallet.", status: 400 };
  const owner = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "owner" });
  if (owner.toLowerCase() !== body.address.toLowerCase()) return { error: "Only the vault owner can turn on approval alerts. Connect the owner wallet and try again.", status: 403 };
  const message = alertConsentMessage({ vault, chainId, endpoint: body.subscription.endpoint, issuedAt: body.issuedAt });
  // client.verifyMessage also accepts smart-contract wallets (ERC-1271), not just plain keys.
  const ok = await client.verifyMessage({ address: owner, message, signature: body.signature as Hex }).catch(() => false);
  if (!ok) return { error: "The signature doesn't match the owner wallet. Tap the button again and sign with the owner wallet.", status: 403 };
  const s = body.subscription;
  await db
    .prepare(
      `INSERT INTO push_subs (endpoint, p256dh, auth, owner, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, owner = excluded.owner, created_at = excluded.created_at`,
    )
    .bind(s.endpoint, s.keys.p256dh, s.keys.auth, owner.toLowerCase(), now)
    .run();
  return { ok: true };
}

/**
 * Tell every subscribed phone. A phone that unsubscribed or uninstalled (404/410) is forgotten.
 * Never throws: a notification failing must not stop a payment tick.
 */
export async function notifyOwner(db: Database, msg: PushMessage, fetchFn?: typeof fetch): Promise<{ sent: number; failed: number }> {
  const subs = await db.prepare("SELECT endpoint, p256dh, auth FROM push_subs").all<{ endpoint: string; p256dh: string; auth: string }>();
  let sent = 0;
  let failed = 0;
  for (const s of subs.results) {
    try {
      const status = await sendPush(db, { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, msg, { fetchFn });
      if (status === 404 || status === 410) await db.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(s.endpoint).run();
      if (status >= 200 && status < 300) sent++;
      else failed++;
    } catch (e) {
      console.error("push", e);
      failed++;
    }
  }
  return { sent, failed };
}
