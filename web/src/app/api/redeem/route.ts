import { NextResponse } from "next/server";
import { BaseError, createPublicClient, createWalletClient, formatEther, http, isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  aevumFork,
  aevumTestnet,
  decodeVoucher,
  isAnvilAccount,
  localAnvil,
  qagentVaultAbi,
  redeemArgs,
  VoucherFormatError,
} from "@aevum-kit/aevum";
import { networkByChainId } from "@/lib/env";
import { explain } from "@/lib/errors";

/**
 * Redeems a QAgent voucher and pays the gas, so a merchant needs no tQDAY.
 *
 * Safe to expose: QAgentVault.redeem() always pays the voucher's own merchant, so the worst a caller
 * can do is make this relayer submit a valid voucher early. Rails: only configured vaults, only
 * redeem(), simulated first (bad vouchers cost nothing), per-IP rate limit and a daily cap.
 * Limits live in memory; see the note in ../relay/route.ts.
 */
export const runtime = "nodejs";

const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);
const PER_IP_PER_MINUTE = 20;
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);

let cached: PrivateKeyAccount | null | undefined;
function relayer(chainId: number): PrivateKeyAccount | undefined {
  if (cached === undefined) {
    const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
    const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
    cached = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  }
  if (!cached) return undefined;
  if (isAnvilAccount(cached.address) && !LOCAL_CHAINS.has(chainId)) return undefined;
  return cached;
}

const hits = new Map<string, number[]>();
function limited(bucket: string, max: number) {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  return recent.length > max;
}
let day = "";
let sent = 0;

function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  return req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Who pays the gas, and how much is left: so the operator knows when to top it up. */
export async function GET() {
  const account = relayer(aevumTestnet.id);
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
  if (limited(clientIp(req), PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);
  let code: unknown;
  try {
    ({ code } = await req.json());
  } catch {
    return fail("Invalid JSON.");
  }
  if (typeof code !== "string" || code.length > 2000) return fail("Missing voucher code.");

  let voucher;
  try {
    voucher = decodeVoucher(code);
  } catch (e) {
    return fail(e instanceof VoucherFormatError ? e.message : "Unreadable voucher.");
  }
  const net = networkByChainId(voucher.chainId);
  if (!net?.vault || net.vault.toLowerCase() !== voucher.vault.toLowerCase()) return fail("This voucher isn't for this app's vault.");
  const account = relayer(net.chain.id);
  if (!account) return fail("Redeeming through the app isn't available right now. Redeem from your own wallet.", 503);

  const client = createPublicClient({ chain: net.chain, transport: http() });
  const wallet = createWalletClient({ account, chain: net.chain, transport: http() });
  try {
    const used = await client.readContract({
      address: net.vault,
      abi: qagentVaultAbi,
      functionName: "voucherUsed",
      args: [voucher.merchant, voucher.voucherId],
    });
    if (used) return NextResponse.json({ already: true });

    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      sent = 0;
    }
    if (sent >= DAILY_TX_LIMIT) return fail("The relayer reached its daily limit. Try tomorrow or use your own wallet.", 503);

    const call = { account, address: net.vault, abi: qagentVaultAbi, functionName: "redeem", args: redeemArgs(voucher) } as const;
    await client.simulateContract(call);
    const hash = await wallet.writeContract({ ...call, type: "legacy" });
    sent++;
    return NextResponse.json({ hash });
  } catch (e) {
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) return fail("The relayer is out of gas.", 503);
    return fail(explain(e));
  }
}
