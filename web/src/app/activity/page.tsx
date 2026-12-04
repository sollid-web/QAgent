"use client";

import { qagentVaultAbi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { decodeEventLog, type Address, type Hex, type PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { short } from "@/lib/order";
import { fmt } from "@/lib/qagent";
import { useNetwork } from "@/lib/network";

/** One vault event, in words. */
interface Item {
  key: string;
  block: bigint;
  time?: number;
  tx: Hex;
  kind: "pay" | "voucher" | "line" | "owner" | "safety";
  text: string;
}

type Raw = { topics: Hex[]; data: Hex; blockNumber: bigint; time?: number; tx: Hex; index: number };

const EXPLORER_API = "https://explorer-test.qday.info/api";
const RPC_WINDOW = 20_000n;

/** The explorer's Etherscan-style API returns every log of the vault in one call. */
async function fromExplorer(vault: Address, fromBlock: bigint): Promise<Raw[]> {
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
async function fromRpc(client: PublicClient, vault: Address, fromBlock: bigint): Promise<Raw[]> {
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

function describe(r: Raw, agentish: (a: Address) => string): Item | null {
  let ev;
  try {
    ev = decodeEventLog({ abi: qagentVaultAbi, topics: r.topics as [Hex, ...Hex[]], data: r.data });
  } catch {
    return null;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const a = ev.args as any;
  const base = { key: `${r.tx}-${r.index}`, block: r.blockNumber, time: r.time, tx: r.tx };
  switch (ev.eventName) {
    case "Paid":
      return { ...base, kind: "pay", text: `${agentish(a.by)} paid ${fmt(a.amount)} tUSD8 to ${short(a.payee)}` };
    case "ApprovalRequested":
      return { ...base, kind: "safety", text: `Payment of ${fmt(a.amount)} tUSD8 to ${short(a.payee)} is waiting for the owner (request #${a.id})` };
    case "RequestApproved":
      return { ...base, kind: "pay", text: `Owner approved request #${a.id}` };
    case "RequestRejected":
      return { ...base, kind: "safety", text: `Owner rejected request #${a.id}` };
    case "PausedSet":
      return { ...base, kind: "safety", text: a.paused ? "Owner paused agent payments" : "Owner resumed agent payments" };
    case "VoucherRedeemed":
      return { ...base, kind: "voucher", text: `${short(a.merchant)} redeemed an offline voucher: ${fmt(a.amount)} tUSD8 from line #${a.lineId}` };
    case "LineOpened":
      return { ...base, kind: "line", text: `${agentish(a.by)} set aside ${fmt(a.limit)} tUSD8 for ${short(a.merchant)} (line #${a.lineId})` };
    case "LineExtended":
      return { ...base, kind: "line", text: `${agentish(a.by)} topped up line #${a.lineId} to ${fmt(a.limit)} tUSD8` };
    case "LineClosed":
      return { ...base, kind: "line", text: `Line #${a.lineId} ended; ${fmt(a.released)} tUSD8 back in the vault` };
    case "PasskeyRegistered":
      return { ...base, kind: "voucher", text: `A rider's passkey was registered (${short(a.issuer)})` };
    case "PayeeSet":
      return { ...base, kind: "owner", text: `Owner ${a.active ? "registered" : "removed"} payee ${short(a.payee)}` };
    case "MerchantSet":
      return { ...base, kind: "owner", text: `Owner ${a.allowed ? "approved" : "removed"} merchant ${short(a.merchant)}` };
    case "IssuerSet":
      return { ...base, kind: "owner", text: `Owner ${a.allowed ? "approved" : "removed"} rider key ${short(a.issuer)}` };
    case "AgentSet":
      return { ...base, kind: "owner", text: `Owner ${a.allowed ? "allowed" : "removed"} agent ${short(a.agent)}` };
    case "PolicySet":
      return { ...base, kind: "owner", text: `Owner set limits: ${fmt(a.maxPerPayment)} per payment, ${fmt(a.dailyCap)} a day, approval above ${fmt(a.approvalThreshold)}` };
    case "LinePolicySet":
      return { ...base, kind: "owner", text: `Owner set the agent's line limits: ${fmt(a.maxPerLine)} per line, ${fmt(a.maxAgentReserved)} in total` };
    case "Deposited":
      return { ...base, kind: "owner", text: `${fmt(a.amount)} tUSD8 deposited` };
    case "Withdrawn":
      return { ...base, kind: "owner", text: `Owner withdrew ${fmt(a.amount)} tUSD8` };
    case "OwnerProposed":
    case "OwnerChanged":
      return { ...base, kind: "safety", text: ev.eventName === "OwnerProposed" ? `New owner proposed: ${short(a.pendingOwner)}` : `Owner is now ${short(a.owner)}` };
    default:
      return null;
  }
}

const KIND_LABEL: Record<Item["kind"], string> = { pay: "PAY", voucher: "VOUCHER", line: "LINE", owner: "RULES", safety: "SAFETY" };

function when(i: Item): string {
  if (!i.time) return `block ${i.block}`;
  const s = Math.max(0, Math.floor(Date.now() / 1000) - i.time);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(i.time * 1000).toLocaleDateString();
}

export default function ActivityPage() {
  const { net } = useNetwork();
  const vault = net.vault;
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const owner = useQuery({
    queryKey: ["vault-owner", vault],
    enabled: Boolean(client && vault),
    queryFn: () => client!.readContract({ address: vault!, abi: qagentVaultAbi, functionName: "owner" }) as Promise<Address>,
  });

  const feed = useQuery({
    queryKey: ["vault-activity", net.chain.id, vault],
    enabled: Boolean(client && vault),
    refetchInterval: 20_000,
    queryFn: async () => {
      const from = net.deployBlock ?? 0n;
      let raws: Raw[];
      let source: "explorer" | "rpc" = "explorer";
      try {
        if (!net.hasExplorer) throw new Error("no explorer");
        raws = await fromExplorer(vault!, from);
      } catch {
        raws = await fromRpc(client!, vault!, from);
        source = "rpc";
      }
      return { raws, source };
    },
  });

  const o = owner.data?.toLowerCase();
  const who = (a: Address) => (a?.toLowerCase() === o ? "Owner" : "The agent");
  const items = (feed.data?.raws ?? [])
    .map((r) => describe(r, who))
    .filter((x): x is Item => Boolean(x))
    .sort((x, y) => (x.block === y.block ? 0 : x.block > y.block ? -1 : 1));

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Public · straight from the chain</p>
          <h1>Everything the vault did</h1>
          <p className="lede">
            Every payment, offline voucher, credit line and rule change, read from the vault&apos;s on-chain events. Nothing here comes from our
            server, so anyone can check it.
          </p>
        </div>
      </div>

      {!vault && <p className="err">No vault configured on {net.label}.</p>}

      <div className="card">
        {feed.isLoading && <p className="faint">Reading the vault&apos;s events…</p>}
        {feed.isError && <p className="err">Couldn&apos;t read the chain: {(feed.error as Error).message.split("\n")[0]}</p>}
        {feed.data && (
          <ul className="feed stacked">
            {items.map((i) => (
              <li key={i.key} style={{ gridTemplateColumns: "64px 70px minmax(0,1fr)" }}>
                <span className="when">{when(i)}</span>
                <span className={`kind ${i.kind === "safety" ? "APPROVAL" : i.kind === "pay" ? "EXEC" : i.kind === "line" || i.kind === "voucher" ? "LINE" : ""}`}>
                  {KIND_LABEL[i.kind]}
                </span>
                <span>
                  {i.text}
                  {net.hasExplorer && (
                    <div className="detail">
                      <a href={txUrl(i.tx)} target="_blank" rel="noreferrer">
                        {short(i.tx)}
                      </a>
                    </div>
                  )}
                </span>
              </li>
            ))}
            {items.length === 0 && <li className="faint">Nothing yet.</li>}
          </ul>
        )}
        {feed.data?.source === "rpc" && <p className="faint" style={{ marginTop: 10 }}>Showing roughly the last {RPC_WINDOW.toLocaleString()} blocks.</p>}
      </div>
    </main>
  );
}
