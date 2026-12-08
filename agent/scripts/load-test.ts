/**
 * Load test: push N invoices at the agent at once and measure how fast it clears them.
 *
 * Local (default): a fresh local chain (anvil, one block every BLOCK_TIME seconds like a real
 * network), the real vault contract, and the agent's real HTTP API and engine in-process. Free and
 * repeatable.
 *   cd agent && pnpm load                 # 50 invoices, 2-second blocks
 *   N=100 BLOCK_TIME=3 pnpm load
 *
 * Live: the deployed agent on Aevum testnet. Spends N × 0.001 tUSD8 (plus gas) to the payee.
 *   AGENT_URL=https://qagent.sollid.workers.dev ADMIN_TOKEN=… PAYEE_NAME="Mama Nkechi Provisions" \
 *   PAYEE=0xbcf4… pnpm load --live
 */
import { spawn } from "node:child_process";
import { createPublicClient, http } from "viem";
import { payeeNameHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { handle, runTick, type Env } from "../src/index";
import { addr, anvilChain, clients, deploy, KEYS, memoryDb } from "../test/helpers";

const N = Number(process.env.N ?? 50);
const live = process.argv.includes("--live");
const TERMINAL = new Set(["paid", "awaiting_approval", "blocked", "rejected", "failed"]);

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

interface Result {
  posted: number;
  postMs: number[];
  clearMs: number;
  statuses: Record<string, number>;
  ticks?: number;
  gasPerPayment?: bigint;
  blocks?: bigint;
}

function report(where: string, r: Result) {
  const perMin = (r.statuses.paid ?? 0) / (r.clearMs / 60_000);
  console.log(`\n${where}: ${r.posted} invoices at once`);
  console.log(`  accepted by the API     ${r.posted}/${N}   (p50 ${r.postMs.length ? pct(r.postMs, 50) : 0} ms, p95 ${r.postMs.length ? pct(r.postMs, 95) : 0} ms per request)`);
  console.log(`  all settled in          ${secs(r.clearMs)}${r.ticks !== undefined ? `   (${r.ticks} agent tick${r.ticks === 1 ? "" : "s"})` : ""}`);
  console.log(`  outcome                 ${Object.entries(r.statuses).map(([k, v]) => `${v} ${k}`).join(", ")}`);
  console.log(`  throughput              ${perMin.toFixed(0)} payments a minute`);
  if (r.gasPerPayment) console.log(`  gas per payment         ${r.gasPerPayment.toLocaleString()} (each payment is its own on-chain transaction, over ${r.blocks} blocks)`);
}

async function local(): Promise<void> {
  const blockTime = Number(process.env.BLOCK_TIME ?? 2);
  const port = process.env.ANVIL_PORT ?? "8546";
  process.env.ANVIL_PORT = port;
  const anvil = spawn("anvil", ["--hardfork", "shanghai", "--port", port, "--silent", "--block-time", String(blockTime)], { stdio: "ignore" });
  try {
    const pub = createPublicClient({ chain: anvilChain, transport: http(`http://127.0.0.1:${port}`) });
    for (let i = 0; i < 50; i++) {
      try {
        await pub.getChainId();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const c = clients();
    const { vault } = await deploy();
    for (const [fn, args] of [
      ["setAgent", [addr(KEYS.agent), true]],
      ["setPayee", [addr(KEYS.supplier), payeeNameHash("Adebayo Foods Ltd"), 0n, true]],
    ] as const) {
      const hash = await c.wallet(KEYS.owner).writeContract({ address: vault, abi: qagentVaultAbi, functionName: fn as never, args: args as never });
      await c.public.waitForTransactionReceipt({ hash });
    }
    const env: Env = { DB: memoryDb(), RPC_URL: `http://127.0.0.1:${port}`, CHAIN_ID: "31337", VAULT_ADDRESS: vault, ADMIN_TOKEN: "admin", DAEMON_SECRET: "tick", AGENT_PRIVATE_KEY: KEYS.agent };
    const startBlock = await pub.getBlockNumber();

    const t0 = Date.now();
    const postMs: number[] = [];
    const posted = await Promise.all(
      Array.from({ length: N }, async (_, i) => {
        const s = Date.now();
        const res = await handle(
          new Request("http://agent/api/invoices", {
            method: "POST",
            headers: { authorization: "Bearer admin" },
            body: JSON.stringify({ ref: `LOAD-${i}`, payee_name: "Adebayo Foods Ltd", pay_to: addr(KEYS.supplier), amount: "1" }),
          }),
          env,
        );
        postMs.push(Date.now() - s);
        return res.status === 201;
      }),
    );
    // What production does: an invoice request asks for a tick right away; cron covers the rest.
    let ticks = 0;
    for (;;) {
      ticks++;
      await runTick(env, "load");
      const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status IN ('queued', 'submitting')").first<{ n: number }>();
      if (!left?.n || ticks > 20) break;
    }
    const clearMs = Date.now() - t0;
    const rows = await env.DB.prepare("SELECT status, COUNT(*) AS n FROM invoices GROUP BY status").all<{ status: string; n: number }>();
    const txs = await env.DB.prepare("SELECT tx_hash FROM invoices WHERE tx_hash IS NOT NULL").all<{ tx_hash: `0x${string}` }>();
    const receipts = await Promise.all(txs.results.map((t) => pub.getTransactionReceipt({ hash: t.tx_hash })));
    const gas = receipts.reduce((s, r) => s + r.gasUsed, 0n) / BigInt(Math.max(1, receipts.length));
    const blocks = new Set(receipts.map((r) => r.blockNumber)).size;
    report(`Local chain, a block every ${blockTime}s (${(await pub.getBlockNumber()) - startBlock} blocks during the test)`, {
      posted: posted.filter(Boolean).length,
      postMs,
      clearMs,
      statuses: Object.fromEntries(rows.results.map((r) => [r.status, r.n])),
      ticks,
      gasPerPayment: gas,
      blocks: BigInt(blocks),
    });
  } finally {
    anvil.kill();
  }
}

async function liveRun(): Promise<void> {
  const url = process.env.AGENT_URL;
  const token = process.env.ADMIN_TOKEN;
  const payee = process.env.PAYEE;
  const name = process.env.PAYEE_NAME;
  if (!url || !token || !payee || !name) {
    console.error("Set AGENT_URL, ADMIN_TOKEN, PAYEE (address) and PAYEE_NAME (as registered on Rules).");
    process.exit(1);
  }
  const run = Date.now().toString(36);
  const refs = Array.from({ length: N }, (_, i) => `LOAD-${run}-${i}`);
  const t0 = Date.now();
  const postMs: number[] = [];
  const ok = await Promise.all(
    refs.map(async (ref) => {
      const s = Date.now();
      const res = await fetch(`${url}/api/invoices`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ ref, payee_name: name, pay_to: payee, amount: process.env.AMOUNT ?? "0.001" }),
      }).catch(() => null);
      postMs.push(Date.now() - s);
      if (res && res.status !== 201) console.error(ref, res.status, await res.text());
      return res?.status === 201;
    }),
  );
  const want = new Set(refs.filter((_, i) => ok[i]));
  let statuses: Record<string, number> = {};
  for (;;) {
    await new Promise((r) => setTimeout(r, 5000));
    const rows = (await (await fetch(`${url}/api/invoices`)).json()) as { ref: string; status: string }[];
    const mine = rows.filter((r) => want.has(r.ref));
    statuses = {};
    for (const r of mine) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
    const done = mine.filter((r) => TERMINAL.has(r.status)).length;
    process.stdout.write(`\r  ${done}/${want.size} settled after ${secs(Date.now() - t0)}   `);
    if (done >= want.size || Date.now() - t0 > 15 * 60_000) break;
  }
  report(`Live agent at ${new URL(url).host}`, { posted: want.size, postMs, clearMs: Date.now() - t0, statuses });
}

await (live ? liveRun() : local());
