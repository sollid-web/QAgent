// Optional ERC-4337 path: the agent pays through QAgentSessionAccount (contracts/src) via QDay's
// bundler, signing each UserOperation with a session key the account scopes to vault.pay(...).
// The direct EOA path (engine.ts) stays the default; this runs only with EXECUTION_MODE=userop.

import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  entryPoint07Abi,
  entryPoint07Address,
  formatUserOperationRequest,
  getUserOperationHash,
  type UserOperation,
} from "viem/account-abstraction";

export const ENTRY_POINT_07: Address = entryPoint07Address;
export const DEFAULT_BUNDLER_URL = "https://bundler.qday.info";

export const sessionAccountAbi = parseAbi([
  "function execute(address target, uint256 value, bytes data) returns (bytes)",
  "function sessionKey() view returns (address)",
  "function validUntil() view returns (uint48)",
  "function maxPerPayment() view returns (uint128)",
  "function vault() view returns (address)",
  "function owner() view returns (address)",
  "function inScope(bytes callData) view returns (bool)",
  "function revokeSession()",
]);

/** The UserOperation shape the daemon sends to the signer: plain JSON, numbers as decimal strings. */
export interface UserOpJson {
  sender: Address;
  nonce: string;
  callData: Hex;
  callGasLimit: string;
  verificationGasLimit: string;
  preVerificationGas: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  signature: Hex;
}

export const toUserOp = (o: UserOpJson): UserOperation<"0.7"> => ({
  sender: o.sender,
  nonce: BigInt(o.nonce),
  callData: o.callData,
  callGasLimit: BigInt(o.callGasLimit),
  verificationGasLimit: BigInt(o.verificationGasLimit),
  preVerificationGas: BigInt(o.preVerificationGas),
  maxFeePerGas: BigInt(o.maxFeePerGas),
  maxPriorityFeePerGas: BigInt(o.maxPriorityFeePerGas),
  signature: o.signature,
});

const toJson = (u: UserOperation<"0.7">): UserOpJson => ({
  sender: u.sender,
  nonce: u.nonce.toString(),
  callData: u.callData,
  callGasLimit: u.callGasLimit.toString(),
  verificationGasLimit: u.verificationGasLimit.toString(),
  preVerificationGas: u.preVerificationGas.toString(),
  maxFeePerGas: u.maxFeePerGas.toString(),
  maxPriorityFeePerGas: u.maxPriorityFeePerGas.toString(),
  signature: u.signature,
});

export function userOpHash(op: UserOpJson, chainId: number): Hex {
  return getUserOperationHash({ chainId, entryPointAddress: ENTRY_POINT_07, entryPointVersion: "0.7", userOperation: toUserOp(op) });
}

/** `execute(vault, 0, inner)`: the only call the session key may make the account do. */
export function executeCallData(vault: Address, inner: Hex): Hex {
  return encodeFunctionData({ abi: sessionAccountAbi, functionName: "execute", args: [vault, 0n, inner] });
}

/** The vault call wrapped in an account's `execute`, or null if callData isn't `execute(vault, 0, …)`. */
export function innerVaultCall(callData: Hex, vault: Address): Hex | null {
  try {
    const d = decodeFunctionData({ abi: sessionAccountAbi, data: callData });
    if (d.functionName !== "execute") return null;
    const [target, value, inner] = d.args as [Address, bigint, Hex];
    return getAddress(target) === getAddress(vault) && value === 0n ? inner : null;
  } catch {
    return null;
  }
}

// A well-formed but invalid signature, for gas estimation only (the account returns SIG_FAILED, which
// estimation ignores; it must still be 65 bytes so ECDSA recovery costs what it will for real).
const DUMMY_SIG = `0x${"ff".repeat(32)}${"7f".repeat(32)}1c` as Hex;

async function rpc<T>(url: string, method: string, params: unknown[], fetchFn: typeof fetch = fetch): Promise<T> {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }, (_, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v)),
  });
  const json = (await res.json().catch(() => ({}))) as { result?: T; error?: { message?: string; data?: unknown } };
  if (json.error || json.result === undefined) {
    throw new Error(`bundler ${method}: ${json.error?.message ?? `HTTP ${res.status}`}`);
  }
  return json.result;
}

