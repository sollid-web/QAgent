"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";

/** Reads of the chain (balances, lines, rules), not the agent's own feeds: pages explain those themselves. */
const isChainRead = (key: readonly unknown[]) => key[0] !== "agent" && key[0] !== "evidence";
const NETWORKY = /Couldn't reach|slow to answer|busy right now/;

/**
 * One banner for every page when the app can't read the chain: what's wrong and what to do,
 * instead of numbers that never load. Clears by itself once reads succeed again.
 */
export function NetworkTrouble() {
  const qc = useQueryClient();
  const { net } = useNetwork();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const cache = qc.getQueryCache();
    const update = () => {
      const failing = cache
        .getAll()
        .filter((q) => q.state.status === "error" && isChainRead(q.queryKey) && q.state.fetchStatus !== "fetching")
        .map((q) => explain(q.state.error));
      const hit = failing.find((m) => NETWORKY.test(m));
      setMessage(hit ?? null);
    };
    update();
    return cache.subscribe(update);
  }, [qc]);

  if (!message) return null;
  return (
    <div className="banner" role="alert">
      <div className="shell">
        <span>
          {message.replace("the Aevum network", net.label)} Numbers on this page may be missing until it&apos;s back; nothing you&apos;ve signed is lost.
        </span>
        <button type="button" className="btn small" onClick={() => void qc.refetchQueries({ type: "active", predicate: (q) => isChainRead(q.queryKey) })}>
          Try again
        </button>
      </div>
    </div>
  );
}
