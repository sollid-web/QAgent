import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { getAbiItem, parseEventLogs, toFunctionSelector } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import {
  checkVoucherOffline,
  currentStatus,
  decodeVoucher,
  migrateAccepted,
  REDEEM_MARGIN_SECONDS,
  spendableOffline,
  encodeVoucher,
  qagentVaultAbi,
  redeemArgs,
  redeemBatchArgs,
  signVoucher,
  voucherDigest,
  voucherWindowState,
  type AcceptedVoucher,
  type CachedLine,
} from "@aevum-kit/aevum";
import { addr, clients, deploy, KEYS, startAnvil } from "./helpers";

const rider = privateKeyToAccount(generatePrivateKey());
const merchant = addr(KEYS.supplier);
const vault = "0x1111111111111111111111111111111111111111" as const;
const NOW = 1_800_000_000;
const WEBAUTHN_ORIGIN = "https://qagent-testnet.vercel.app";
const line: CachedLine = {
  chainId: 44005, vault, merchant, issuer: rider.address, lineId: 1,
  limit: 100_000_000n, redeemed: 20_000_000n, expiresAt: NOW + 7 * 86400, fetchedAt: NOW,
};
type Over = Partial<{ merchant: `0x${string}`; vault: `0x${string}`; lineId: number; validAfter: number; validBefore: number }>;
const sign = (amount: bigint, over: Over = {}) =>
  signVoucher(rider, {
    chainId: 44005,
    vault: over.vault ?? vault,
    merchant: over.merchant ?? merchant,
    amount,
    lineId: over.lineId ?? 1,
    validAfter: over.validAfter,
    validBefore: over.validBefore ?? line.expiresAt,
    now: NOW,
  });

