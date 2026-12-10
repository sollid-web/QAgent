import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { Base64, Bytes, Hash, Hex as OxHex, P256 } from "ox";
import { numberToHex, type Address, type Hex } from "viem";
import {
  checkVoucherOffline,
  decodeVoucher,
  decodeWebAuthnSig,
  encodeVoucher,
  encodeWebAuthnSig,
  parsePasskeyPublicKey,
  passkeyAddress,
  passkeyPublicKey,
  qagentVaultAbi,
  randomId,
  redeemArgs,
  verifyPasskeyVoucher,
  voucherDigest,
  type CachedLine,
  type Voucher,
} from "@aevum-kit/aevum";
import { addr, clients, deploy, KEYS, startAnvil } from "./helpers";

/** A software stand-in for the phone's authenticator: what navigator.credentials.get() returns. */
function fakePasskey() {
  const privateKey = P256.randomPrivateKey();
  const pub = P256.getPublicKey({ privateKey });
  const x = numberToHex(pub.x, { size: 32 });
  const y = numberToHex(pub.y, { size: 32 });
  const rpIdHash = Hash.sha256(OxHex.fromString("qagent-testnet.vercel.app"));
  return {
    x,
    y,
    address: passkeyAddress(x, y),
    sign(digest: Hex, opts: { flags?: number; extra?: boolean; crossOrigin?: boolean } = {}) {
      const authenticatorData = OxHex.concat(rpIdHash, numberToHex(opts.flags ?? 0x05, { size: 1 }), "0x00000007") as Hex;
      const challenge = Base64.fromBytes(Bytes.fromHex(digest), { url: true, pad: false });
      const clientDataJSON =
        `{"type":"webauthn.get","challenge":"${challenge}","origin":"https://qagent-testnet.vercel.app","crossOrigin":${opts.crossOrigin ?? false}` +
        (opts.extra ? `,"other_keys_can_be_added_here":"do not compare clientDataJSON against a template"}` : "}");
      const payload = Hash.sha256(OxHex.concat(authenticatorData, Hash.sha256(OxHex.fromString(clientDataJSON))));
      const { r, s } = P256.sign({ payload, privateKey });
      return encodeWebAuthnSig({ authenticatorData, clientDataJSON, r, s });
    },
  };
}

const NOW = 1_800_000_000;
const WEBAUTHN_ORIGIN = "https://qagent-testnet.vercel.app";
const merchant = addr(KEYS.supplier);
const vault = "0x1111111111111111111111111111111111111111" as Address;

function voucher(
  pk: ReturnType<typeof fakePasskey>,
  amount: bigint,
  over: Partial<Voucher> = {},
  opts?: { flags?: number; extra?: boolean; crossOrigin?: boolean },
): Voucher {
  const base = { chainId: 44005, vault, merchant, amount, voucherId: randomId(), issuedAt: NOW, lineId: 1, validAfter: 0, validBefore: NOW + 3 * 86400, ...over };
  return { ...base, signature: pk.sign(voucherDigest(base), opts) };
}

