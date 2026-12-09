"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { aevumTestnet } from "@aevum-kit/aevum";
import { numberToHex, type Chain, type EIP1193Provider } from "viem";
import { useAccount, useSwitchChain } from "wagmi";
import { defaultNetwork, networkByChainId, networkByKey, type Network, type NetworkKey } from "./env";
import { explain } from "./errors";

const STORAGE_KEY = "aevum-kit:network";
/** Set once the app has asked this session's wallet to switch by itself, so it never nags twice. */
const AUTO_PROMPTED = "aevum-kit:auto-switch-prompted";

/** The wallet_addEthereumChain parameters for `chain` (EIP-3085). Aevum: 0xabe5 = 44005, tQDAY, 18 decimals. */
export function addChainParams(chain: Chain) {
  return {
    chainId: numberToHex(chain.id),
    chainName: chain.name,
    nativeCurrency: chain.nativeCurrency,
    rpcUrls: [...chain.rpcUrls.default.http],
    ...(chain.blockExplorers ? { blockExplorerUrls: [chain.blockExplorers.default.url] } : {}),
  };
}

/** The wallet doesn't know the chain yet (EIP-3326: 4902). Some wallets wrap the code or only say it. */
function unknownChain(e: unknown): boolean {
  const x = e as { code?: number; data?: { originalError?: { code?: number } }; message?: string } | undefined;
  return x?.code === 4902 || x?.data?.originalError?.code === 4902 || /unrecognized chain|not been added|unknown chain|4902/i.test(x?.message ?? "");
}

/**
 * Switch the wallet to `chain`, adding it first if the wallet has never seen it
 * (wallet_switchEthereumChain, then wallet_addEthereumChain on 4902).
 */
export async function addOrSwitchChain(provider: EIP1193Provider, chain: Chain): Promise<void> {
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: numberToHex(chain.id) }] });
  } catch (e) {
    if (!unknownChain(e)) throw e;
    await provider.request({ method: "wallet_addEthereumChain", params: [addChainParams(chain)] } as never);
    // Most wallets switch after adding; ask again for the ones that don't.
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: numberToHex(chain.id) }] }).catch(() => undefined);
  }
}

/** One click to QDay Aevum testnet (chain 44005, https://rpc-test.qday.info). */
export const addOrSwitchAevum = (provider: EIP1193Provider) => addOrSwitchChain(provider, aevumTestnet);

interface NetworkState {
  /** The network every page reads from and sends to. */
  net: Network;
  /** Pick a network. If a wallet is connected, it is asked to switch first. */
  select: (key: NetworkKey) => void;
  /** The network we asked the wallet to switch to, while it's waiting for the user. */
  switchingTo: Network | null;
  /** Why the last switch failed, in plain words. */
  switchError: string | null;
  /** The chain the wallet itself reports right now (asked directly, not cached). */
  walletChainId: number | undefined;
}

const NetworkContext = createContext<NetworkState | null>(null);

function remember(key: NetworkKey) {
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch {
    // Storage can be blocked (private mode, previews). Not remembering the choice is fine.
  }
}

/**
 * Which network the app is on.
 *  - Wallet connected and on a configured network: the app follows the wallet.
 *  - Otherwise: the last choice from the switcher (or the first network in NEXT_PUBLIC_NETWORKS).
 * With a wallet connected, picking a network asks the wallet to switch, and the app only moves once
 * the wallet has actually switched. That way the app never reads one chain while the wallet signs on another.
 */
export function NetworkProvider({ children }: { children: ReactNode }) {
  const { chainId, isConnected, connector } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const [key, setKey] = useState<NetworkKey>(defaultNetwork.key);
  const [switchingTo, setSwitchingTo] = useState<Network | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | undefined>(undefined);

  // Ask the wallet for its chain straight after connecting, and again whenever the tab comes back
  // into view: some wallets (and per-site network settings) change chain without an event, and the
  // owner should see "wrong network" before trying anything, not when a transaction fails.
  useEffect(() => {
    if (!isConnected) {
      setWalletChainId(undefined);
      return;
    }
    let stop = false;
    const ask = async () => {
      const provider = (await connector?.getProvider?.().catch(() => undefined)) as EIP1193Provider | undefined;
      const hex = (await provider?.request?.({ method: "eth_chainId" }).catch(() => undefined)) as string | undefined;
      if (!stop && hex) setWalletChainId(Number.parseInt(hex, 16));
    };
    void ask();
    const again = setTimeout(ask, 1500);
    const onShow = () => document.visibilityState === "visible" && void ask();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      stop = true;
      clearTimeout(again);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [isConnected, connector, chainId]);

  useEffect(() => {
    try {
      const saved = networkByKey(localStorage.getItem(STORAGE_KEY));
      if (saved) setKey(saved.key);
    } catch {
      // See remember().
    }
  }, []);

  useEffect(() => {
    const walletNet = isConnected ? networkByChainId(chainId) : undefined;
    if (!walletNet) return;
    setKey(walletNet.key);
    remember(walletNet.key);
    setSwitchingTo(null);
    setSwitchError(null);
  }, [chainId, isConnected]);

  const select = useCallback(
    async (next: NetworkKey) => {
      const target = networkByKey(next);
      if (!target) return;
      setSwitchError(null);
      if (!isConnected || (walletChainId ?? chainId) === target.chain.id) {
        setKey(target.key);
        remember(target.key);
        return;
      }
      setSwitchingTo(target);
      try {
        // Ask the wallet directly, so a wallet that has never seen the chain gets
        // wallet_addEthereumChain. Fall back to wagmi (e.g. WalletConnect sessions).
        const provider = (await connector?.getProvider?.().catch(() => undefined)) as EIP1193Provider | undefined;
        if (provider?.request) await addOrSwitchChain(provider, target.chain);
        else await switchChainAsync({ chainId: target.chain.id });
      } catch (e) {
        console.error("[network] switch failed", target.chain.id, e);
        setSwitchError(`Couldn't switch to ${target.label}: ${explain(e)}`);
      } finally {
        setSwitchingTo(null);
      }
    },
    [chainId, walletChainId, isConnected, connector, switchChainAsync],
  );

  // A wallet that connects on a chain this app doesn't use: offer the switch once per session,
  // a moment after connecting, without waiting for the user to try anything.
  const actual = walletChainId ?? chainId;
  useEffect(() => {
    if (!isConnected || actual === undefined || networkByChainId(actual)) return;
    try {
      if (sessionStorage.getItem(AUTO_PROMPTED)) return;
      sessionStorage.setItem(AUTO_PROMPTED, "1");
    } catch {
      return; // no session storage: never auto-prompt, the banner button still works
    }
    void select(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, actual]);

  const net = networkByKey(key) ?? defaultNetwork;
  return (
    <NetworkContext.Provider value={{ net, select: (k) => void select(k), switchingTo, switchError, walletChainId }}>{children}</NetworkContext.Provider>
  );
}

export function useNetwork(): NetworkState {
  const ctx = useContext(NetworkContext);
  if (!ctx) throw new Error("useNetwork must be used inside <NetworkProvider>");
  return ctx;
}
