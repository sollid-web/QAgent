// Phone alerts: the payload a phone gets decrypts to what was sent (RFC 8291), the VAPID token
// verifies against the agent's public key (RFC 8292), only the owner can subscribe a phone, and a
// payment that needs approval sends an alert.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { webcrypto as wc } from "node:crypto";
import { payeeNameHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { handle, runTick, type Env } from "../src/index";
import { b64u, consentMessage, encryptPayload, sendPush, unb64u, vapid } from "../src/push";
import { addr, clients, deploy, KEYS, memoryDb, startAnvil } from "./helpers";

const subtle = wc.subtle as unknown as SubtleCrypto;
const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const cat = (...p: Uint8Array[]) => {
  const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of p) (o.set(x, i), (i += x.length));
  return o;
};
const hmac = async (k: Uint8Array, d: Uint8Array) =>
  new Uint8Array(await subtle.sign("HMAC", await subtle.importKey("raw", buf(k), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), buf(d)));

/** A pretend phone: a P-256 key pair and auth secret, as a browser's PushManager makes. */
async function phone() {
  const pair = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const pub = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const auth = wc.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: "https://push.example.test/send/abc123", keys: { p256dh: b64u(pub), auth: b64u(auth) } };
  /** Decrypt as the browser would (RFC 8291 §3). */
  const decrypt = async (body: Uint8Array) => {
    const salt = body.slice(0, 16);
    const idlen = body[20];
    const asPub = body.slice(21, 21 + idlen);
    const ct = body.slice(21 + idlen);
    const asKey = await subtle.importKey("raw", buf(asPub), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const ecdh = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: asKey }, pair.privateKey, 256));
    const enc = new TextEncoder();
    const ikm = await hmac(await hmac(auth, ecdh), cat(enc.encode("WebPush: info\0"), pub, asPub, new Uint8Array([1])));
    const prk = await hmac(salt, ikm);
    const cek = (await hmac(prk, cat(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
    const nonce = (await hmac(prk, cat(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);
    const key = await subtle.importKey("raw", buf(cek), "AES-GCM", false, ["decrypt"]);
    const pt = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: buf(nonce) }, key, buf(ct)));
    assert.equal(pt[pt.length - 1], 2, "last-record delimiter");
    return JSON.parse(new TextDecoder().decode(pt.slice(0, -1)));
  };
  return { sub, decrypt };
}

describe("web push, offline", () => {
  it("a phone can decrypt what the agent sends", async () => {
    const p = await phone();
    const body = await encryptPayload(p.sub, new TextEncoder().encode(JSON.stringify({ title: "Approval needed", body: "INV-1" })));
    assert.deepEqual(await p.decrypt(body), { title: "Approval needed", body: "INV-1" });
  });

  it("the VAPID token is signed by the agent's key, for the push service's origin", async () => {
    const db = memoryDb();
    const p = await phone();
    let seen: { url: string; headers: Record<string, string>; body: Uint8Array } | null = null;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string>, body: new Uint8Array(init.body as ArrayBuffer) };
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    assert.equal(await sendPush(db, p.sub, { title: "t", body: "b", url: "/" }, { fetchFn }), 201);
    const h = seen!.headers;
    assert.equal(h["content-encoding"], "aes128gcm");
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h.authorization)!;
    assert.ok(m, h.authorization);
    const claims = JSON.parse(Buffer.from(m[2], "base64url").toString());
    assert.equal(claims.aud, "https://push.example.test");
    assert.ok(claims.exp > Date.now() / 1000);
    assert.equal(m[4], (await vapid(db)).publicKey);
    const key = await subtle.importKey("raw", buf(unb64u(m[4])), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    assert.ok(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, buf(unb64u(m[3])), buf(new TextEncoder().encode(`${m[1]}.${m[2]}`))));
    assert.deepEqual(await p.decrypt(seen!.body), { title: "t", body: "b", url: "/" });
  });
});

