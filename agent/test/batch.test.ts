// Throughput: a burst of invoices clears in one tick (sent back to back, receipts awaited together),
// and a batch never overruns the vault's caps even though none of it has landed when the next is sent.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { payeeNameHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { handle, runTick, type Env } from "../src/index";
import { addr, clients, deploy, KEYS, memoryDb, startAnvil } from "./helpers";

describe("batched payments, against a local chain", () => {
  let anvil: ChildProcess;
  let env: Env;
  let vault: `0x${string}`;
  const c = clients();
  const add = (ref: string, amount: string) =>
    handle(
      new Request("http://agent/api/invoices", {
        method: "POST",
        headers: { authorization: "Bearer admin" },
        body: JSON.stringify({ ref, payee_name: "Adebayo Foods Ltd", pay_to: addr(KEYS.supplier), amount }),
      }),
      env,
    );
  const statuses = async () => {
    const rows = (await (await handle(new Request("http://agent/api/invoices"), env)).json()) as { ref: string; status: string; reason: string }[];
    return new Map(rows.map((r) => [r.ref, r]));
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
  });
  after(() => anvil?.kill());

  it("30 invoices clear in one tick", async () => {
    for (let i = 0; i < 30; i++) assert.equal((await add(`B-${i}`, "1")).status, 201);
    const r = await runTick(env, "test");
    assert.equal(r.paid, 30, r.outcome);
    assert.equal(r.failed, 0);
    const s = await statuses();
    assert.ok([...s.values()].every((x) => x.status === "paid"));
  });

  it("a batch stays inside the daily cap: the overflow waits, then the vault refuses it", async () => {
    // 30 already spent today; the cap is 300 and approval starts above 100.
    for (const ref of ["CAP-1", "CAP-2", "CAP-3"]) await add(ref, "99");
    // Like a real chain: blocks every second, so the batch is all sent before any of it lands.
    await c.test.setAutomine(false);
    await c.test.setIntervalMining({ interval: 1 });
    const r = await runTick(env, "test");
    assert.equal(r.paid, 2, r.outcome);
    assert.equal(r.deferred, 1, r.outcome);
    assert.equal(r.failed, 0, "nothing was sent that the vault would refuse");
    const r2 = await runTick(env, "test");
    assert.equal(r2.blocked, 1, r2.outcome);
    assert.equal((await statuses()).get("CAP-3")?.reason, "over daily cap");
  });
});