describe("offline vouchers", () => {
  it("round-trips through its text form", async () => {
    const v = await sign(5_000_000n);
    assert.deepEqual(decodeVoucher(encodeVoucher(v)), v);
    assert.throws(() => decodeVoucher("hello"), /isn't a QAgent voucher/);
    assert.throws(() => decodeVoucher("qav1.@@@"), /damaged/);
    assert.equal(v.validAfter, 0);
    assert.equal(v.validBefore, line.expiresAt);
  });

  it("refuses a code signed before vouchers had a window, with a clear reason", async () => {
    const v = await sign(1_000_000n);
    const body = JSON.parse(Buffer.from(encodeVoucher(v).slice(5), "base64url").toString());
    delete body.va;
    delete body.vb;
    assert.throws(() => decodeVoucher("qav1." + Buffer.from(JSON.stringify(body)).toString("base64url")), /older version of the app/);
  });

  it("accepts a good voucher within the cached line window", async () => {
    const v = await sign(30_000_000n);
    const r = await checkVoucherOffline(v, line, [], NOW, WEBAUTHN_ORIGIN);
    assert.ok(r.ok);
    if (r.ok) assert.equal(r.leftAfter, 50_000_000n);
  });

  it("refuses expired vouchers and vouchers whose validity exceeds the line expiry", async () => {
    const expired = await sign(1_000_000n, { validBefore: NOW + REDEEM_MARGIN_SECONDS });
    const expiredResult = await checkVoucherOffline(expired, line, [], NOW, WEBAUTHN_ORIGIN);
    assert.equal(expiredResult.ok, false);
    if (!expiredResult.ok) assert.match(expiredResult.reason, /expires too soon/);

    const overExpiry = await sign(1_000_000n, { validBefore: line.expiresAt + 1 });
    const overExpiryResult = await checkVoucherOffline(overExpiry, line, [], NOW, WEBAUTHN_ORIGIN);
    assert.equal(overExpiryResult.ok, false);
    if (!overExpiryResult.ok) assert.match(overExpiryResult.reason, /longer than the credit line/);
  });

  it("keeps unsettled accepted amounts in the local safety budget but cannot coordinate another offline device", async () => {
    const local = await sign(70_000_000n);
    const accepted: AcceptedVoucher[] = [{ voucher: local, acceptedAt: NOW, status: "queued" }];
    const next = await sign(20_000_000n);
    const localResult = await checkVoucherOffline(next, line, accepted, NOW, WEBAUTHN_ORIGIN);
    assert.equal(localResult.ok, false);
    if (!localResult.ok) assert.match(localResult.reason, /Not enough left/);

    // Two independently offline phones have no shared ledger: each local check can pass even
    // though the two acceptances together exceed the cached line's remaining credit.
    const deviceA = await sign(50_000_000n);
    const deviceB = await sign(50_000_000n);
    assert.equal((await checkVoucherOffline(deviceA, line, [], NOW, WEBAUTHN_ORIGIN)).ok, true);
    assert.equal((await checkVoucherOffline(deviceB, line, [], NOW, WEBAUTHN_ORIGIN)).ok, true);
    assert.ok(deviceA.amount + deviceB.amount > line.limit - line.redeemed);
  });

  it("refuses overdrawing, duplicates, wrong merchant, forged or tampered vouchers", async () => {
    const a = await sign(60_000_000n);
    const accepted: AcceptedVoucher[] = [{ voucher: a, acceptedAt: NOW, status: "queued" }];
    const b = await sign(30_000_000n);
    const reason = async (v: Awaited<ReturnType<typeof sign>>, acc = accepted, l: CachedLine | null = line, t = NOW) => {
      const r = await checkVoucherOffline(v, l ?? undefined, acc, t, WEBAUTHN_ORIGIN);
      return r.ok ? "ok" : r.reason;
    };
    assert.match(await reason(b), /Not enough left/);
    assert.match(await reason(a), /already accepted/);
    assert.match(await reason(await sign(1n, { merchant: addr(KEYS.attacker) })), /different merchant/);
    assert.match(await reason(await sign(1n, { vault: "0x2222222222222222222222222222222222222222" })), /different vault/);
    const thief = privateKeyToAccount(generatePrivateKey());
    const forged = await signVoucher(thief, { chainId: 44005, vault, merchant, amount: 1n, lineId: 1, validBefore: line.expiresAt, now: NOW });
    assert.match(await reason(forged), /wasn't signed by the rider/);
    const tampered = { ...(await sign(1_000_000n)), amount: 9_000_000n };
    assert.match(await reason(tampered), /wasn't signed by the rider|invalid/);
    assert.match(await reason(await sign(1n), [], null), /No credit line/);
    assert.match(await reason(await sign(1n, { lineId: 2 }), []), /older or newer credit line/);
    assert.match(await reason(await sign(1n), [], line, line.expiresAt - 60), /ends too soon/);
  });

  it("tracks the store-and-forward lifecycle, including lists saved by older versions", async () => {
    const v = await sign(10_000_000n, { validBefore: NOW + 86400 });
    const old = [
      { voucher: v, acceptedAt: NOW, status: "pending" },
      { voucher: v, acceptedAt: NOW, status: "redeemed", txHash: "0xab" },
      { voucher: v, acceptedAt: NOW, status: "failed", error: "x" },
      { voucher: v, acceptedAt: NOW, status: "relayed", txHash: "0xcd" },
      null,
    ];
    const list = migrateAccepted(old);
    assert.deepEqual(list.map((a) => a.status), ["queued", "settled", "rejected", "relayed"]);
    assert.deepEqual(migrateAccepted("junk"), []);
    // Queued and relayed both still hold part of the line; settled already moved line.redeemed.
    assert.equal(spendableOffline(line, list), line.limit - line.redeemed - 20_000_000n);
    // Past its window a queued voucher shows as expired; a relayed one may still settle.
    assert.equal(currentStatus(list[0], NOW + 86400 - 1), "queued");
    assert.equal(currentStatus(list[0], NOW + 86400), "expired");
    assert.equal(currentStatus(list[3], NOW + 86400), "relayed");
  });

  it("checks the voucher's own validity window", async () => {
    const reason = async (v: Awaited<ReturnType<typeof sign>>) => {
      const r = await checkVoucherOffline(v, line, [], NOW, WEBAUTHN_ORIGIN);
      return r.ok ? "ok" : r.reason;
    };
    // Valid from a little ahead of the merchant's clock (phone clocks drift): fine.
    assert.equal(await reason(await sign(1n, { validAfter: NOW + 300 })), "ok");
    assert.match(await reason(await sign(1n, { validAfter: NOW + 3600 })), /only becomes valid later/);
    assert.match(await reason(await sign(1n, { validBefore: NOW + 3600 })), /expires too soon/);
    assert.match(await reason(await sign(1n, { validAfter: NOW + 100, validBefore: NOW + 100 })), /window is empty/);
    // The window is signed: stretching it breaks the signature.
    const v = await sign(1n, { validBefore: NOW + 3600 });
    assert.match(await reason({ ...v, validBefore: line.expiresAt }), /wasn't signed by the rider|invalid/);

    assert.equal(voucherWindowState({ validAfter: 10, validBefore: 20 }, 10), "early");
    assert.equal(voucherWindowState({ validAfter: 10, validBefore: 20 }, 11), "open");
    assert.equal(voucherWindowState({ validAfter: 10, validBefore: 20 }, 20), "expired");
  });
});

describe("offline vouchers settle on-chain", () => {
  let anvil: ChildProcess;
  before(async () => { anvil = await startAnvil(); });
  after(() => anvil?.kill());

  it("a voucher signed by the app redeems against the real contract", async () => {
    const { vault: realVault, token, tokenAbi } = await deploy();
    const c = clients();
    const owner = c.wallet(KEYS.owner);
    const expires = BigInt(Math.floor(Date.now() / 1000) + 7 * 86400);
    const h = await owner.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "openLine", args: [merchant, rider.address, 100_000_000n, expires] });
    await c.public.waitForTransactionReceipt({ hash: h });

    const v = await signVoucher(rider, { chainId: 31337, vault: realVault, merchant, amount: 25_000_000n, lineId: 1, validBefore: Number(expires) });
    const decoded = decodeVoucher(encodeVoucher(v));
    // The app's digest is the vault's digest: same typehash, same field order.
    const onchain = await c.public.readContract({ address: realVault, abi: qagentVaultAbi, functionName: "voucherDigest", args: [redeemArgs(decoded)[0]] });
    assert.equal(onchain, voucherDigest(decoded));
    const relayer = c.wallet(KEYS.attacker); // anyone can submit; money still goes to the merchant
    const h2 = await relayer.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(decoded) });
    await c.public.waitForTransactionReceipt({ hash: h2 });
    const bal = await c.public.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [merchant] });
    assert.equal(bal, 25_000_000n);
  });

  it("refuses a voucher outside its window, and a batch skips bad vouchers without sinking the good ones", async () => {
    const { vault: realVault, token, tokenAbi } = await deploy();
    const c = clients();
    const owner = c.wallet(KEYS.owner);
    const anyone = c.wallet(KEYS.attacker);
    const wait = (hash: `0x${string}`) => c.public.waitForTransactionReceipt({ hash });
    const chainNow = Number((await c.public.getBlock()).timestamp);
    const expires = chainNow + 7 * 86400;
    await wait(await owner.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "openLine", args: [merchant, rider.address, 100_000_000n, BigInt(expires)] }));
    const mk = (amount: bigint, w: { validAfter?: number; validBefore?: number } = {}) =>
      signVoucher(rider, { chainId: 31337, vault: realVault, merchant, amount, lineId: 1, validBefore: w.validBefore ?? expires, validAfter: w.validAfter, now: chainNow });

    const early = await mk(1_000_000n, { validAfter: chainNow + 3600 });
    await assert.rejects(
      c.public.simulateContract({ account: anyone.account, address: realVault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(early) }),
      /NotYetValid/,
    );
    const late = await mk(1_000_000n, { validBefore: chainNow + 60 });
    await c.test.increaseTime({ seconds: 120 });
    await c.test.mine({ blocks: 1 });
    await assert.rejects(
      c.public.simulateContract({ account: anyone.account, address: realVault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(late) }),
      /Expired/,
    );

    const good1 = await mk(2_000_000n);
    const good2 = await mk(3_000_000n);
    const forged = await signVoucher(privateKeyToAccount(generatePrivateKey()), { chainId: 31337, vault: realVault, merchant, amount: 50_000_000n, lineId: 1, validBefore: expires });
    const batch = [good1, late, forged, good2, good1]; // good1 twice: the second is a replay
    await assert.rejects(
      c.public.simulateContract({ account: anyone.account, address: realVault, abi: qagentVaultAbi, functionName: "redeemBatch", args: [batch.map((v) => redeemArgs(v)[0]), []] }),
      /LengthMismatch/,
    );
    const { result: settled } = await c.public.simulateContract({ account: anyone.account, address: realVault, abi: qagentVaultAbi, functionName: "redeemBatch", args: redeemBatchArgs(batch) });
    assert.equal(settled, 2n);
    const receipt = await wait(await anyone.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "redeemBatch", args: redeemBatchArgs(batch) }));
    const events = parseEventLogs({ abi: qagentVaultAbi, logs: receipt.logs });
    const redeemed = events.filter((e) => e.eventName === "VoucherRedeemed");
    const rejected = events.filter((e) => e.eventName === "SettlementRejected").map((e) => e.args as { key: `0x${string}`; errorSelector: `0x${string}` });
    assert.equal(redeemed.length, 2);
    const sel = (name: string) => toFunctionSelector(getAbiItem({ abi: qagentVaultAbi, name: name as never }) as never);
    assert.deepEqual(
      rejected.map((r) => [r.key, r.errorSelector]),
      [
        [late.voucherId, sel("Expired")],
        [forged.voucherId, sel("WrongIssuer")],
        [good1.voucherId, sel("VoucherAlreadyUsed")],
      ],
    );
    const bal = await c.public.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [merchant] });
    assert.equal(bal, 5_000_000n);
    // Only the vault itself may call the per-item settle functions.
    await assert.rejects(
      c.public.simulateContract({ account: anyone.account, address: realVault, abi: qagentVaultAbi, functionName: "settleVoucher" as never, args: [redeemArgs(good2)[0], good2.signature, anyone.account.address] as never }),
    );
  });

  it("a revoked rider key gets no new lines, but its open line still pays merchants", async () => {
    const { vault: realVault, token, tokenAbi } = await deploy();
    const c = clients();
    const owner = c.wallet(KEYS.owner);
    const wait = (hash: `0x${string}`) => c.public.waitForTransactionReceipt({ hash });
    const expires = Number((await c.public.getBlock()).timestamp) + 7 * 86400;
    await wait(await owner.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "setIssuer", args: [rider.address, true] }));
    await wait(await owner.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "openLine", args: [merchant, rider.address, 10_000_000n, BigInt(expires)] }));
    const v = await signVoucher(rider, { chainId: 31337, vault: realVault, merchant, amount: 4_000_000n, lineId: 1, validBefore: expires });

    const r = await wait(await owner.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "revokeIssuer", args: [rider.address] }));
    assert.ok(parseEventLogs({ abi: qagentVaultAbi, logs: r.logs }).some((e) => e.eventName === "IssuerRevoked"));
    assert.equal(await c.public.readContract({ address: realVault, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [rider.address] }), true);
    assert.equal(await c.public.readContract({ address: realVault, abi: qagentVaultAbi, functionName: "isIssuer", args: [rider.address] }), false);
    await assert.rejects(
      c.public.simulateContract({ account: owner.account, address: realVault, abi: qagentVaultAbi, functionName: "setIssuer", args: [rider.address, true] }),
      /RevokedIssuer/,
    );
    await assert.rejects(
      c.public.simulateContract({ account: c.wallet(KEYS.attacker).account, address: realVault, abi: qagentVaultAbi, functionName: "revokeIssuer", args: [rider.address] }),
      /NotOwner/,
    );

    await wait(await c.wallet(KEYS.attacker).writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(v) }));
    assert.equal(await c.public.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [merchant] }), 4_000_000n);
  });
});
