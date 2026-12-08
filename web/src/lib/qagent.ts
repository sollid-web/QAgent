"use client";

import { getLogsChunked, qagentVaultAbi, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatUnits, getAbiItem, parseUnits, type Abi, type Address, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import { agentUrl } from "./env";
import { toast } from "@/components/Toasts";
import { explainAction, type ExplainedError } from "./errors";
import { useNetwork } from "./network";

/** tUSD8 has 6 decimals (never 18). */
export const DECIMALS = TUSD8_DECIMALS;
export const fmt = (units: bigint | undefined, digits = 2) =>
  units === undefined ? "—" : Number(formatUnits(units, DECIMALS)).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: 6 });
export const toUnits = (s: string) => parseUnits(s.trim() || "0", DECIMALS);

/** localStorage that never throws (private mode, blocked storage). */
export const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw, (_, v) => (typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v)) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v)));
    } catch {
      /* not remembering is acceptable */
    }
  },
};

/** The vault on the current network and its live state. */
export function useVault() {
  const { net } = useNetwork();
  const vault = net.vault;
  const chainId = net.chain.id;
  const day = BigInt(Math.floor(Date.now() / 86_400_000));
  const c = (functionName: string, args: unknown[] = []) =>
    ({ address: vault!, abi: qagentVaultAbi, functionName, args, chainId }) as const;
  const reads = useReadContracts({
    contracts: (vault
      ? [c("owner"), c("paused"), c("policy"), c("free"), c("reserved"), c("spentOnDay", [day]), c("requestCount"), c("token")]
      : []) as never,
    query: { enabled: Boolean(vault), refetchInterval: 15_000 },
  });
  const r = reads.data as { result?: unknown }[] | undefined;
  const policy = r?.[2]?.result as readonly [bigint, bigint, bigint] | undefined;
  return {
    vault,
    chainId,
    net,
    isLoading: reads.isLoading,
    error: reads.error,
    refetch: reads.refetch,
    owner: r?.[0]?.result as Address | undefined,
    paused: r?.[1]?.result as boolean | undefined,
    policy: policy && { maxPerPayment: policy[0], dailyCap: policy[1], approvalThreshold: policy[2] },
    free: r?.[3]?.result as bigint | undefined,
    reserved: r?.[4]?.result as bigint | undefined,
    spentToday: r?.[5]?.result as bigint | undefined,
    requestCount: r?.[6]?.result as bigint | undefined,
    token: r?.[7]?.result as Address | undefined,
  };
}

export function useIsOwner(owner: Address | undefined) {
  const { address, chainId } = useAccount();
  const { net } = useNetwork();
  return Boolean(owner && address && chainId === net.chain.id && owner.toLowerCase() === address.toLowerCase());
}

/** Owner actions in words, for the confirmation toast. */
const ACTION_WORDS: Record<string, string> = {
  setPolicy: "limits updated",
  setPayee: "payee updated",
  setPaused: "pause switch changed",
  setAgent: "agent updated",
  setMerchant: "merchant updated",
  setIssuer: "rider key updated",
  revokeIssuer: "rider key revoked",
  setLinePolicy: "line limits updated",
  openLine: "line opened",
  extendLine: "line topped up",
  closeLine: "line closed",
  approve: "payment approved",
  reject: "payment rejected",
  deposit: "deposit made",
  withdraw: "withdrawal made",
};

