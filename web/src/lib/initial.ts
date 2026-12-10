// Server components only (page.tsx files): uses Next's fetch cache.
import { agentUrl } from "@/lib/env";
import type { AgentInvoice, AgentLog, AgentStatus } from "@/lib/qagent";
import type { Evidence } from "@/lib/proofs";

/** How stale the first screen may be. The browser refetches everything live right after it loads. */
export const INITIAL_REVALIDATE_SECONDS = 20;

export type Initial = {
  evidence: Evidence | null;
  status: AgentStatus | null;
  log: AgentLog[] | null;
  invoices: AgentInvoice[] | null;
  /** When the server read it, for react-query's freshness. */
  at: number;
};

async function get<T>(path: string): Promise<T | null> {
  if (!agentUrl) return null;
  try {
    const res = await fetch(`${agentUrl}${path}`, {
      next: { revalidate: INITIAL_REVALIDATE_SECONDS },
      // Regeneration runs in the background (visitors get the cached page), so allow for /api/evidence's
      // 2–5 s of RPC reads. If it still fails, the page renders without it and the browser fetches it.
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** The agent's view of the vault, read on the server so the first paint already shows live numbers. */
export async function loadInitial(parts: { dashboard?: boolean; snapshot?: boolean } = {}): Promise<Initial> {
  const [evidence, status, log, invoices] = await Promise.all([
    get<Evidence>("/api/evidence"),
    parts.dashboard ? get<AgentStatus>("/api/status") : null,
    parts.dashboard ? get<AgentLog[]>("/api/log?limit=60") : null,
    parts.dashboard || parts.snapshot ? get<AgentInvoice[]>("/api/invoices") : null,
  ]);
  return { evidence, status, log, invoices, at: Date.now() };
}
