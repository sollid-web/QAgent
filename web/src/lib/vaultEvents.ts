import { qagentVaultAbi } from "@aevum-kit/aevum";
import { decodeEventLog, type Address, type Hex } from "viem";
import { short } from "@/lib/order";
import { fmt } from "@/lib/qagent";

/** One vault event, in words. */
export interface Item {
  key: string;
  block: bigint;
  time?: number;
  tx: Hex;
  kind: "pay" | "voucher" | "line" | "owner" | "safety";
  text: string;
}

export type Raw = { topics: Hex[]; data: Hex; blockNumber: bigint; time?: number; tx: Hex; index: number };

/** Turn a QAgentVault log into a sentence. `agentish` names who acted (owner or agent). */
export function describeVaultLog(r: Raw, agentish: (a: Address) => string): Item | null {
  let ev;
  try {
    ev = decodeEventLog({ abi: qagentVaultAbi, topics: r.topics as [Hex, ...Hex[]], data: r.data });
  } catch {
    return null;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const a = ev.args as any;
  const base = { key: `${r.tx}-${r.index}`, block: r.blockNumber, time: r.time, tx: r.tx };
  switch (ev.eventName) {
    case "Paid":
      return { ...base, kind: "pay", text: `${agentish(a.by)} paid ${fmt(a.amount)} tUSD8 to ${short(a.payee)}` };
    case "ApprovalRequested":
      return { ...base, kind: "safety", text: `Payment of ${fmt(a.amount)} tUSD8 to ${short(a.payee)} is waiting for the owner (request #${a.id})` };
    case "RequestApproved":
      return { ...base, kind: "pay", text: `Owner approved request #${a.id}` };
    case "RequestRejected":
      return { ...base, kind: "safety", text: `Owner rejected request #${a.id}` };
    case "PausedSet":
      return { ...base, kind: "safety", text: a.paused ? "Owner paused agent payments" : "Owner resumed agent payments" };
    case "VoucherRedeemed":
      return { ...base, kind: "voucher", text: `${short(a.merchant)} redeemed an offline voucher: ${fmt(a.amount)} tUSD8 from line #${a.lineId}` };
    case "LineOpened":
      return { ...base, kind: "line", text: `${agentish(a.by)} set aside ${fmt(a.limit)} tUSD8 for ${short(a.merchant)} (line #${a.lineId})` };
    case "LineExtended":
      return { ...base, kind: "line", text: `${agentish(a.by)} topped up line #${a.lineId} to ${fmt(a.limit)} tUSD8` };
    case "LineClosed":
      return { ...base, kind: "line", text: `Line #${a.lineId} ended; ${fmt(a.released)} tUSD8 back in the vault` };
    case "PasskeyRegistered":
      return { ...base, kind: "voucher", text: `A rider's passkey was registered (${short(a.issuer)})` };
    case "PayeeSet":
      return { ...base, kind: "owner", text: `Owner ${a.active ? "registered" : "removed"} payee ${short(a.payee)}` };
    case "MerchantSet":
      return { ...base, kind: "owner", text: `Owner ${a.allowed ? "approved" : "removed"} merchant ${short(a.merchant)}` };
    case "IssuerSet":
      return { ...base, kind: "owner", text: `Owner ${a.allowed ? "approved" : "removed"} rider key ${short(a.issuer)}` };
    case "AgentSet":
      return { ...base, kind: "owner", text: `Owner ${a.allowed ? "allowed" : "removed"} agent ${short(a.agent)}` };
    case "PolicySet":
      return { ...base, kind: "owner", text: `Owner set limits: ${fmt(a.maxPerPayment)} per payment, ${fmt(a.dailyCap)} a day, approval above ${fmt(a.approvalThreshold)}` };
    case "LinePolicySet":
      return { ...base, kind: "owner", text: `Owner set the agent's line limits: ${fmt(a.maxPerLine)} per line, ${fmt(a.maxAgentReserved)} in total` };
    case "Deposited":
      return { ...base, kind: "owner", text: `${fmt(a.amount)} tUSD8 deposited` };
    case "Withdrawn":
      return { ...base, kind: "owner", text: `Owner withdrew ${fmt(a.amount)} tUSD8` };
    case "OwnerProposed":
    case "OwnerChanged":
      return { ...base, kind: "safety", text: ev.eventName === "OwnerProposed" ? `New owner proposed: ${short(a.pendingOwner)}` : `Owner is now ${short(a.owner)}` };
    default:
      return null;
  }
}
