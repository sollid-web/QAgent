"use client";

import { useNetwork } from "@/lib/network";
import { useEffect, useMemo, useState } from "react";
import { createPublicClient, http } from "viem";

type ConnectionState = "checking" | "connected" | "unavailable" | "wrong-chain";

export function QDayConnectionStatus() {
  const { net } = useNetwork();
  const client = useMemo(
    () =>
      createPublicClient({
        chain: net.chain,
        transport: http(net.chain.rpcUrls.default.http[0], { timeout: 4_500, retryCount: 0 }),
      }),
    [net.chain],
  );
  const [state, setState] = useState<ConnectionState>("checking");
  const [actualChainId, setActualChainId] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const [chainId] = await Promise.all([client.getChainId(), client.getBlockNumber()]);
        if (active) {
          setActualChainId(chainId);
          setState(chainId === net.chain.id ? "connected" : "wrong-chain");
        }
      } catch {
        if (active) setState("unavailable");
      } finally {
        checking = false;
      }
    };

    void check();
    const interval = window.setInterval(() => void check(), 30_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [client, net.chain.id]);

  const label =
    state === "checking"
      ? `Checking ${net.label}…`
      : state === "connected"
        ? actualChainId === 44005
          ? "Connected to QDay Aevum (44005)"
          : `Connected to ${net.label} (${actualChainId})`
        : state === "wrong-chain"
          ? `RPC chain mismatch · expected ${net.chain.id}, got ${actualChainId}`
          : net.chain.id === 44005
            ? "QDay RPC unavailable · cached proofs remain available"
            : `${net.label} RPC unavailable`;

  return (
    <span className={`network-status ${state}`} role="status" aria-live="polite">
      <span className="network-status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}
