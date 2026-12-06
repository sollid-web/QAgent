import { BaseError, ContractFunctionRevertedError, formatUnits, UserRejectedRequestError } from "viem";
import { links, TUSD8_DECIMALS } from "@aevum-kit/aevum";
import { plainText } from "./plain";

const t = (v: unknown) => (typeof v === "bigint" ? `${Number(formatUnits(v, TUSD8_DECIMALS)).toLocaleString(undefined, { maximumFractionDigits: 6 })} tUSD8` : "the limit");
const when = (v: unknown) => (typeof v === "bigint" && v > 0n ? new Date(Number(v) * 1000).toLocaleString() : "");

/** Vault errors whose sentence uses the error's own values. */
const vaultErrorsWithArgs: Record<string, (args: readonly unknown[]) => string> = {
  OverPerPaymentCap: ([amount, cap]) => `${t(amount)} is over the vault's per-payment cap of ${t(cap)}. Lower the amount, or ask the owner to raise the cap on the Rules page.`,
  OverDailyCap: ([would, cap]) => `This would bring today's agent spending to ${t(would)}, over the daily cap of ${t(cap)}. Try again tomorrow, or ask the owner to raise the cap.`,
  OverPayeeDailyCap: ([would, cap]) => `This would bring today's payments to this payee to ${t(would)}, over its daily cap of ${t(cap)}. Try again tomorrow.`,
  InsufficientFree: ([amount, free]) => `The vault has ${t(free)} free, not enough for ${t(amount)} (money reserved for voucher lines doesn't count). The owner can deposit more.`,
  OverLine: ([would, limit]) => `This voucher would bring the line to ${t(would)}, over its limit of ${t(limit)}.`,
  NotYetValid: ([after]) => `This authorization isn't valid yet${when(after) ? `: it can be used after ${when(after)}` : ""}. Nothing was charged.`,
  Expired: ([before]) => `This authorization expired${when(before) ? ` at ${when(before)}` : ""} before it was submitted. Nothing was charged. Sign a new one.`,
};


/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name === "AlreadyPaid") return "This order is already paid. Start a new order.";
      if (name === "ZeroAmount") return "The amount must be more than zero.";
      const vaultErrors: Record<string, string> = {
        NotOwner: "Only the vault owner can do this. Connect the owner wallet.",
        LineActive: "This merchant already has an open line (or it hasn't ended yet).",
        LineNotOpen: "This merchant has no open line.",
        LineExpired: "This line has ended, so vouchers on it can no longer be redeemed.",
        BadExpiry: "The end date must be in the future.",
        LineCannotShrink: "A line can only be raised or extended, never reduced.",
        WrongIssuer: "This voucher wasn't signed by the rider key for this line.",
        VoucherAlreadyUsed: "This voucher was already redeemed.",
        NotPending: "This request was already approved or rejected.",
        UnknownPayee: "That payee isn't registered or was removed.",
        RequestExpired: "This payment waited more than 7 days for approval, so it lapsed.",
        WrongLine: "This voucher is for an older or newer credit line, so it can't be redeemed on this one.",
        BadMerchant: "A line can't pay the vault itself or the token contract.",
        NotPendingOwner: "Only the proposed new owner can accept ownership.",
        MerchantNotApproved: "The agent can only open lines for merchants you approved.",
        IssuerNotApproved: "The agent can only bind lines to rider keys you approved.",
        OverAgentLineLimit: "That's more than the agent may put on one line.",
        OverAgentReserve: "That would take the agent over the total it may keep reserved.",
        LineTooLong: "That's longer than the agent may make a line last.",
        NotAgentLine: "The agent can only top up lines it opened.",
        Paused: "The owner has paused agent payments. Nothing was sent. Resume them on the Rules page.",
        NotAgent: "This key isn't one of the vault's agents, so it can't pay (or the signed payment was changed after signing).",
        ZeroAddress: "An address is missing. Enter a full 0x… address.",
        PayeeNameMismatch: "The payee's name doesn't match the name registered for that wallet. This is how the vault catches a swapped bank account: check the invoice.",
        RefAlreadyUsed: "This invoice reference was already paid (or filed for approval). Each reference can be used once.",
        RevokedIssuer: "This rider key was revoked (lost or compromised phone) and can't be approved or given new lines. Make a new key on the Rider page.",
        LengthMismatch: "The batch is malformed: each item needs exactly one signature.",
        OnlySelf: "That function is internal to the vault; use redeem / redeemBatch or payBySig / payBySigBatch.",
        BadPasskey: "That isn't a valid passkey public key. Copy it again from the rider's phone.",
        BadPasskeySignature: "The passkey signature doesn't check out for this line's rider. Ask the rider to sign a new voucher.",
      };
      if (name && vaultErrorsWithArgs[name]) return vaultErrorsWithArgs[name](revert.data?.args ?? []);
      if (name && vaultErrors[name]) return vaultErrors[name];
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The signature doesn't match this order or amount. Sign again.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in your wallet for this order.";
      if (/allowance/i.test(reason)) return "The approval is lower than the order total. Approve again.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return `Not enough tQDAY for gas. Get some from the faucet (${links.faucetWeb}), or use Gasless mode.`;
    return plainText(error.shortMessage);
  }
  return plainText(error.message.split("\n")[0]);
}

export interface ExplainedError {
  text: string;
  /** Something the user can do about it, e.g. the faucet when they lack tQDAY or tUSD8. */
  action?: { href: string; label: string };
}

/** explain(), plus a link when the fix is to get test tokens. */
export function explainAction(error: unknown): ExplainedError {
  const text = explain(error);
  const all = `${text} ${error instanceof Error ? fullMessage(error) : ""}`;
  if (/tQDAY|insufficient funds|gas required exceeds/i.test(all)) return { text, action: { href: links.faucetWeb, label: "Get tQDAY from the faucet" } };
  if (/not enough tUSD8|exceeds balance|transfer amount exceeds/i.test(all)) return { text, action: { href: links.faucetWeb, label: "Get tUSD8 from the faucet" } };
  return { text };
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
