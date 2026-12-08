"use client";

import { ErrorNote } from "@/components/ErrorNote";
import { qagentVaultAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { type Address, type Hex, type PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { short } from "@/lib/order";
import { fmt } from "@/lib/qagent";
import { useNetwork } from "@/lib/network";

import { describeVaultLog, type Item } from "@/lib/vaultEvents";
import { RPC_WINDOW, vaultLogs } from "@/lib/vaultLogs";
import { TxLink } from "@/components/TxSheet";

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
      return vaultLogs(client!, vault!, net.deployBlock ?? 0n, Boolean(net.hasExplorer));
    },
  });

  const o = owner.data?.toLowerCase();
  const who = (a: Address) => (a?.toLowerCase() === o ? "Owner" : "The agent");
  const items = (feed.data?.raws ?? [])
    .map((r) => describeVaultLog(r, who))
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

      {!vault && <ErrorNote error={`This app has no vault on ${net.label}. Switch to Aevum Testnet with the network picker at the top.`} />}

      <div className="card">
        {feed.isLoading && <p className="faint">Reading the vault&apos;s events…</p>}
        {feed.isError && <ErrorNote error={feed.error} />}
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
                  <div className="detail">
                    <TxLink hash={i.tx}>{short(i.tx)}</TxLink>
                  </div>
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
