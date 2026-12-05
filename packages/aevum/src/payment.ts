import { hashTypedData, recoverTypedDataAddress, type Address, type Hex, type LocalAccount } from "viem";
import { agentPaymentTypes, invoiceRefHash, payeeNameHash, voucherDomain } from "./qagent";

/**
 * Agent payments signed offline (QAgentVault.payBySig).
 *
 * An agent key signs "pay `amount` to `payee`" with no connection and no gas. Anyone (a relayer,
 * the owner, the payee) submits it later, inside its window. The vault recovers the signer, checks
 * it is still an agent, and runs every rule `pay` runs: pause switch, registered payee and name,
 * per-payment cap, daily caps, approval threshold. `ref` is the one-time nonce.
 */
export interface AgentPayment {
  chainId: number;
  vault: Address;
  payee: Address;
  /** payeeNameHash(name): must match the payee's registered name. */
  nameHash: Hex;
  amount: bigint;
  /** invoiceRefHash(ref): the vault settles each ref at most once. */
  ref: Hex;
  validAfter: number;
  validBefore: number;
  signature: Hex;
}

/** The signed fields, in the shape of `agentPaymentTypes` (and the vault's AgentPayment struct). */
export function agentPaymentMessage(p: Omit<AgentPayment, "chainId" | "vault" | "signature">) {
  return {
    payee: p.payee,
    nameHash: p.nameHash,
    amount: p.amount,
    ref: p.ref,
    validAfter: BigInt(p.validAfter),
    validBefore: BigInt(p.validBefore),
  };
}

/** Same domain as vouchers: { name: "QAgentVault", version: "1", chainId, verifyingContract: vault }. */
export function agentPaymentDigest(p: Omit<AgentPayment, "signature">): Hex {
  return hashTypedData({
    domain: voucherDomain(p.chainId, p.vault),
    types: agentPaymentTypes,
    primaryType: "AgentPayment",
    message: agentPaymentMessage(p),
  });
}

export async function signAgentPayment(
  agent: LocalAccount,
  args: {
    chainId: number;
    vault: Address;
    payee: Address;
    /** The payee's registered name (hashed here), or its hash. */
    payeeName: string | { hash: Hex };
    amount: bigint;
    /** The invoice reference (hashed here), or its hash. */
    ref: string | { hash: Hex };
    validBefore: number;
    validAfter?: number;
  },
): Promise<AgentPayment> {
  const base: Omit<AgentPayment, "signature"> = {
    chainId: args.chainId,
    vault: args.vault,
    payee: args.payee,
    nameHash: typeof args.payeeName === "string" ? payeeNameHash(args.payeeName) : args.payeeName.hash,
    amount: args.amount,
    ref: typeof args.ref === "string" ? invoiceRefHash(args.ref) : args.ref.hash,
    validAfter: args.validAfter ?? 0,
    validBefore: args.validBefore,
  };
  const signature = await agent.signTypedData({
    domain: voucherDomain(base.chainId, base.vault),
    types: agentPaymentTypes,
    primaryType: "AgentPayment",
    message: agentPaymentMessage(base),
  });
  return { ...base, signature };
}

/** The address that signed `p` (compare it with QAgentVault.isAgent before relaying). */
export function agentPaymentSigner(p: AgentPayment): Promise<Address> {
  return recoverTypedDataAddress({
    domain: voucherDomain(p.chainId, p.vault),
    types: agentPaymentTypes,
    primaryType: "AgentPayment",
    message: agentPaymentMessage(p),
    signature: p.signature,
  });
}

/** Arguments for QAgentVault.payBySig(). */
export function payBySigArgs(p: AgentPayment) {
  return [agentPaymentMessage(p), p.signature] as const;
}

/** Arguments for QAgentVault.payBySigBatch(). A payment that fails is skipped (SettlementRejected). */
export function payBySigBatchArgs(ps: readonly AgentPayment[]) {
  return [ps.map(agentPaymentMessage), ps.map((p) => p.signature)] as const;
}
