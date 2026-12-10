import { NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  isAddress,
  isHex,
  parseSignature,
  parseUnits,
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";
import { checkoutAbi, checkoutTypedData, eip3009Abi, erc20Abi, links, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";
import { priceOf } from "@/lib/order";
import {
  claimInFlight,
  countSent,
  fail,
  isDev,
  isUint,
  lacksGas,
  nowSeconds,
  overDailyLimit,
  rateLimited,
  readJson,
  relayerAccount,
  relayerOutOfGas,
  releaseInFlight,
  requestLimited,
} from "@/lib/relayer";

/**
 * The relayer behind "Gasless" checkout. The buyer only signs; this route submits
 * Checkout.payWithAuthorization and pays the gas from RELAYER_PRIVATE_KEY.
 *
 * Anyone on the internet can call this route, and every transaction it sends costs YOUR gas.
 * The rails, in the order they run (cheap checks first, nothing is sent until all pass):
 *  1. Rate limits per IP (and across all relayer routes), and a body size limit.
 *  2. Only YOUR Checkout, only payWithAuthorization. It never forwards arbitrary calls.
 *  3. Only the price your app set for that order (priceOf). Dust payments to burn gas are refused.
 *  4. The signature window: already valid, not about to expire, at most an hour long.
 *  5. Per-payer limit, and the order isn't already paid or being submitted.
 *  6. The signature recovers to `from` (checked here, offline: a forged one costs one RPC read).
 *  7. `from` holds enough tUSD8, and its authorization hasn't been used.
 *  8. The relayer's daily cap and its own tQDAY balance.
 *  9. Simulated, then sent.
 * See web/src/lib/relayer.ts for where the limits live.
 */
export const runtime = "nodejs";

const MAX_WINDOW_SECONDS = 3600;
/** Leave this long for the transaction to land before the signature expires. */
const MIN_TIME_LEFT_SECONDS = 30;
const PER_IP_PER_MINUTE = 10;
const PER_PAYER_PER_MINUTE = 3;

/** The configured network a request is for. No chainId means the default network. */
function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

/** Checkout.token() per checkout: it is immutable, so read it once. */
const tokenOf = new Map<string, Address>();

/** GET /api/relay?chainId=… tells the app whether gasless mode is available on that network. */
export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? relayerAccount(net.chain.id) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.checkout), relayer: account?.address ?? null });
}

