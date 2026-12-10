import { getAddress, isAddress, type Address, type Chain } from "viem";
import { aevumFork, aevumTestnet, localAnvil } from "@aevum-kit/aevum";

export type NetworkKey = "aevum" | "fork" | "local";

export interface Network {
  key: NetworkKey;
  /** Short name for the network switcher. */
  label: string;
  chain: Chain;
  /** Your Checkout on this network, if you deployed one. */
  checkout?: Address;
  /** Your QAgentVault on this network, if you deployed one. */
  vault?: Address;
  /** Only scan events from this block onward on the Activity page. */
  deployBlock?: bigint;
  /** Explorer links only make sense on the real testnet. */
  hasExplorer: boolean;
}

// Forgiving about what gets pasted into Vercel: spaces, quotes, any letter case.
const address = (v: string | undefined): Address | undefined => {
  const t = v?.trim().replace(/^["']|["']$/g, "").trim();
  return t && isAddress(t, { strict: false }) ? getAddress(t) : undefined;
};
const block = (v: string | undefined): bigint | undefined => (v && /^\d+$/.test(v.trim()) ? BigInt(v.trim()) : undefined);

// NEXT_PUBLIC_* values must be written out in full so Next.js can inline them into the browser bundle.
const all: Record<NetworkKey, Network> = {
  aevum: {
    key: "aevum",
    label: "Aevum testnet",
    chain: aevumTestnet,
    checkout: address(process.env.NEXT_PUBLIC_CHECKOUT_AEVUM),
    vault: address(process.env.NEXT_PUBLIC_VAULT_AEVUM),
    deployBlock: block(process.env.NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM),
    hasExplorer: true,
  },
  fork: {
    key: "fork",
    label: "Local fork",
    chain: aevumFork,
    checkout: address(process.env.NEXT_PUBLIC_CHECKOUT_FORK),
    vault: address(process.env.NEXT_PUBLIC_VAULT_FORK),
    deployBlock: block(process.env.NEXT_PUBLIC_DEPLOY_BLOCK_FORK),
    hasExplorer: false,
  },
  local: {
    key: "local",
    label: "Local anvil",
    chain: localAnvil,
    checkout: address(process.env.NEXT_PUBLIC_CHECKOUT_LOCAL),
    vault: address(process.env.NEXT_PUBLIC_VAULT_LOCAL),
    deployBlock: undefined,
    hasExplorer: false,
  },
};

const requested = (process.env.NEXT_PUBLIC_NETWORKS ?? "aevum")
  .split(",")
  .map((k) => k.trim())
  .filter((k): k is NetworkKey => k in all);

/** The networks the app offers, in the order of NEXT_PUBLIC_NETWORKS. The first one is the default. */
export const networks: [Network, ...Network[]] = (() => {
  const keys = [...new Set(requested)];
  const list = (keys.length ? keys : (["aevum"] as NetworkKey[])).map((k) => all[k]);
  return list as [Network, ...Network[]];
})();

export const defaultNetwork = networks[0];

export function networkByChainId(chainId: number | undefined): Network | undefined {
  return networks.find((n) => n.chain.id === chainId);
}

export function networkByKey(key: string | null | undefined): Network | undefined {
  return networks.find((n) => n.key === key);
}

export const walletConnectProjectId = process.env.NEXT_PUBLIC_WC_PROJECT_ID || undefined;

/** Where the "Source" links and the clone command on the Docs page point. Override it for a fork or a preview deploy. */
export const repoUrl = (process.env.NEXT_PUBLIC_REPO_URL?.trim() || "https://github.com/sollid-web/QAgent").replace(/\.git$|\/+$/g, "");

/** The QAgent daemon (Cloudflare Worker), for its status, log and invoice queue. */
export const agentUrl = (process.env.NEXT_PUBLIC_AGENT_URL?.trim() || "").replace(/\/+$/, "");

/**
 * The "Try it" page's demo supplier: a payee registered on the vault, under this exact name, and
 * an invoice reference the live vault has already paid. MNP-001 was paid on v2, so check() would allow it again.
 */
export const demo = {
  payee: address(process.env.NEXT_PUBLIC_DEMO_PAYEE) ?? ("0xbcf438F0b8b6158A4F5eAc90D47edFf086E879c5" as Address),
  payeeName: process.env.NEXT_PUBLIC_DEMO_PAYEE_NAME?.trim() || "Mama Nkechi Provisions",
  paidRef: process.env.NEXT_PUBLIC_DEMO_PAID_REF?.trim() || "MNP-004",
  /** A merchant with a live voucher line, prefilled on a phone that hasn't saved its own. */
  merchant: address(process.env.NEXT_PUBLIC_DEMO_MERCHANT) ?? ("0x8eE076e1962DBb8B462aFB3Bc480bfF0a044C649" as Address),
};