describe("passkey vouchers", () => {
  const pk = fakePasskey();
  const line: CachedLine = {
    chainId: 44005, vault, merchant, issuer: pk.address, passkey: { x: pk.x, y: pk.y }, lineId: 1,
    limit: 10_000_000n, redeemed: 0n, expiresAt: NOW + 3 * 86400, fetchedAt: NOW,
  };

  it("public key text and address round-trip", () => {
    assert.deepEqual(parsePasskeyPublicKey(passkeyPublicKey(pk)), { x: pk.x, y: pk.y });
    assert.equal(parsePasskeyPublicKey("0x1234"), null);
  });

  it("text form stays small and round-trips", () => {
    const v = voucher(pk, 2_000_000n, {}, { extra: true });
    const text = encodeVoucher(v);
    assert.ok(text.length < 750, `voucher text is ${text.length} chars`);
    assert.deepEqual(decodeVoucher(text), v);
    assert.ok(decodeWebAuthnSig(v.signature));
    const plain = encodeVoucher(voucher(pk, 2_000_000n));
    assert.ok(plain.length < 650, `voucher text is ${plain.length} chars`);
    // A tampered amount rebuilds a different challenge, so the signature no longer verifies.
    const body = JSON.parse(Buffer.from(plain.slice(5), "base64url").toString());
    body.a = "9000000";
    const forged = decodeVoucher("qav1." + Buffer.from(JSON.stringify(body)).toString("base64url"));
    assert.equal(verifyPasskeyVoucher(forged, pk, WEBAUTHN_ORIGIN), false);
  });

  it("the merchant's phone accepts a good one offline and refuses forgeries", async () => {
    const good = voucher(pk, 2_000_000n);
    assert.ok(verifyPasskeyVoucher(good, pk, WEBAUTHN_ORIGIN));
    assert.ok((await checkVoucherOffline(good, line, [], NOW, WEBAUTHN_ORIGIN)).ok);

    const other = voucher(fakePasskey(), 2_000_000n);
    const r1 = await checkVoucherOffline(other, line, [], NOW, WEBAUTHN_ORIGIN);
    assert.ok(!r1.ok && /passkey/.test(r1.reason));

    const tampered = { ...good, amount: 9_000_000n };
    assert.equal(verifyPasskeyVoucher(tampered, pk, WEBAUTHN_ORIGIN), false);
    // The window is signed too: stretching it breaks the signature.
    assert.equal(verifyPasskeyVoucher({ ...good, validBefore: good.validBefore + 86400 }, pk, WEBAUTHN_ORIGIN), false);

    const noFingerprint = voucher(pk, 1n, {}, { flags: 0x01 });
    assert.equal(verifyPasskeyVoucher(noFingerprint, pk, WEBAUTHN_ORIGIN), false);
    const crossOrigin = voucher(pk, 1n, {}, { crossOrigin: true });
    assert.equal(verifyPasskeyVoucher(crossOrigin, pk, WEBAUTHN_ORIGIN), false);
    assert.equal(verifyPasskeyVoucher(good, pk, "https://attacker.example"), false);
  });

  describe("on-chain", () => {
    let anvil: ChildProcess;
    before(async () => { anvil = await startAnvil(); });
    after(() => anvil?.kill());

    it("registers the passkey and redeems its voucher against the real contract", async () => {
      const { vault: realVault, token, tokenAbi } = await deploy();
      const c = clients();
      const owner = c.wallet(KEYS.owner);
      const anyone = c.wallet(KEYS.attacker);
      const wait = (hash: Hex) => c.public.waitForTransactionReceipt({ hash });

      const onchain = await c.public.readContract({ address: realVault, abi: qagentVaultAbi, functionName: "passkeyAddress", args: [pk.x, pk.y] });
      assert.equal(onchain, pk.address);
      await wait(await anyone.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "registerPasskey", args: [pk.x, pk.y] }));
      const expires = BigInt(Math.floor(Date.now() / 1000) + 86400);
      await wait(await owner.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "openLine", args: [merchant, pk.address, 10_000_000n, expires] }));

      const v = voucher(pk, 3_000_000n, { chainId: 31337, vault: realVault, issuedAt: Math.floor(Date.now() / 1000), validBefore: Number(expires) }, { extra: true });
      const decoded = decodeVoucher(encodeVoucher(v));
      const ok = await c.public.readContract({ address: realVault, abi: qagentVaultAbi, functionName: "verifyPasskey", args: [voucherDigest(decoded), decoded.signature, pk.x, pk.y] });
      assert.equal(ok, true);
      await wait(await anyone.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(decoded) }));
      const bal = await c.public.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [merchant] });
      assert.equal(bal, 3_000_000n);
    });
  });
});
