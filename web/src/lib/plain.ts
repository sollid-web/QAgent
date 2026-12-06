/** Technical messages from older agent versions (or libraries), in words an owner can act on. */
const FRIENDLY: [RegExp, string][] = [
  [/d1_error|sqlite|no such table|no such column/i, "The agent's records need a quick update after a new version. Payments are safe; whoever runs the agent should redeploy it."],
  [/took too long|timed? ?out|timeout/i, "The Aevum network was slow to answer. Nothing was lost; the agent tries again within a minute."],
  [/fetch failed|econnrefused|enotfound|network error|bad gateway/i, "The agent couldn't reach the Aevum network just now. It tries again within a minute."],
  [/insufficient funds|gas required exceeds/i, "The agent's wallet is out of tQDAY for network fees. Top it up from the faucet."],
  [/nonce too low|replacement transaction underpriced/i, "Two of the agent's transactions crossed. It sorts this out by itself."],
];
const TITLES: Record<string, string> = {
  "Line manager failed": "Couldn't update the voucher lines",
  "Tick failed": "The agent's check didn't finish",
};

/** One agent log title, in words. */
export function plainTitle(t: string): string {
  if (TITLES[t]) return TITLES[t];
  const sent = /^Could not send (.+)$/.exec(t);
  return sent ? `Couldn't send ${sent[1]} yet` : t;
}

/** Shorten long hex (addresses, hashes) inside text, so it reads on a phone; replace known technical errors. */
export function plainText(s: string): string {
  for (const [re, words] of FRIENDLY) if (re.test(s)) return words;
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
