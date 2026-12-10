"use client";

import "@rainbow-me/rainbowkit/styles.css";
import { RainbowKitProvider, darkTheme } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAccount, WagmiProvider } from "wagmi";
import { NetworkProvider, useNetwork } from "@/lib/network";
import { wagmiConfig } from "@/lib/wagmi";

const theme = darkTheme({ accentColor: "#0257FF", borderRadius: "medium" });
const walletReadQueries = new Set(["readContract", "readContracts", "balance", "vault-events", "vault-activity", "vault-owner"]);

function WalletQuerySync() {
  const { address, chainId, isConnected } = useAccount();
  const client = useQueryClient();
  const previous = useRef<string | null>(null);

  useEffect(() => {
    if (!isConnected || !address) {
      previous.current = null;
      return;
    }

    const identity = `${address.toLowerCase()}:${chainId ?? ""}`;
    if (previous.current !== identity) {
      previous.current = identity;
      void client.invalidateQueries({
        predicate: (query) =>
          typeof query.queryKey[0] === "string" &&
          walletReadQueries.has(query.queryKey[0]),
      });
    }
  }, [address, chainId, client, isConnected]);

  return null;
}

/** Connect the wallet straight to the network picked in the header, not always the first one. */
function RainbowKit({ children }: { children: ReactNode }) {
  const { net } = useNetwork();
  return (
    <RainbowKitProvider initialChain={net.chain} locale="en-US" theme={theme} appInfo={{ appName: "QAgent" }}>
      {children}
    </RainbowKitProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            retryDelay: 500,
            staleTime: 3_000,
            refetchOnWindowFocus: true,
            refetchOnReconnect: true,
          },
        },
      }),
  );
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <WalletQuerySync />
        <NetworkProvider>
          <RainbowKit>{children}</RainbowKit>
        </NetworkProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
