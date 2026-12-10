import { NextResponse } from "next/server";
import { createPublicClient, createWalletClient, getAddress, http, isAddress, isHex, type Address, type Hex } from "viem";
import { agentPaymentSigner, payBySigArgs, payBySigBatchArgs, qagentVaultAbi, type AgentPayment } from "@aevum-kit/aevum";
import { networkByChainId } from "@/lib/env";
import { explain } from "@/lib/errors";
import {
  claimInFlight,
  countSent,
  fail,
  isUint,
  lacksGas,
  nowSeconds,
  overDailyLimit,
  readJson,
  relayerAccount,
  relayerOutOfGas,
  releaseInFlight,
  requestLimited,
} from "@/lib/relayer";

/**
 * Relays agent payments signed offline (QAgentVault.payBySig) and pays the gas.
 *
 *   POST { payment }    one → { hash, needsApproval } | { error }
 *   POST { payments }   up to 10 → { hash?, results: [{ ref, status, reason?, needsApproval? }] }
 *                       settled in one payBySigBatch transaction.
 *
 * A payment is { chainId, vault, payee, nameHash, amount, ref, validAfter, validBefore, signature }
 * with amount and the window as decimal strings (or numbers for the window).
 *
 * Safe to expose: a signed payment can only pay what an agent key signed, to a payee the owner
 * registered, inside the vault's caps. Before any gas is spent, each payment is checked here:
 *   this app's vault · its window · the signer is an agent now · the vault's own dry run
 *   (QAgentVault.check: not paused, registered payee and name, ref unused, caps, free balance).
 * Then rate limits, the daily cap, the relayer's gas, a simulation, and the send.
 * In a batch, check() sees each payment alone: if two together exceed today's cap, the vault skips
 * the second (SettlementRejected) rather than reverting the batch.
 */
export const runtime = "nodejs";

const PER_IP_PER_MINUTE = 10;
const MAX_BATCH = 10;
const MIN_TIME_LEFT_SECONDS = 60;

type Result = { ref: Hex | null; status: "submitted" | "refused"; reason?: string; needsApproval?: boolean };

