/**
 * The agent's own problems, said the way an owner can act on. The library's full message still
 * goes to the Worker logs (console.error) for whoever runs the agent; the activity log gets this.
 */
export function humanError(e: unknown): string {
  const raw = e instanceof Error ? `${e.message} ${String((e as { cause?: unknown }).cause ?? "")}` : String(e);
  const m = raw.toLowerCase();
  if (/d1_error|sqlite|no such table|no such column/.test(m))
    return "The agent's records need a quick update after a new version. Payments are safe; whoever runs the agent should redeploy it (it fixes itself on the next start).";
  if (/took too long|timed? ?out|timeout|etimedout|aborted/.test(m))
    return "The Aevum network was slow to answer. Nothing was lost; the agent tries again within a minute.";
  if (/fetch failed|econnrefused|enotfound|network error|socket|503|502|bad gateway/.test(m))
    return "The agent couldn't reach the Aevum network just now. It tries again within a minute.";
  if (/insufficient funds|gas required exceeds|intrinsic gas/.test(m))
    return "The agent's wallet is out of tQDAY for network fees. Top it up from the faucet; payments resume by themselves.";
  if (/nonce too low|replacement transaction underpriced|already known/.test(m))
    return "Two of the agent's transactions crossed. It sorts this out by itself on the next run.";
  if (/signer|unauthori[sz]ed|forbidden|401|403/.test(m))
    return "The agent's signer refused or couldn't be reached. Check that the signer is deployed and its token matches.";
  if (/rate limit|429|too many requests/.test(m))
    return "A service the agent uses is busy (rate limit). It tries again shortly.";
  const first = raw.split(/\n|\s(?:URL:|Request body:|Raw Call Arguments:|Contract Call:|Docs:|Details:|Version:)/)[0].trim();
  return first.length > 160 ? `${first.slice(0, 157)}…` : first || "Something went wrong; the agent tries again within a minute.";
}
