"use client";

import { qagentVaultAbi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { zeroAddress, type PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { useNetwork } from "@/lib/network";

/**
 * The app is ahead of the vault: a vault deployed before batch settlement, voucher time windows and
 * the lost-phone switch can't settle today's vouchers. Say so on every page instead of letting each
 * action fail with "reverted for an unknown reason".
 */
export function OutdatedVault() {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const q = useQuery({
    queryKey: ["vault-version", net.chain.id, net.vault],
    enabled: Boolean(client && net.vault),
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: async () => {
      try {
        await client!.readContract({ address: net.vault!, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [zeroAddress] });
        return "current" as const;
      } catch (e) {
        // A network failure isn't proof of an old vault: only a revert with no data is.
        return /revert|returned no data/i.test(String((e as Error).message)) ? ("outdated" as const) : ("unknown" as const);
      }
    },
  });
  if (q.data !== "outdated") return null;
  return (
    <div className="banner" role="alert">
      <div className="shell">
        <span>
          The vault on {net.label} is an older version than this app, so vouchers can&apos;t be redeemed and a lost phone can&apos;t be reported yet.
          Accepted vouchers are safe and stay queued. Business owner: upgrade the vault, then update the app&apos;s vault address.
        </span>
      </div>
    </div>
  );
}
