import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import {
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  trustWallet,
} from "@rainbow-me/rainbowkit/wallets";
import type { Chain } from "viem";
import { createConfig, http, type Transport } from "wagmi";
import { networks, walletConnectProjectId } from "./env";

const appName = "QAgent";

// Trust, MetaMask and Rabby open the wallet app. The generic WalletConnect
// button does not: on Android Chrome it navigates to a wc: link, and Chrome
// then shows "This page couldn't load."
const connectors = connectorsForWallets(
  walletConnectProjectId
    ? [
        { groupName: "Popular", wallets: [trustWallet, metaMaskWallet, rabbyWallet] },
        { groupName: "More", wallets: [injectedWallet] },
      ]
    : [{ groupName: "Browser wallet", wallets: [injectedWallet] }],
  { appName, projectId: walletConnectProjectId ?? "not-set" },
);

const chains = networks.map((n) => n.chain) as [Chain, ...Chain[]];

export const wagmiConfig = createConfig({
  chains,
  connectors,
  transports: Object.fromEntries(
    chains.map((c) => [c.id, http(c.rpcUrls.default.http[0], { retryCount: 0, timeout: 8_000 })]),
  ) as Record<number, Transport>,
  ssr: true,
});
