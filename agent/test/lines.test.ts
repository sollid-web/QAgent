import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { qagentVaultAbi, redeemArgs, signVoucher } from "@aevum-kit/aevum";
import { handle, runTick, type Env } from "../src/index";
import { MAX_SCAN_BLOCKS } from "../src/lines";
import { addr, clients, deploy, KEYS, memoryDb, startAnvil } from "./helpers";

describe("agent as line manager, against a local chain", () => {
  let anvil: ChildProcess;
  let env: Env;
  let vault: `0x${string}`;
  const c = clients();
  const rider = privateKeyToAccount(generatePrivateKey());
  const station = addr(KEYS.supplier); // a fuel station
  const shop = addr(KEYS.attacker); // a merchant the owner never approved
  const ONE = 1_000_000n;

  const ownerCall = async (functionName: string, args: unknown[]) => {
    const hash = await c.wallet(KEYS.owner).writeContract({ address: vault, abi: qagentVaultAbi, functionName: functionName as never, args: args as never });
    await c.public.waitForTransactionReceipt({ hash });
  };
  const line = async (m: `0x${string}`) => {
    const [issuer, expiresAt, limit, redeemed, id, byAgent] = await c.public.readContract({ address: vault, abi: qagentVaultAbi, functionName: "lines", args: [m] });
    return { issuer, expiresAt, limit, redeemed, id, byAgent };
  };
  const postLine = (body: unknown, token = "admin") =>
    handle(new Request("http://agent/api/lines", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), env);
  const logs = async () => (await (await handle(new Request("http://agent/api/log?limit=200"), env)).json()) as { kind: string; title: string; detail: string }[];
  const redeem = async (amount: bigint) => {
    const l = await line(station);
    const v = await signVoucher(rider, { chainId: 31337, vault, merchant: station, amount, lineId: Number(l.id), validBefore: Number(l.expiresAt) });
    const hash = await c.wallet(KEYS.agent).writeContract({ address: vault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(v) });
    await c.public.waitForTransactionReceipt({ hash });
  };

  before(async () => {
    anvil = await startAnvil();
    ({ vault } = await deploy());
    env = { DB: memoryDb(), RPC_URL: "http://127.0.0.1:8546", CHAIN_ID: "31337", VAULT_ADDRESS: vault, ADMIN_TOKEN: "admin", DAEMON_SECRET: "tick", AGENT_PRIVATE_KEY: KEYS.agent };
    await ownerCall("setAgent", [addr(KEYS.agent), true]);
  });
  after(() => anvil?.kill());

  it("only the owner can set line targets, and inputs are checked", async () => {
    assert.equal((await postLine({}, "nope")).status, 401);
    assert.equal((await postLine({ merchant: station, issuer: rider.address, target: "abc", refillBelow: "1", durationHours: 48 })).status, 400);
    assert.equal((await postLine({ merchant: station, issuer: rider.address, target: "5", refillBelow: "9", durationHours: 48 })).status, 400);
  });

  it("does nothing until the owner allows agent lines on-chain", async () => {
    assert.equal((await postLine({ merchant: station, issuer: rider.address, label: "Fuel station", target: "30", refillBelow: "10", durationHours: 48 })).status, 201);
    const r = await runTick(env, "test");
    assert.equal(r.lines?.opened, 0);
    assert.equal((await line(station)).limit, 0n);
    assert.ok((await logs()).some((l) => l.title === "Line manager is off"));
  });

  it("opens a line once the owner sets limits and approves the merchant and rider", async () => {
    await ownerCall("setLinePolicy", [{ maxPerLine: 50n * ONE, maxAgentReserved: 80n * ONE, maxDuration: 3n * 86400n }]);
    await ownerCall("setMerchant", [station, true]);
    await ownerCall("setIssuer", [rider.address, true]);
    const r = await runTick(env, "test");
    assert.equal(r.lines?.opened, 1, r.outcome);
    const l = await line(station);
    assert.equal(l.limit, 30n * ONE);
    assert.equal(l.byAgent, true);
    assert.equal(l.issuer, rider.address);
  });

  it("tops the line up when it runs low (capped at the per-line maximum) and flags a burst", async () => {
    await redeem(27n * ONE); // 3 left, below the 10 threshold; 90% of the line within the hour
    const r = await runTick(env, "test");
    assert.equal(r.lines?.toppedUp, 1, r.outcome);
    const l = await line(station);
    assert.equal(l.limit, 50n * ONE); // 27 + 30 = 57, capped at 50
    assert.equal(r.lines?.alerts, 1);
    const alert = (await logs()).find((x) => x.kind === "ALERT");
    assert.ok(alert, "an ALERT was logged");
    assert.match(alert!.detail, /pause the agent/);
  });

  it("refuses, without sending anything, a merchant the owner didn't approve", async () => {
    await postLine({ merchant: shop, issuer: rider.address, label: "Unknown shop", target: "10", refillBelow: "2", durationHours: 24 });
    const r = await runTick(env, "test");
    assert.equal((await line(shop)).limit, 0n);
    assert.ok((r.lines?.skipped ?? 0) >= 1);
    assert.ok((await logs()).some((l) => l.title === "Vault refused a line for Unknown shop" && /hasn't approved this merchant/.test(l.detail)));
  });

  it("closes an ended line and opens a fresh one with a new id", async () => {
    await postLine({ merchant: shop, issuer: rider.address, target: "10", refillBelow: "2", durationHours: 24, active: false });
    const before = await line(station);
    await c.test.increaseTime({ seconds: 3 * 86400 + 10 });
    await c.test.mine({ blocks: 1 });
    const r = await runTick(env, "test");
    assert.equal(r.lines?.closed, 1, r.outcome);
    assert.equal(r.lines?.opened, 1);
    const after = await line(station);
    assert.equal(after.id, before.id + 1n);
    assert.equal(after.limit, 30n * ONE);
  });

  it("stops when the owner pauses", async () => {
    await ownerCall("setPaused", [true]);
    const r = await runTick(env, "test");
    assert.match(r.outcome, /paused/);
    await ownerCall("setPaused", [false]);
  });

  it("puts managed lines and redemptions in the evidence bundle", async () => {
    const ev = (await (await handle(new Request("http://agent/api/evidence"), env)).json()) as { managedLines: unknown[]; voucherRedemptions: unknown[] };
    assert.equal(ev.managedLines.length, 2);
    assert.equal(ev.voucherRedemptions.length, 1);
    const lines = (await (await handle(new Request("http://agent/api/lines"), env)).json()) as { label: string; line: { available: string } | null }[];
    assert.equal(lines.find((x) => x.label === "Fuel station")?.line?.available, "30");
  });

  it("rider's phone lost: stops refilling, says what's still at risk, closes the line when it ends", async () => {
    await redeem(25n * ONE); // 5 left: below the refill threshold, so normally it would top up
    await ownerCall("revokeIssuer", [rider.address]);
    const r = await runTick(env, "test");
    assert.equal(r.lines?.toppedUp, 0, r.outcome);
    assert.equal((await line(station)).limit, 30n * ONE, "no top-up for a revoked rider");
    const alert = (await logs()).find((l) => /phone reported lost/.test(l.title));
    assert.ok(alert, "an alert says the agent stopped");
    assert.match(alert!.detail, /5 tUSD8 is still on line/);

    await c.test.increaseTime({ seconds: 3 * 86400 + 10 });
    await c.test.mine({ blocks: 1 });
    const r2 = await runTick(env, "test");
    assert.equal(r2.lines?.closed, 1, r2.outcome);
    assert.equal(r2.lines?.opened, 0, "no fresh line for a revoked rider");
    assert.equal((await line(station)).limit, 0n);
    const managed = (await (await handle(new Request("http://agent/api/lines"), env)).json()) as { label: string; active: number }[];
    assert.equal(managed.find((x) => x.label === "Fuel station")?.active, 0, "the agent stops looking after it");
  });

  it("catches up on a far-behind event scan over several ticks instead of failing every tick", async () => {
    const cursor = async () => BigInt((await env.DB.prepare("SELECT value FROM config WHERE key = 'scan_block'").first<{ value: string }>())!.value);
    const start = await c.public.getBlockNumber({ cacheTime: 0 });
    await c.public.request({ method: "anvil_mine" as never, params: ["0x61a8"] as never }); // 25,000 blocks
    await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'scan_block'").bind(start.toString()).run();
    const errorsBefore = (await logs()).filter((x) => x.kind === "ERROR").length;

    await runTick(env, "test");
    assert.equal(await cursor(), start + MAX_SCAN_BLOCKS);
    await runTick(env, "test");
    assert.equal(await cursor(), start + 2n * MAX_SCAN_BLOCKS);
    await runTick(env, "test");
    assert.equal(await cursor(), await c.public.getBlockNumber({ cacheTime: 0 }), "caught up to the head");
    assert.equal((await logs()).filter((x) => x.kind === "ERROR").length, errorsBefore);
  });
});
