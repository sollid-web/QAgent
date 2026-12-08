import {
  decodeFunctionData,
  getAddress,
  keccak256,
  encodeAbiParameters,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { qagentVaultAbi } from "@aevum-kit/aevum";
import { innerVaultCall, userOpHash, type UserOpJson } from "./userop";

/** The only transaction shape the agent ever asks to have signed. */
export interface PayTx {
  chainId: number;
  to: Address;
  data: Hex;
  nonce: number;
  gas: string; // decimal strings so the request is plain JSON
  gasPrice: string;
}

export interface SignRequest {
  tx: PayTx;
  /** Fingerprint captured when the vault's check() approved this payment. */
  digest: Hex;
}

export interface SignerRules {
  chainId: number;
  vault: Address;
  maxGas: bigint;
  maxGasPrice: bigint;
}

/**
 * Fingerprint of an approved payment: chain, vault and exact calldata. The engine records it when
 * check() says yes; the signer re-derives it and refuses if anything changed in between.
 */
export function payDigest(chainId: number, vault: Address, data: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "bytes" }],
      [BigInt(chainId), vault, data],
    ),
  );
}

export class SignerRefused extends Error {}

/**
 * The only vault functions the agent key may call: paying invoices and managing voucher lines.
 * Never withdraw, setAgent, setPolicy, setPaused, approve or any other owner function (the vault
 * would refuse them anyway; the signer refuses first).
 */
export const SIGNABLE = new Set(["pay", "openLine", "extendLine", "closeLine"]);

/**
 * The signer's own rules, checked before it signs. Even if the daemon is fully compromised, its
 * signer will only ever produce vault.pay / openLine / extendLine / closeLine transactions on the
 * right chain with sane gas; the vault then applies its rules on-chain.
 */
export function checkSignRequest(req: SignRequest, rules: SignerRules): void {
  const { tx } = req;
  if (tx.chainId !== rules.chainId) throw new SignerRefused(`wrong chain ${tx.chainId}`);
  if (getAddress(tx.to) !== getAddress(rules.vault)) throw new SignerRefused("target is not the vault");
  let fn: string;
  try {
    fn = decodeFunctionData({ abi: qagentVaultAbi, data: tx.data }).functionName;
  } catch {
    throw new SignerRefused("calldata is not a vault call");
  }
  if (!SIGNABLE.has(fn)) throw new SignerRefused(`function ${fn} is not allowed`);
  if (BigInt(tx.gas) > rules.maxGas) throw new SignerRefused("gas limit too high");
  if (BigInt(tx.gasPrice) > rules.maxGasPrice) throw new SignerRefused("gas price too high");
  if (payDigest(tx.chainId, tx.to, tx.data) !== req.digest) throw new SignerRefused("digest mismatch");
}

export async function signPayTx(privateKey: Hex, req: SignRequest, rules: SignerRules): Promise<Hex> {
  checkSignRequest(req, rules);
  const account = privateKeyToAccount(privateKey);
  return account.signTransaction({
    type: "legacy",
    chainId: req.tx.chainId,
    to: req.tx.to,
    data: req.tx.data,
    nonce: req.tx.nonce,
    gas: BigInt(req.tx.gas),
    gasPrice: BigInt(req.tx.gasPrice),
    value: 0n,
  });
}

// ─── ERC-4337: session-key signatures for QAgentSessionAccount ───────────

export interface SignUserOpRequest {
  chainId: number;
  userOp: UserOpJson;
  /** Fingerprint of the inner vault.pay call, recorded when check() approved it. */
  digest: Hex;
}

export interface UserOpRules {
  chainId: number;
  vault: Address;
  /** The QAgentSessionAccount this signer's key is a session key for. */
  account: Address;
  /** Cap on callGasLimit + verificationGasLimit + preVerificationGas. */
  maxGas: bigint;
  maxGasPrice: bigint;
}

/**
 * What the session key will sign: a UserOperation from our account, through EntryPoint v0.7, whose
 * only effect is `execute(vault, 0, vault.pay(...))` with exactly the calldata the dry run approved.
 * Line management stays on the direct path: the account's session scope allows `pay` only.
 */
export function checkUserOpRequest(req: SignUserOpRequest, rules: UserOpRules): void {
  const op = req.userOp;
  if (req.chainId !== rules.chainId) throw new SignerRefused(`wrong chain ${req.chainId}`);
  if (getAddress(op.sender) !== getAddress(rules.account)) throw new SignerRefused("sender is not the agent's account");
  const inner = innerVaultCall(op.callData, rules.vault);
  if (!inner) throw new SignerRefused("call is not execute(vault, 0, …)");
  let fn: string;
  try {
    fn = decodeFunctionData({ abi: qagentVaultAbi, data: inner }).functionName;
  } catch {
    throw new SignerRefused("inner calldata is not a vault call");
  }
  if (fn !== "pay") throw new SignerRefused(`function ${fn} is not allowed for the session key`);
  const gas = BigInt(op.callGasLimit) + BigInt(op.verificationGasLimit) + BigInt(op.preVerificationGas);
  if (gas > rules.maxGas) throw new SignerRefused("gas limit too high");
  if (BigInt(op.maxFeePerGas) > rules.maxGasPrice) throw new SignerRefused("gas price too high");
  if (BigInt(op.maxPriorityFeePerGas) > BigInt(op.maxFeePerGas)) throw new SignerRefused("bad fees");
  if (payDigest(req.chainId, rules.vault, inner) !== req.digest) throw new SignerRefused("digest mismatch");
}

/** Signs the UserOperation hash the signer computes itself (EIP-191), as QAgentSessionAccount expects. */
export async function signUserOp(privateKey: Hex, req: SignUserOpRequest, rules: UserOpRules): Promise<Hex> {
  checkUserOpRequest(req, rules);
  return privateKeyToAccount(privateKey).signMessage({ message: { raw: userOpHash(req.userOp, req.chainId) } });
}

/** How the daemon gets a transaction signed. */
export interface Signer {
  address(): Promise<Address>;
  sign(req: SignRequest): Promise<Hex>;
  /** Only when the signer is configured with a session account (EXECUTION_MODE=userop). */
  signUserOp?(req: SignUserOpRequest): Promise<Hex>;
}

/** Talks to the separate signer Worker (src/signer-worker.ts). The daemon never sees the key. */
export function remoteSigner(url: string, token: string, fetchFn: typeof fetch = fetch): Signer {
  const call = async (path: string, body?: unknown) => {
    const res = await fetchFn(new URL(path, url), {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: { error?: string; address?: Address; signed?: Hex; signature?: Hex };
    try {
      json = JSON.parse(text);
    } catch {
      // e.g. a Cloudflare error page instead of the signer's JSON
      throw new SignerRefused(`signer unreachable (HTTP ${res.status}: ${text.slice(0, 60).trim()})`);
    }
    if (!res.ok) throw new SignerRefused(json.error ?? `signer HTTP ${res.status}`);
    return json;
  };
  return {
    address: async () => (await call("/address")).address!,
    sign: async (req) => (await call("/sign", req)).signed!,
    signUserOp: async (req) => (await call("/sign-userop", req)).signature!,
  };
}

/** In-process signer for local development and tests. Same rules as the remote one. */
export function localSigner(privateKey: Hex, rules: SignerRules, userOpRules?: UserOpRules): Signer {
  return {
    address: async () => privateKeyToAccount(privateKey).address,
    sign: (req) => signPayTx(privateKey, req, rules),
    signUserOp: userOpRules ? (req) => signUserOp(privateKey, req, userOpRules) : undefined,
  };
}
