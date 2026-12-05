"use client";

import { addressUrl, links, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { useVault } from "@/lib/qagent";

/** On-chain proof, on every page: the contracts this app talks to, each a link to the explorer. */
export function ProofLinks() {
  const { net, vault, token } = useVault();
  const tokenAddress = token ?? (net.key === "aevum" ? TUSD8_ADDRESS : undefined);
  const item = (label: string, address: string | undefined) =>
    address ? (
      <span>
        {label}{" "}
        {net.hasExplorer ? (
          <a className="mono" href={addressUrl(address)} target="_blank" rel="noreferrer">
            {address}
          </a>
        ) : (
          <code>{address}</code>
        )}
      </span>
    ) : null;
  return (
    <footer className="proof-links" aria-label="On-chain proof">
      <div className="shell">
        <span>
          {net.chain.name} · chain {net.chain.id}
        </span>
        {item("QAgentVault", vault)}
        {item("tUSD8", tokenAddress)}
        {net.hasExplorer && (
          <>
            <a href={links.explorer} target="_blank" rel="noreferrer">
              Explorer
            </a>
            <a href={links.faucetWeb} target="_blank" rel="noreferrer">
              Faucet
            </a>
          </>
        )}
      </div>
    </footer>
  );
}
