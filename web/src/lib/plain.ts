/** Shorten long hex (addresses, hashes) inside text, so it reads on a phone. */
export function plainText(s: string): string {
  return s
    .replace(/0x[0-9a-fA-F]{40,64}/g, (h) => `${h.slice(0, 6)}…${h.slice(-4)}`)
    .replace(/\s(?:URL:|Request body:|Raw Call Arguments:|Contract Call:|Docs:|Details:|Version:)[\s\S]*$/, "");
}

/** What each step of the agent's work means, in words. */
export const STEP: Record<string, string> = {
  READ: "Read",
  POLICY: "Vault check",
  SIGN: "Signed",
  EXEC: "Paid",
  BLOCK: "Refused",
  APPROVAL: "Waiting for you",
  APPROVED: "You approved",
  REJECTED: "You rejected",
  ERROR: "Problem",
  ALERT: "Alert",
  LINE: "Voucher line",
};
