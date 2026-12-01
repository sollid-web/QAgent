import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import {
  checkVoucherOffline,
  decodeVoucher,
  encodeVoucher,
  qagentVaultAbi,
  redeemArgs,
  signVoucher,
  type AcceptedVoucher,
  type CachedLine,
} from "@aevum-kit/aevum";
import { addr, clients, deploy, KEYS, startAnvil } from "./helpers";

const rider = privateKeyToAccount(generatePrivateKey());
const merchant = addr(KEYS.supplier);
const vault = "0x1111111111111111111111111111111111111111" as const;
const NOW = 1_800_000_000;
const line: CachedLine = {
  chainId: 44005, vault, merchant, issuer: rider.address, lineId: 1,
  limit: 100_000_000n, redeemed: 20_000_000n, expiresAt: NOW + 7 * 86400, fetchedAt: NOW,
};
const sign = (amount: bigint, over: Partial<{ merchant: `0x${string}`; vault: `0x${string}`; lineId: number }> = {}) =>
  signVoucher(rider, { chainId: 44005, vault: over.vault ?? vault, merchant: over.merchant ?? merchant, amount, lineId: over.lineId ?? 1, now: NOW });

describe("offline vouchers", () => {
  it("round-trips through its text form", async () => {
    const v = await sign(5_000_000n);
    assert.deepEqual(decodeVoucher(encodeVoucher(v)), v);
    assert.throws(() => decodeVoucher("hello"), /isn't a QAgent voucher/);
    assert.throws(() => decodeVoucher("qav1.@@@"), /damaged/);
  });

  it("accepts a good voucher and tracks what is left", async () => {
    const v = await sign(30_000_000n);
    const r = await checkVoucherOffline(v, line, [], NOW);
    assert.ok(r.ok);
    if (r.ok) assert.equal(r.leftAfter, 50_000_000n);
  });

  it("refuses overdrawing, duplicates, wrong merchant, forged or tampered vouchers", async () => {
    const a = await sign(60_000_000n);
    const accepted: AcceptedVoucher[] = [{ voucher: a, acceptedAt: NOW, status: "pending" }];
    const b = await sign(30_000_000n);
    const reason = async (v: Awaited<ReturnType<typeof sign>>, acc = accepted, l: CachedLine | null = line, t = NOW) => {
      const r = await checkVoucherOffline(v, l ?? undefined, acc, t);
      return r.ok ? "ok" : r.reason;
    };
    assert.match(await reason(b), /Not enough left/);
    assert.match(await reason(a), /already accepted/);
    assert.match(await reason(await sign(1n, { merchant: addr(KEYS.attacker) })), /different merchant/);
    assert.match(await reason(await sign(1n, { vault: "0x2222222222222222222222222222222222222222" })), /different vault/);
    const thief = privateKeyToAccount(generatePrivateKey());
    const forged = await signVoucher(thief, { chainId: 44005, vault, merchant, amount: 1n, lineId: 1, now: NOW });
    assert.match(await reason(forged), /wasn't signed by the rider/);
    const tampered = { ...(await sign(1_000_000n)), amount: 9_000_000n };
    assert.match(await reason(tampered), /wasn't signed by the rider|invalid/);
    assert.match(await reason(await sign(1n), [], null), /No credit line/);
    assert.match(await reason(await sign(1n, { lineId: 2 }), []), /older or newer credit line/);
    assert.match(await reason(await sign(1n), [], line, line.expiresAt - 60), /ends too soon/);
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

    const v = await signVoucher(rider, { chainId: 31337, vault: realVault, merchant, amount: 25_000_000n, lineId: 1 });
    const decoded = decodeVoucher(encodeVoucher(v));
    const relayer = c.wallet(KEYS.attacker); // anyone can submit; money still goes to the merchant
    const h2 = await relayer.writeContract({ address: realVault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(decoded) });
    await c.public.waitForTransactionReceipt({ hash: h2 });
    const bal = await c.public.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [merchant] });
    assert.equal(bal, 25_000_000n);
  });
});
