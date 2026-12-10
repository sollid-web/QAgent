import { NextResponse } from "next/server";
import { createPublicClient, createWalletClient, formatEther, formatUnits, getAddress, http, type Address, type Hex } from "viem";
import { zeroAddress } from "viem";
import {
  aevumTestnet,
  decodeVoucher,
  qagentVaultAbi,
  redeemArgs,
  redeemBatchArgs,
  TUSD8_DECIMALS,
  verifyPasskeyVoucher,
  voucherSigner,
  VoucherFormatError,
  type Voucher,
} from "@aevum-kit/aevum";
import { networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";
import {
  claimInFlight,
  countSent,
  fail,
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
 * Redeems QAgent vouchers and pays the gas, so a merchant needs no tQDAY.
 *
 *   POST { code }     one voucher → { hash } | { already: true } | { error }
 *   POST { codes }    a queue (up to 20) → { hash?, results: [{ voucherId, status, reason? }] }
 *                     settled in one QAgentVault.redeemBatch transaction.
 *
 * Safe to expose: the vault always pays a voucher's own merchant, so the worst a caller can do is
 * make this relayer submit a valid voucher early. Every voucher is checked here first, against the
 * live line, so the relayer never pays gas for one the vault would refuse:
 *   format · this app's vault · its validity window · the line is open, the same line, not ended ·
 *   signed by the line's rider (key or passkey) · not redeemed yet · fits in what is left.
 * Then rate limits, the daily cap, the relayer's own gas, a simulation, and only then the send.
 * Limits live in memory; see web/src/lib/relayer.ts.
 */
export const runtime = "nodejs";

const PER_IP_PER_MINUTE = 20;
const MAX_BATCH = 20;
/** Leave this long for the transaction to land before a voucher's window closes. */
const MIN_TIME_LEFT_SECONDS = 60;

type Result = { voucherId: Hex | null; merchant?: Address; amount?: string; status: "submitted" | "already" | "refused"; reason?: string };

/** Who pays the gas, and how much is left: so the operator knows when to top it up. */
export async function GET() {
  const account = relayerAccount(aevumTestnet.id);
  if (!account) return NextResponse.json({ configured: false });
  try {
    const client = createPublicClient({ chain: aevumTestnet, transport: http() });
    const wei = await client.getBalance({ address: account.address });
    return NextResponse.json({ configured: true, address: account.address, gas: `${formatEther(wei)} tQDAY`, low: wei < 10n ** 16n });
  } catch {
    return NextResponse.json({ configured: true, address: account.address, gas: "unknown (RPC unreachable)" });
  }
}

export async function POST(req: Request) {
  const limitedMsg = requestLimited(req, "redeem", PER_IP_PER_MINUTE);
  if (limitedMsg) return fail(limitedMsg, 429);
  const body = await readJson(req);
  if (body instanceof NextResponse) return body;

  const single = typeof body.code === "string";
  const codes: unknown[] = single ? [body.code] : Array.isArray(body.codes) ? body.codes : [];
  if (codes.length === 0) return fail("No voucher code was sent. Scan or paste the voucher again.");
  if (codes.length > MAX_BATCH) return fail(`At most ${MAX_BATCH} vouchers at a time. The app sends them in groups; refresh and tap Redeem again.`);

  // 1. Decode, offline.
  const results: Result[] = [];
  const decoded: { v: Voucher; i: number }[] = [];
  for (const code of codes) {
    const i = results.length;
    if (typeof code !== "string" || code.length > 2000) {
      results.push({ voucherId: null, status: "refused", reason: "This voucher code is empty. Scan or paste it again." });
      continue;
    }
    try {
      const v = decodeVoucher(code);
      results.push({ voucherId: v.voucherId, merchant: v.merchant, amount: v.amount.toString(), status: "refused" });
      decoded.push({ v, i });
    } catch (e) {
      results.push({ voucherId: null, status: "refused", reason: e instanceof VoucherFormatError ? e.message : "Couldn't read this voucher. Scan or paste it again." });
    }
  }
  const respond = (hash?: Hex) => {
    if (!single) return NextResponse.json({ hash, results }, { status: hash || results.some((r) => r.status === "already") ? 200 : 400 });
    const r = results[0];
    if (r.status === "already") return NextResponse.json({ already: true });
    if (r.status === "submitted") return NextResponse.json({ hash });
    return fail(r.reason ?? "This voucher can't be redeemed.");
  };
  const refuse = (i: number, reason: string) => {
    results[i] = { ...results[i], status: "refused", reason };
  };
  if (decoded.length === 0) return respond();

  // One network and one vault per request.
  const net: Network | undefined = networkByChainId(decoded[0].v.chainId);
  for (const { v, i } of decoded) {
    if (!net?.vault || v.chainId !== net.chain.id || v.vault.toLowerCase() !== net.vault.toLowerCase()) refuse(i, "This voucher was made for a different vault or network. Don't accept it; ask the rider to pay from this app.");
  }
  const account = net ? relayerAccount(net.chain.id) : undefined;
  if (!net?.vault || !account) {
    if (!account && net?.vault) return fail("Redeeming through the app isn't available right now. Redeem from your own wallet.", 503);
    return respond();
  }
  const vault = net.vault;

  // 2. Each voucher's own window, offline.
  const now = nowSeconds();
  let candidates = decoded.filter(({ i }) => results[i].reason === undefined);
  for (const { v, i } of candidates) {
    if (v.amount <= 0n) refuse(i, "This voucher is for 0 tUSD8. Ask the rider for a new one with the right amount.");
    else if (now <= v.validAfter) refuse(i, "This voucher isn't valid yet. Try again later.");
    else if (now >= v.validBefore) refuse(i, "This voucher expired before it was redeemed. Ask the rider for a new one.");
    else if (now >= v.validBefore - MIN_TIME_LEFT_SECONDS) refuse(i, "This voucher expires in under a minute, too soon to settle safely. Ask the rider for a new one.");
  }

  // 3. Against the live line.
  const client = createPublicClient({ chain: net.chain, transport: http() });
  candidates = candidates.filter(({ i }) => results[i].reason === undefined);
  const merchants = [...new Set(candidates.map(({ v }) => getAddress(v.merchant)))];
  let lines: Map<Address, { issuer: Address; expiresAt: bigint; limit: bigint; redeemed: bigint; id: bigint; passkey?: { x: Hex; y: Hex } }>;
  let used: boolean[];
  try {
    lines = new Map(
      await Promise.all(
        merchants.map(async (m) => {
          const [issuer, expiresAt, limit, redeemed, id] = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "lines", args: [m] });
          const [x, y] = await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "passkeys", args: [issuer] });
          const passkey = BigInt(x) !== 0n ? { x, y } : undefined;
          return [m, { issuer, expiresAt, limit, redeemed, id, passkey }] as const;
        }),
      ),
    );
    used = await Promise.all(
      candidates.map(({ v }) => client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "voucherUsed", args: [v.merchant, v.voucherId] })),
    );
  } catch (e) {
    return fail(`Couldn't check the vault just now: ${explain(e)} Your vouchers stay queued.`, 502);
  }

  const seen = new Set<string>();
  const pendingOnLine = new Map<Address, bigint>();
  const locks: string[] = [];
  const toSend: Voucher[] = [];
  const sendIdx: number[] = [];
  for (const [k, { v, i }] of candidates.entries()) {
    const m = getAddress(v.merchant);
    const line = lines.get(m)!;
    const key = `redeem:${net.chain.id}:${m}:${v.voucherId.toLowerCase()}`;
    if (used[k]) {
      results[i] = { ...results[i], status: "already" };
      continue;
    }
    if (seen.has(key)) {
      refuse(i, "The same voucher was scanned twice. The copy was skipped; nothing to do.");
      continue;
    }
    seen.add(key);
    if (line.limit === 0n) {
      refuse(i, "This merchant has no open line. Ask the business owner to open one on Rules.");
      continue;
    }
    if (BigInt(v.lineId) !== line.id) {
      refuse(i, "This voucher is for an older or newer credit line, so it can't be redeemed on this one. Ask the rider to sign a new one.");
      continue;
    }
    if (BigInt(now) > line.expiresAt) {
      refuse(i, "This line has ended, so vouchers on it can no longer be redeemed. Ask the business owner to open a new line.");
      continue;
    }
    let signedByRider = false;
    if (line.passkey) signedByRider = verifyPasskeyVoucher(v, line.passkey, process.env.WEBAUTHN_ORIGIN ?? "https://qagent-testnet.vercel.app");
    else {
      try {
        signedByRider = (await voucherSigner(v)) === getAddress(line.issuer);
      } catch {
        signedByRider = false;
      }
    }
    if (!signedByRider) {
      refuse(i, "This voucher wasn't signed by the rider for this line. Don't accept it; ask the rider to pay from the phone the line was opened for.");
      continue;
    }
    const pending = pendingOnLine.get(m) ?? 0n;
    if (line.redeemed + pending + v.amount > line.limit) {
      refuse(i, `Not enough left on the line: ${formatUnits(line.limit - line.redeemed - pending, TUSD8_DECIMALS)} tUSD8 available.`);
      continue;
    }
    if (!claimInFlight(key)) {
      refuse(i, "This voucher is already being redeemed. Nothing to do; it settles in a moment.");
      continue;
    }
    locks.push(key);
    pendingOnLine.set(m, pending + v.amount);
    toSend.push(v);
    sendIdx.push(i);
  }
  if (toSend.length === 0) return respond();

  // 4. Daily cap, simulation, the relayer's gas, then send.
  const release = () => releaseInFlight(locks);
  if (await overDailyLimit({ chainId: net.chain.id, address: account.address })) {
    release();
    return fail("The payment service reached its daily limit. Your vouchers stay queued; try tomorrow or redeem from your own wallet.", 503);
  }
  const call =
    toSend.length === 1
      ? ({ account, address: vault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(toSend[0]) } as const)
      : ({ account, address: vault, abi: qagentVaultAbi, functionName: "redeemBatch", args: redeemBatchArgs(toSend) } as const);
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
    // The locks stay until they time out: the transaction is on its way.
    return respond(hash);
  } catch (e) {
    release();
    if (relayerOutOfGas(e)) return fail("The payment service is out of gas, so it can't redeem right now. Your vouchers stay queued; tell the business owner, or redeem from your own wallet.", 503);
    if (await outdatedVault(client, vault)) return fail(OUTDATED, 503);
    return fail(explain(e));
  }
}

const OUTDATED =
  "The vault on this network is an older version that can't settle this kind of voucher. Your vouchers are safe and stay queued; they redeem once the business owner upgrades the vault.";

/** A vault deployed before batch settlement and voucher time windows (Dec 5) has no issuerRevoked(). */
async function outdatedVault(client: { readContract: (a: never) => Promise<unknown> }, vault: Address): Promise<boolean> {
  try {
    await client.readContract({ address: vault, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [zeroAddress] } as never);
    return false;
  } catch (e) {
    return /revert|returned no data/i.test(String((e as Error).message));
  }
}
