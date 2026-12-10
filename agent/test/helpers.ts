import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Database, Statement } from "../src/db";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** node:sqlite behind the D1 interface the agent uses. */
export function memoryDb(): Database {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(`${root}/agent/schema.sql`, "utf8"));
  const prepare = (q: string, values: unknown[] = []): Statement => {
    const norm = () => values.map((v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v)) as never[];
    return {
      bind: (...v) => prepare(q, v),
      run: async () => {
        const r = sql.prepare(q).run(...norm());
        return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
      },
      all: async <T>() => ({ results: sql.prepare(q).all(...norm()) as T[] }),
      first: async <T>() => (sql.prepare(q).get(...norm()) as T) ?? null,
    };
  };
  return { prepare: (q) => prepare(q) };
}

// anvil's well-known dev keys: local testing only.
export const KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  agent: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  supplier: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  attacker: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
} as const satisfies Record<string, Hex>;

export const addr = (k: Hex) => privateKeyToAccount(k).address;

export const anvilChain = defineChain({
  id: 31337,
  name: "anvil",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [`http://127.0.0.1:${process.env.ANVIL_PORT ?? "8546"}`] } },
});

export async function startAnvil(): Promise<ChildProcess> {
  const proc = spawn("anvil", ["--hardfork", "shanghai", "--port", process.env.ANVIL_PORT ?? "8546", "--silent"], { stdio: "ignore" });
  const pc = createPublicClient({ chain: anvilChain, transport: http() });
  for (let i = 0; i < 50; i++) {
    try {
      await pc.getChainId();
      return proc;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("anvil did not start");
}

function artifact(name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(`${root}/contracts/out/${name}.sol/${name}.json`, "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

export const clients = () => ({
  public: createPublicClient({ chain: anvilChain, transport: http() }),
  test: createTestClient({ chain: anvilChain, mode: "anvil", transport: http() }),
  wallet: (k: Hex) => createWalletClient({ chain: anvilChain, account: privateKeyToAccount(k), transport: http() }),
});

export async function deploy(): Promise<{ token: Address; vault: Address; tokenAbi: Abi }> {
  const c = clients();
  const owner = c.wallet(KEYS.owner);
  const mock = artifact("MockUSD8");
  const vaultArt = artifact("QAgentVault");
  const h1 = await owner.deployContract({ abi: mock.abi, bytecode: mock.bytecode });
  const token = (await c.public.waitForTransactionReceipt({ hash: h1 })).contractAddress!;
  const h2 = await owner.deployContract({
    abi: vaultArt.abi,
    bytecode: vaultArt.bytecode,
    args: [
      token,
      owner.account.address,
      { maxPerPayment: 500_000_000n, dailyCap: 300_000_000n, approvalThreshold: 100_000_000n },
      "https://qagent-testnet.vercel.app",
      "qagent-testnet.vercel.app",
    ],
  });
  const vault = (await c.public.waitForTransactionReceipt({ hash: h2 })).contractAddress!;
  const mint = await owner.writeContract({ address: token, abi: mock.abi, functionName: "mint", args: [vault, 1_000_000_000n] });
  await c.public.waitForTransactionReceipt({ hash: mint });
  return { token, vault, tokenAbi: mock.abi };
}