export async function POST(req: Request) {
  const limitedMsg = requestLimited(req, "relay", PER_IP_PER_MINUTE);
  if (limitedMsg) return fail(limitedMsg, 429);
  const body = await readJson(req, 4096);
  if (body instanceof NextResponse) return body;

  // Only networks the app is configured for, and only their Checkout.
  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't enabled in the app. Switch to Aevum Testnet and try again.");
  const account = relayerAccount(net.chain.id);
  const checkoutAddress = net.checkout;
  if (!account || !checkoutAddress) {
    // Which settings are missing is useful while you build, and nobody else's business once deployed.
    return fail(
      isDev
        ? `Gasless mode is off on ${net.label}. Set RELAYER_PRIVATE_KEY (not an anvil key, except on local chains) and NEXT_PUBLIC_CHECKOUT_${net.key.toUpperCase()} in web/.env.local.`
        : "Gasless mode isn't available right now. Use Standard mode.",
      503,
    );
  }

  const { orderId, from: rawFrom, amount, validAfter, validBefore, signature } = body;
  if (
    !(typeof orderId === "string" && isHex(orderId) && orderId.length === 66) ||
    !(typeof rawFrom === "string" && isAddress(rawFrom)) ||
    !isUint(amount) || !isUint(validAfter) || !isUint(validBefore) ||
    !(typeof signature === "string" && isHex(signature) && signature.length <= 2 + 65 * 2)
  ) {
    return fail("The payment request was incomplete. Refresh the page and pay again.");
  }
  const from = getAddress(rawFrom);
  const value = BigInt(amount);
  if (value !== parseUnits(priceOf(orderId), TUSD8_DECIMALS)) return fail("The amount doesn't match this order's price. Refresh the page and pay again.");

  // tUSD8 accepts it only while validAfter < block.timestamp < validBefore.
  const now = BigInt(nowSeconds());
  if (BigInt(validAfter) >= now) return fail("This signature isn't valid yet. Check your device's clock and sign again.");
  if (BigInt(validBefore) <= now + BigInt(MIN_TIME_LEFT_SECONDS)) return fail("Your signature expired before it reached the relayer. Nothing was charged. Sign again.");
  if (BigInt(validBefore) > now + BigInt(MAX_WINDOW_SECONDS)) return fail("The signature is valid for too long (max 1 hour). Refresh the page and sign again.");
  if (rateLimited(`relay:payer:${from.toLowerCase()}`, PER_PAYER_PER_MINUTE)) return fail("Too many payments from this wallet. Wait a minute, then try again.", 429);

  let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
  try {
    ({ v, r, s, yParity } = parseSignature(signature));
  } catch {
    return fail("The signature doesn't match this payment. Nothing was charged. Sign again from the same wallet.");
  }
  const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });

  const flightKey = `relay:${net.chain.id}:${orderId.toLowerCase()}`;
  if (!claimInFlight(flightKey)) return fail("This order is already being paid. Wait a few seconds; the receipt appears when it settles.", 409);
  const refuse = (error: string, status = 400) => {
    releaseInFlight(flightKey);
    return fail(error, status);
  };
  try {
    const cacheKey = `${net.chain.id}:${checkoutAddress}`;
    const [paid, nonce, token] = await Promise.all([
      client.readContract({ address: checkoutAddress, abi: checkoutAbi, functionName: "isPaid", args: [orderId] }),
      client.readContract({ address: checkoutAddress, abi: checkoutAbi, functionName: "authorizationNonce", args: [orderId] }),
      tokenOf.get(cacheKey) ?? client.readContract({ address: checkoutAddress, abi: checkoutAbi, functionName: "token" }),
    ]);
    tokenOf.set(cacheKey, token);
    if (paid) return refuse("This order is already paid. Start a new order.", 409);

    // The exact message tUSD8 will check: ReceiveWithAuthorization to the Checkout, with the order's nonce.
    let signer: Address;
    try {
      signer = await recoverTypedDataAddress({
        ...checkoutTypedData(net.chain.id, token, {
          from,
          to: checkoutAddress,
          value,
          validAfter: BigInt(validAfter),
          validBefore: BigInt(validBefore),
          nonce,
        }),
        signature,
      });
    } catch {
      return refuse("Invalid signature.");
    }
    if (signer !== from) return refuse("The signature doesn't match this order or amount. Sign again.");

    const [balance, used] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [from] }),
      client.readContract({ address: token, abi: eip3009Abi, functionName: "authorizationState", args: [from, nonce] }),
    ]);
    if (balance < value) return refuse(`Not enough tUSD8 in your wallet for this order. Get test tUSD8 from ${links.faucetWeb}`);
    if (used) return refuse("This signature was already used. Sign again.", 409);

    if (await overDailyLimit({ chainId: net.chain.id, address: account.address })) return refuse("The relayer reached its daily limit. Use Standard mode.", 503);

    const call = {
      account,
      address: checkoutAddress,
      abi: checkoutAbi,
      functionName: "payWithAuthorization",
      args: [orderId, from, value, BigInt(validAfter), BigInt(validBefore), vNum, r, s],
    } as const;
    await client.simulateContract(call);
    const gas = await client.estimateContractGas(call);
    const noGas = await lacksGas(client, account, gas);
    if (noGas) return refuse("The relayer is out of gas. Use Standard mode for now.", 503);

    const hash = await wallet.writeContract({ ...call, gas: (gas * 12n) / 10n, type: "legacy" });
    countSent(account.address);
    return NextResponse.json({ hash });
  } catch (e) {
    if (relayerOutOfGas(e)) {
      console.error("[relay] relayer is out of gas", account.address);
      return refuse("The relayer is out of gas. Use Standard mode for now.", 503);
    }
    return refuse(explain(e));
  }
}