describe("approval alerts, against a local chain", () => {
  let anvil: ChildProcess;
  let env: Env;
  let vault: `0x${string}`;
  const c = clients();
  const sent: Uint8Array[] = [];
  const realFetch = globalThis.fetch;
  let me: Awaited<ReturnType<typeof phone>>;

  const post = (path: string, body: unknown, token?: string) =>
    handle(new Request(`http://agent${path}`, { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }), env);
  const signedBody = async (key: `0x${string}`, issuedAt = Math.floor(Date.now() / 1000)) => {
    const account = c.wallet(key).account;
    const signature = await c.wallet(key).signMessage({ message: consentMessage({ vault, chainId: 31337, endpoint: me.sub.endpoint, issuedAt }) });
    return { subscription: me.sub, address: account.address, signature, issuedAt };
  };

  before(async () => {
    anvil = await startAnvil();
    ({ vault } = await deploy());
    env = { DB: memoryDb(), RPC_URL: "http://127.0.0.1:8546", CHAIN_ID: "31337", VAULT_ADDRESS: vault, ADMIN_TOKEN: "admin", DAEMON_SECRET: "tick", AGENT_PRIVATE_KEY: KEYS.agent };
    for (const [fn, args] of [
      ["setAgent", [addr(KEYS.agent), true]],
      ["setPayee", [addr(KEYS.supplier), payeeNameHash("Adebayo Foods Ltd"), 0n, true]],
    ] as const) {
      const hash = await c.wallet(KEYS.owner).writeContract({ address: vault, abi: qagentVaultAbi, functionName: fn as never, args: args as never });
      await c.public.waitForTransactionReceipt({ hash });
    }
    me = await phone();
    // Push services are on the internet; catch calls to the pretend one, let the chain RPC through.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("https://push.example.test/")) {
        sent.push(new Uint8Array(init!.body as ArrayBuffer));
        return new Response(null, { status: 201 });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
    anvil?.kill();
  });

  it("only the owner's signature turns alerts on", async () => {
    assert.equal((await post("/api/push/subscribe", await signedBody(KEYS.attacker))).status, 403);
    const forged = { ...(await signedBody(KEYS.attacker)), address: addr(KEYS.owner) };
    assert.equal((await post("/api/push/subscribe", forged)).status, 403);
    assert.equal((await post("/api/push/subscribe", await signedBody(KEYS.owner, Math.floor(Date.now() / 1000) - 3600))).status, 400, "old signature");
    assert.equal((await post("/api/push/subscribe", await signedBody(KEYS.owner))).status, 201);
    const s = (await (await post("/api/push/status", { endpoint: me.sub.endpoint })).json()) as { subscribed: boolean };
    assert.equal(s.subscribed, true);
  });

  it("a test notification reaches the phone", async () => {
    assert.equal((await post("/api/push/test", { endpoint: me.sub.endpoint })).status, 200);
    assert.equal((await me.decrypt(sent.at(-1)!)).title, "QAgent alerts are on");
  });

  it("a payment above the approval threshold alerts the owner's phone", async () => {
    const before = sent.length;
    const res = await post("/api/invoices", { ref: "INV-BIG-1", payee_name: "Adebayo Foods Ltd", pay_to: addr(KEYS.supplier), amount: "150" }, "admin");
    assert.equal(res.status, 201, await res.clone().text());
    const r = await runTick(env, "test");
    assert.equal(r.queuedForApproval, 1, r.outcome);
    assert.equal(sent.length, before + 1);
    const msg = await me.decrypt(sent.at(-1)!);
    assert.equal(msg.title, "Approval needed");
    assert.match(msg.body, /INV-BIG-1: 150 tUSD8 to Adebayo Foods Ltd/);
  });

  it("a payment to a swapped wallet alerts the owner too", async () => {
    const before = sent.length;
    await post("/api/invoices", { ref: "INV-SWAP-1", payee_name: "Adebayo Foods Ltd", pay_to: addr(KEYS.attacker), amount: "5" }, "admin");
    await runTick(env, "test");
    assert.equal(sent.length, before + 1);
    assert.equal((await me.decrypt(sent.at(-1)!)).title, "Payment blocked");
  });

  it("turning alerts off forgets the phone", async () => {
    await post("/api/push/unsubscribe", { endpoint: me.sub.endpoint });
    const s = (await (await post("/api/push/status", { endpoint: me.sub.endpoint })).json()) as { subscribed: boolean };
    assert.equal(s.subscribed, false);
  });
});
