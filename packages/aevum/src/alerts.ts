import { keccak256, toHex } from "viem";

/**
 * What the vault owner signs (no transaction, no gas) to turn on phone alerts for one device.
 * The agent rebuilds it from the subscription and checks the signature against vault.owner().
 */
export function alertConsentMessage(p: { vault: string; chainId: number; endpoint: string; issuedAt: number }): string {
  const device = keccak256(toHex(p.endpoint)).slice(2, 12);
  return `QAgent: send approval alerts for vault ${p.vault.toLowerCase()} on chain ${p.chainId} to this device.\nDevice: ${device}\nSigned at: ${p.issuedAt}`;
}
