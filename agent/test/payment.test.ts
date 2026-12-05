import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { getAbiItem, parseEventLogs, toFunctionSelector, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  agentPaymentDigest,
  agentPaymentSigner,
  invoiceRefHash,
  payBySigArgs,
  payBySigBatchArgs,
  payeeNameHash,
  qagentVaultAbi,
  signAgentPayment,
} from "@aevum-kit/aevum";
import { addr, clients, deploy, KEYS, startAnvil } from "./helpers";

const SUPPLIER = "Adebayo Foods Ltd";
const ONE = 1_000_000n;

describe("agent payments signed offline (payBySig)", () => {
  let anvil: ChildProcess;
  let vault: Address;
  let token: Address;
  let tokenAbi: Parameters<ReturnType<typeof clients>["public"]["readContract"]>[0]["abi"];
  const c = clients();
  const agent = privateKeyToAccount(KEYS.agent);
  const relayer = c.wallet(KEYS.attacker); // anyone can relay; the money still only goes to the payee
  const supplier = addr(KEYS.supplier);
  const wait = (hash: Hex) => c.public.waitForTransactionReceipt({ hash });
  const chainNow = async () => Number((await c.public.getBlock()).timestamp);
  const balance = () => c.public.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [supplier] }) as Promise<bigint>;
  const sign = async (amount: bigint, ref: string, over: { validAfter?: number; validBefore?: number; signer?: typeof agent; name?: string } = {}) =>
    signAgentPayment(over.signer ?? agent, {
      chainId: 31337,
      vault,
      payee: supplier,
      payeeName: over.name ?? SUPPLIER,
      amount,
      ref,
      validAfter: over.validAfter,
      validBefore: over.validBefore ?? (await chainNow()) + 3600,
    });

  before(async () => {
    anvil = await startAnvil();
    ({ vault, token, tokenAbi } = await deploy());
    const owner = c.wallet(KEYS.owner);
    await wait(await owner.writeContract({ address: vault, abi: qagentVaultAbi, functionName: "setAgent", args: [agent.address, true] }));
    await wait(await owner.writeContract({ address: vault, abi: qagentVaultAbi, functionName: "setPayee", args: [supplier, payeeNameHash(SUPPLIER), 0n, true] }));
  });
  after(() => anvil?.kill());

  it("matches the vault's digest and recovers the agent", async () => {
    const p = await sign(5n * ONE, "INV-1");
    const onchain = await c.public.readContract({ address: vault, abi: qagentVaultAbi, functionName: "agentPaymentDigest", args: [payBySigArgs(p)[0]] });
    assert.equal(onchain, agentPaymentDigest(p));
    assert.equal(await agentPaymentSigner(p), agent.address);
    assert.equal(p.ref, invoiceRefHash("INV-1"));
  });

  it("a relayer settles it; replaying it is refused", async () => {
    const p = await sign(5n * ONE, "INV-2");
    const r = await wait(await relayer.writeContract({ address: vault, abi: qagentVaultAbi, functionName: "payBySig", args: payBySigArgs(p) }));
    const relayed = parseEventLogs({ abi: qagentVaultAbi, logs: r.logs, eventName: "PaymentRelayed" });
    assert.equal(relayed.length, 1);
    assert.equal(relayed[0].args.agent, agent.address);
    assert.equal(relayed[0].args.relayer, relayer.account.address);
    assert.equal(relayed[0].args.requestId, 0n);
    assert.equal(await balance(), 5n * ONE);
    await assert.rejects(
      c.public.simulateContract({ account: relayer.account, address: vault, abi: qagentVaultAbi, functionName: "payBySig", args: payBySigArgs(p) }),
      /RefAlreadyUsed/,
    );
  });

  it("enforces the window, the signer and every pay rule", async () => {
    const sim = (p: Awaited<ReturnType<typeof sign>>) =>
      c.public.simulateContract({ account: relayer.account, address: vault, abi: qagentVaultAbi, functionName: "payBySig", args: payBySigArgs(p) });
    const now = await chainNow();
    await assert.rejects(sim(await sign(ONE, "W-1", { validAfter: now + 600 })), /NotYetValid/);
    await assert.rejects(sim(await sign(ONE, "W-2", { validBefore: now })), /Expired/);
    await assert.rejects(sim(await sign(ONE, "W-3", { signer: privateKeyToAccount(KEYS.attacker) })), /NotAgent/);
    await assert.rejects(sim(await sign(ONE, "W-4", { name: "Someone Else" })), /PayeeNameMismatch/);
    await assert.rejects(sim(await sign(600n * ONE, "W-5")), /OverPerPaymentCap/);
    // A tampered amount recovers a different (non-agent) address.
    const good = await sign(ONE, "W-6");
    await assert.rejects(sim({ ...good, amount: 2n * ONE }), /NotAgent/);

    // Above the approval threshold it is filed for the owner, not paid.
    const big = await sign(150n * ONE, "W-7");
    const { result } = await sim(big);
    assert.ok(result > 0n);

    const owner = c.wallet(KEYS.owner);
    await wait(await owner.writeContract({ address: vault, abi: qagentVaultAbi, functionName: "setPaused", args: [true] }));
    await assert.rejects(sim(good), /Paused/);
    await wait(await owner.writeContract({ address: vault, abi: qagentVaultAbi, functionName: "setPaused", args: [false] }));
  });

  it("a batch settles the good payments and skips the rest", async () => {
    const before = await balance();
    const now = await chainNow();
    const a = await sign(2n * ONE, "B-1");
    const b = await sign(3n * ONE, "B-2");
    const expired = await sign(ONE, "B-3", { validBefore: now });
    const batch = [a, expired, b, a];
    const r = await wait(await relayer.writeContract({ address: vault, abi: qagentVaultAbi, functionName: "payBySigBatch", args: payBySigBatchArgs(batch) }));
    const events = parseEventLogs({ abi: qagentVaultAbi, logs: r.logs });
    assert.equal(events.filter((e) => e.eventName === "PaymentRelayed").length, 2);
    const sel = (name: string) => toFunctionSelector(getAbiItem({ abi: qagentVaultAbi, name: name as never }) as never);
    const rejected = events.filter((e) => e.eventName === "SettlementRejected").map((e) => e.args as { key: Hex; errorSelector: Hex });
    assert.deepEqual(
      rejected.map((x) => [x.key, x.errorSelector]),
      [
        [expired.ref, sel("Expired")],
        [a.ref, sel("RefAlreadyUsed")],
      ],
    );
    assert.equal((await balance()) - before, 5n * ONE);
  });
});