export type UserOpGas = { callGasLimit: bigint; verificationGasLimit: bigint; preVerificationGas: bigint };

/**
 * Build an unsigned UserOperation for `execute(vault, 0, inner)`, with gas from the bundler.
 * `gas` skips the estimate: the bundler's estimate runs the call, so a call the vault will refuse
 * can only reach the chain (and revert there, on the record) with limits given up front.
 */
export async function prepareUserOp(
  client: PublicClient,
  args: { account: Address; vault: Address; inner: Hex; bundlerUrl: string; fetchFn?: typeof fetch; gas?: UserOpGas },
): Promise<UserOpJson> {
  const callData = executeCallData(args.vault, args.inner);
  const [nonce, block, priority] = await Promise.all([
    client.readContract({ address: ENTRY_POINT_07, abi: entryPoint07Abi, functionName: "getNonce", args: [args.account, 0n] }),
    client.getBlock(),
    rpc<Hex>(args.bundlerUrl, "rundler_maxPriorityFeePerGas", [], args.fetchFn).then(BigInt),
  ]);
  const maxPriorityFeePerGas = (priority * 11n) / 10n;
  const maxFeePerGas = maxPriorityFeePerGas + 2n * (block.baseFeePerGas ?? 0n);
  const draft: UserOperation<"0.7"> = {
    sender: args.account,
    nonce,
    callData,
    callGasLimit: 0n,
    verificationGasLimit: 0n,
    preVerificationGas: 0n,
    maxFeePerGas,
    maxPriorityFeePerGas,
    signature: DUMMY_SIG,
  };
  if (args.gas) return toJson({ ...draft, ...args.gas, signature: "0x" });
  const est = await rpc<{ callGasLimit: Hex; verificationGasLimit: Hex; preVerificationGas: Hex }>(
    args.bundlerUrl,
    "eth_estimateUserOperationGas",
    [formatUserOperationRequest(draft), ENTRY_POINT_07],
    args.fetchFn,
  );
  // Headroom: the real signature and a busier block can cost a little more than the estimate.
  return toJson({
    ...draft,
    callGasLimit: (BigInt(est.callGasLimit) * 12n) / 10n,
    verificationGasLimit: (BigInt(est.verificationGasLimit) * 12n) / 10n,
    preVerificationGas: (BigInt(est.preVerificationGas) * 11n) / 10n,
    signature: "0x",
  });
}

export async function sendUserOp(bundlerUrl: string, op: UserOpJson, fetchFn?: typeof fetch): Promise<Hex> {
  return rpc<Hex>(bundlerUrl, "eth_sendUserOperation", [formatUserOperationRequest(toUserOp(op)), ENTRY_POINT_07], fetchFn);
}

export interface UserOpOutcome {
  success: boolean;
  transactionHash: Hex;
  reason?: string;
}

/** Wait for the bundler to include the operation; returns the bundle transaction it landed in. */
export async function waitUserOp(
  bundlerUrl: string,
  hash: Hex,
  opts: { timeoutMs?: number; pollMs?: number; fetchFn?: typeof fetch } = {},
): Promise<UserOpOutcome> {
  const until = Date.now() + (opts.timeoutMs ?? 60_000);
  while (Date.now() < until) {
    const r = await rpc<{ success: boolean; reason?: Hex; receipt: { transactionHash: Hex } } | null>(
      bundlerUrl,
      "eth_getUserOperationReceipt",
      [hash],
      opts.fetchFn,
    ).catch((e: Error) => {
      // Some bundlers answer "not found" as an error rather than null while the op is pending.
      if (/not found/i.test(e.message)) return null;
      throw e;
    });
    if (r) return { success: r.success, transactionHash: r.receipt.transactionHash, reason: r.reason };
    await new Promise((res) => setTimeout(res, opts.pollMs ?? 2_000));
  }
  throw new Error(`UserOperation ${hash} not included within ${(opts.timeoutMs ?? 60_000) / 1000}s`);
}
