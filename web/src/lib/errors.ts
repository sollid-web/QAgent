import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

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
        InsufficientFree: "Not enough free tUSD8 in the vault (money reserved for voucher lines doesn't count).",
        WrongIssuer: "This voucher wasn't signed by the rider key for this line.",
        VoucherAlreadyUsed: "This voucher was already redeemed.",
        OverLine: "This voucher would go over the line's limit.",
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
      };
      if (name && vaultErrors[name]) return vaultErrors[name];
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The signature doesn't match this order or amount. Sign again.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in your wallet for this order.";
      if (/allowance/i.test(reason)) return "The approval is lower than the order total. Approve again.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas. Get some from the faucet, or use Gasless mode.";
    return error.shortMessage;
  }
  return error.message;
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