/** Send an owner transaction to the vault and wait for it. */
export function useVaultAction() {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id });
  const { writeContractAsync } = useWriteContract();
  const { address: from } = useAccount();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ExplainedError | null>(null);
  const [lastTx, setLastTx] = useState<`0x${string}` | null>(null);

  async function send(label: string, functionName: string, args: unknown[]) {
    if (!net.vault || !client) return false;
    setBusy(label);
    setError(null);
    let sent: `0x${string}` | null = null;
    try {
      // Dry-run first: the vault's own error (RevokedIssuer, InsufficientFree, …) comes back by name,
      // and a transaction that would revert never costs the owner gas.
      if (from) {
        await client.simulateContract({ account: from, address: net.vault, abi: qagentVaultAbi, functionName: functionName as never, args: args as never } as never);
      }
      const hash = await writeContractAsync({
        address: net.vault,
        abi: qagentVaultAbi,
        functionName: functionName as never,
        args: args as never,
        chainId: net.chain.id,
        type: "legacy",
      } as never);
      setLastTx(hash);
      sent = hash;
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The transaction reverted.");
      await qc.invalidateQueries();
      // Every policy action ends with its on-chain proof: the toast opens the transaction.
      const what = ACTION_WORDS[functionName] ?? functionName;
      toast({ tone: "good", title: `Done: ${what}`, detail: `Confirmed on ${net.label}. Tap to see the transaction.`, tx: hash });
      return true;
    } catch (e) {
      setError(explainAction(e));
      if (sent) toast({ tone: "bad", title: `Failed: ${ACTION_WORDS[functionName] ?? functionName}`, detail: "The transaction was mined but reverted.", tx: sent });
      return false;
    } finally {
      setBusy(null);
    }
  }
  return { send, busy, error: error?.text ?? null, errorAction: error?.action, lastTx, clearError: () => setError(null) };
}

/** Read every event of one kind from the vault (chunked: Aevum caps getLogs at 1,000 blocks). */
export function useVaultEvents<
  N extends
    | "PayeeSet"
    | "LineOpened"
    | "ApprovalRequested"
    | "VoucherRedeemed"
    | "Paid"
    | "MerchantSet"
    | "IssuerSet"
    | "IssuerRevoked"
    | "PaymentRelayed"
    | "SettlementRejected",
>(name: N) {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  return useQuery({
    queryKey: ["vault-events", net.chain.id, net.vault, name],
    enabled: Boolean(client && net.vault),
    refetchInterval: 30_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const window = 20_000n;
      let from = head > window ? head - window : 0n;
      if (net.deployBlock !== undefined && net.deployBlock > from) from = net.deployBlock;
      const logs = await getLogsChunked(client!, {
        address: net.vault!,
        event: getAbiItem({ abi: qagentVaultAbi as Abi, name: name as string }) as never,
        fromBlock: from,
        toBlock: head,
      });
      return logs as unknown as { args: Record<string, unknown>; transactionHash: `0x${string}`; blockNumber: bigint }[];
    },
  });
}

// ---------- the agent daemon ----------

export interface AgentInvoice {
  id: number;
  ref: string;
  payee_name: string;
  payee_address: string;
  amountFormatted: string;
  due_at: number;
  status: string;
  reason: string;
  source: string;
  tx_hash: string | null;
  request_id: number | null;
}
export interface AgentLog {
  id: number;
  ts: number;
  kind: string;
  title: string;
  detail: string;
  invoice_id: number | null;
  tx_hash: string | null;
}
export interface AgentStatus {
  running: boolean;
  lastTickSecondsAgo: number | null;
  invoices: Record<string, number>;
  ticks: { ts: number; source: string; ms: number; outcome: string }[];
}

/** `initial` (read on the server) shows straight away; the live fetch replaces it as soon as it lands. */
export function useAgent<T>(path: string, refetchInterval = 10_000, initial?: { data: T | null; at: number }) {
  return useQuery({
    queryKey: ["agent", path],
    enabled: Boolean(agentUrl),
    refetchInterval,
    initialData: initial?.data ?? undefined,
    initialDataUpdatedAt: initial?.at,
    queryFn: async (): Promise<T> => {
      const res = await fetch(`${agentUrl}${path}`);
      if (!res.ok) throw new Error(`agent HTTP ${res.status}`);
      return res.json();
    },
  });
}

export async function postInvoice(token: string, body: unknown) {
  const res = await fetch(`${agentUrl}/api/invoices`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string; invoice?: { ref: string } };
  if (!res.ok) throw new Error(json.error ?? `agent HTTP ${res.status}`);
  return json;
}

export const ago = (ts: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