const isBytes32 = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 66;
const toSeconds = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : isUint(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null;

/** A payment from JSON, or a reason it is malformed. */
function parsePayment(o: unknown): AgentPayment | string {
  if (!o || typeof o !== "object") return "Malformed payment.";
  const p = o as Record<string, unknown>;
  const validAfter = toSeconds(p.validAfter);
  const validBefore = toSeconds(p.validBefore);
  if (
    typeof p.chainId !== "number" ||
    !(typeof p.vault === "string" && isAddress(p.vault)) ||
    !(typeof p.payee === "string" && isAddress(p.payee)) ||
    !isBytes32(p.nameHash) ||
    !isBytes32(p.ref) ||
    !isUint(p.amount) ||
    validAfter === null ||
    validBefore === null ||
    !(typeof p.signature === "string" && isHex(p.signature) && p.signature.length === 2 + 65 * 2)
  ) {
    return "Malformed payment.";
  }
  return {
    chainId: p.chainId,
    vault: getAddress(p.vault),
    payee: getAddress(p.payee),
    nameHash: p.nameHash,
    amount: BigInt(p.amount),
    ref: p.ref,
    validAfter,
    validBefore,
    signature: p.signature,
  };
}

/** check()'s reasons, in words. */
const CHECK_REASONS: Record<string, string> = {
  paused: "The vault owner has paused agent payments.",
  "zero amount": "The amount must be more than zero.",
  "unknown payee": "That payee isn't registered on the vault, or was removed.",
  "payee name mismatch": "The payee's name doesn't match the name registered for that wallet.",
  "invoice already paid": "This invoice reference was already paid (or filed for approval).",
  "over per-payment cap": "This is over the vault's per-payment cap.",
  "over daily cap": "This would go over the vault's daily spending cap. Try again tomorrow.",
  "over payee daily cap": "This would go over this payee's daily cap. Try again tomorrow.",
  "insufficient free balance": "The vault doesn't have enough free tUSD8 for this payment.",
};

export async function POST(req: Request) {
  const limitedMsg = requestLimited(req, "pay-by-sig", PER_IP_PER_MINUTE);
  if (limitedMsg) return fail(limitedMsg, 429);
  const body = await readJson(req, 16 * 1024);
  if (body instanceof NextResponse) return body;

  const single = body.payment !== undefined;
  const raw: unknown[] = single ? [body.payment] : Array.isArray(body.payments) ? body.payments : [];
  if (raw.length === 0) return fail("Missing payment.");
  if (raw.length > MAX_BATCH) return fail(`At most ${MAX_BATCH} payments at a time.`);

  const results: Result[] = [];
  const parsed: { p: AgentPayment; i: number }[] = [];
  for (const o of raw) {
    const p = parsePayment(o);
    if (typeof p === "string") results.push({ ref: null, status: "refused", reason: p });
    else {
      results.push({ ref: p.ref, status: "refused" });
      parsed.push({ p, i: results.length - 1 });
    }
  }
  const refuse = (i: number, reason: string) => {
    results[i] = { ...results[i], status: "refused", reason };
  };
  const respond = (hash?: Hex) => {
    if (!single) return NextResponse.json({ hash, results }, { status: hash ? 200 : 400 });
    const r = results[0];
    if (r.status === "submitted") return NextResponse.json({ hash, needsApproval: r.needsApproval });
    return fail(r.reason ?? "This payment can't be relayed.");
  };
  if (parsed.length === 0) return respond();

  const net = networkByChainId(parsed[0].p.chainId);
  for (const { p, i } of parsed) {
    if (!net?.vault || p.chainId !== net.chain.id || p.vault !== getAddress(net.vault)) refuse(i, "This payment isn't for this app's vault.");
  }
  const account = net ? relayerAccount(net.chain.id) : undefined;
  if (!net?.vault || !account) {
    if (!account && net?.vault) return fail("Relaying isn't available right now. Submit it from your own wallet.", 503);
    return respond();
  }
  const vault = net.vault;

  // Windows, and duplicate refs within the request (offline).
  const now = nowSeconds();
  const refs = new Set<string>();
  for (const { p, i } of parsed) {
    if (results[i].reason) continue;
    if (now <= p.validAfter) refuse(i, "This payment isn't valid yet. Try again later.");
    else if (now >= p.validBefore) refuse(i, "This signed payment expired before it was relayed. The agent must sign it again.");
    else if (now >= p.validBefore - MIN_TIME_LEFT_SECONDS) refuse(i, "This payment expires in under a minute, too soon to settle safely.");
    else if (refs.has(p.ref.toLowerCase())) refuse(i, "The same invoice reference is in this request twice.");
    refs.add(p.ref.toLowerCase());
  }

  // Signer, then the vault's own dry run.
  const client = createPublicClient({ chain: net.chain, transport: http() });
  const locks: string[] = [];
  const toSend: AgentPayment[] = [];
  const sendIdx: number[] = [];
  for (const { p, i } of parsed) {
    if (results[i].reason) continue;
    let signer: Address;
    try {
      signer = await agentPaymentSigner(p);
    } catch {
      refuse(i, "Invalid signature.");
      continue;
    }
    try {
      const [isAgent, [ok, needsApproval, reason]] = await Promise.all([
        client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "isAgent", args: [signer] }),
        client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "check", args: [p.payee, p.nameHash, p.amount, p.ref] }),
      ]);
      if (!isAgent) {
        refuse(i, "This payment wasn't signed by one of the vault's agent keys (or it was changed after signing).");
        continue;
      }
      if (!ok) {
        refuse(i, CHECK_REASONS[reason] ?? reason);
        continue;
      }
      results[i] = { ...results[i], needsApproval };
    } catch (e) {
      return fail(`Couldn't read the vault: ${explain(e)}`, 502);
    }
    const key = `pay-by-sig:${net.chain.id}:${p.ref.toLowerCase()}`;
    if (!claimInFlight(key)) {
      refuse(i, "This payment is already being relayed.");
      continue;
    }
    locks.push(key);
    toSend.push(p);
    sendIdx.push(i);
  }
  if (toSend.length === 0) return respond();

  const release = () => releaseInFlight(locks);
  if (await overDailyLimit({ chainId: net.chain.id, address: account.address })) {
    release();
    return fail("The relayer reached its daily limit. Try tomorrow or submit from your own wallet.", 503);
  }
  const call =
    toSend.length === 1
      ? ({ account, address: vault, abi: qagentVaultAbi, functionName: "payBySig", args: payBySigArgs(toSend[0]) } as const)
      : ({ account, address: vault, abi: qagentVaultAbi, functionName: "payBySigBatch", args: payBySigBatchArgs(toSend) } as const);
  try {
    await client.simulateContract(call as never);
    const gas = await client.estimateContractGas(call as never);
    const noGas = await lacksGas(client, account, gas);
    if (noGas) {
      release();
      return fail(noGas, 503);
    }
    const wallet = createWalletClient({ account, chain: net.chain, transport: http() });
    const hash = await wallet.writeContract({ ...(call as object), gas: (gas * 12n) / 10n, type: "legacy" } as never);
    countSent(account.address);
    for (const i of sendIdx) results[i] = { ...results[i], status: "submitted" };
    return respond(hash);
  } catch (e) {
    release();
    if (relayerOutOfGas(e)) return fail("The relayer is out of gas.", 503);
    return fail(explain(e));
  }
}
