import type { Address, Hex, PublicClient } from "viem";
import type { Raw } from "./vaultEvents";

const EXPLORER_API = "https://explorer-test.qday.info/api";
export const RPC_WINDOW = 20_000n;

/** The explorer's Etherscan-style API returns every log of the vault in one call. */
export async function fromExplorer(vault: Address, fromBlock: bigint): Promise<Raw[]> {
  const url = `${EXPLORER_API}?module=logs&action=getLogs&address=${vault}&fromBlock=${fromBlock}&toBlock=latest`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`explorer HTTP ${res.status}`);
  const body = (await res.json()) as {
    status: string;
    result: { topics: (Hex | null)[]; data: Hex; blockNumber: string; timeStamp: string; transactionHash: Hex; logIndex: string }[] | string;
  };
  if (!Array.isArray(body.result)) throw new Error("explorer returned no logs");
  return body.result.map((l) => ({
    topics: l.topics.filter(Boolean) as Hex[],
    data: l.data,
    blockNumber: BigInt(l.blockNumber),
    time: Number(BigInt(l.timeStamp)),
    tx: l.transactionHash,
    index: Number(BigInt(l.logIndex || "0x0")),
  }));
}

/** Fallback: the RPC, which allows 1,000 blocks per call, over the recent window. */
export async function fromRpc(client: PublicClient, vault: Address, fromBlock: bigint): Promise<Raw[]> {
  const head = await client.getBlockNumber();
  let start = head > RPC_WINDOW ? head - RPC_WINDOW : 0n;
  if (fromBlock > start) start = fromBlock;
  const ranges: [bigint, bigint][] = [];
  for (let b = start; b <= head; b += 1000n) ranges.push([b, b + 999n > head ? head : b + 999n]);
  const out: Raw[] = [];
  for (let i = 0; i < ranges.length; i += 8) {
    const batch = await Promise.all(ranges.slice(i, i + 8).map(([f, t]) => client.getLogs({ address: vault, fromBlock: f, toBlock: t })));
    for (const logs of batch)
      for (const l of logs) out.push({ topics: l.topics as Hex[], data: l.data, blockNumber: l.blockNumber, tx: l.transactionHash, index: l.logIndex });
  }
  return out;
}

/** Every log of the vault since `fromBlock`: the explorer when there is one, else the RPC's recent window. */
export async function vaultLogs(client: PublicClient, vault: Address, fromBlock: bigint, hasExplorer: boolean): Promise<{ raws: Raw[]; source: "explorer" | "rpc" }> {
  try {
    if (!hasExplorer) throw new Error("no explorer");
    return { raws: await fromExplorer(vault, fromBlock), source: "explorer" };
  } catch {
    return { raws: await fromRpc(client, vault, fromBlock), source: "rpc" };
  }
}
