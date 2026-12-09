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


/**
 * Every error the vault can raise: what happened, and what the person can do about it.
 * A test checks that each error in the vault's ABI is here, with a fix.
 */
export const VAULT_ERRORS: Record<string, { what: string; fix: string }> = {
  NotOwner: { what: "Only the vault owner can do this.", fix: "Connect the owner wallet and try again." },
  NotPendingOwner: { what: "Only the proposed new owner can accept ownership.", fix: "Connect the wallet that was proposed as owner." },
  RequestExpired: { what: "This payment waited more than 7 days for approval, so it lapsed.", fix: "Ask the agent to file the invoice again." },
  BadMerchant: { what: "A line can't pay the vault itself or the token contract.", fix: "Enter the merchant's own wallet address." },
  WrongLine: { what: "This voucher is for an older or newer credit line.", fix: "Ask the rider to sign a new voucher on the current line." },
  MerchantNotApproved: { what: "The agent can only open lines for merchants you approved.", fix: "Approve the merchant under 'Agent as line manager' first." },
  IssuerNotApproved: { what: "The agent can only bind lines to rider keys you approved.", fix: "Approve the rider key under 'Agent as line manager' first." },
  OverAgentLineLimit: { what: "That's more than the agent may put on one line.", fix: "Use a smaller amount, or raise 'Max per line' on Rules." },
  OverAgentReserve: { what: "That would take the agent over the total it may keep reserved.", fix: "Raise 'Max reserved in total' on Rules, or wait for a line to end." },
  LineTooLong: { what: "That's longer than the agent may make a line last.", fix: "Use fewer days, or raise 'Longest line' on Rules." },
  NotAgentLine: { what: "The agent can only top up lines it opened.", fix: "Top this line up yourself on Rules." },
  NotAgent: { what: "This key isn't one of the vault's agents (or the signed payment was changed after signing).", fix: "Check the agent key on Rules, then sign again." },
  Paused: { what: "The owner has paused agent payments. Nothing was sent.", fix: "Resume them on Home (Emergency stop) when you're ready." },
  ZeroAmount: { what: "The amount must be more than zero.", fix: "Enter an amount above 0." },
  ZeroAddress: { what: "An address is missing.", fix: "Enter a full 0x… address." },
  UnknownPayee: { what: "That payee isn't registered (or was removed), so the vault won't pay it.", fix: "Register the supplier on Rules if they're real; otherwise ignore the invoice." },
  PayeeNameMismatch: { what: "The payee's name doesn't match the name registered for that wallet. This is how the vault catches a swapped bank account.", fix: "Check the invoice with the supplier by phone before paying." },
  RefAlreadyUsed: { what: "This invoice reference was already paid (or filed for approval).", fix: "Nothing to do: each reference is paid once. Check Evidence for the earlier payment." },
  OverPerPaymentCap: { what: "That's over the vault's per-payment cap.", fix: "Lower the amount, or raise the cap on Rules." },
  OverDailyCap: { what: "That would go over today's spending cap.", fix: "Try again tomorrow, or raise the cap on Rules." },
  OverPayeeDailyCap: { what: "That would go over this payee's daily cap.", fix: "Try again tomorrow, or raise the payee's cap on Rules." },
  InsufficientFree: { what: "The vault doesn't have enough free tUSD8 (money reserved for voucher lines doesn't count).", fix: "Deposit more tUSD8 into the vault on Rules." },
  NotPending: { what: "This request was already approved or rejected.", fix: "Nothing to do: refresh to see its outcome." },
  LineActive: { what: "This merchant already has an open line.", fix: "Top up the existing line, or wait for it to end." },
  LineNotOpen: { what: "This merchant has no open line.", fix: "Open a line for the merchant on Rules first." },
  LineExpired: { what: "This line has ended, so vouchers on it can no longer be redeemed.", fix: "Open a new line, and ask the rider to sign new vouchers." },
  BadExpiry: { what: "The end date must be in the future.", fix: "Pick a later end date." },
  LineCannotShrink: { what: "A line can only be raised or extended, never reduced.", fix: "Enter a higher limit or a later end, or let the line end." },
  WrongIssuer: { what: "This voucher wasn't signed by the rider key for this line.", fix: "Don't accept it. Ask the rider to pay from the phone the line was opened for." },
  BadPasskey: { what: "That isn't a valid passkey public key.", fix: "Copy it again from the rider's phone (Pay → Passkey active → Copy key)." },
  BadPasskeySignature: { what: "The passkey signature doesn't check out for this line's rider.", fix: "Ask the rider to sign a new voucher." },
  VoucherAlreadyUsed: { what: "This voucher was already redeemed.", fix: "Nothing to do: the money already went to the merchant." },
  OverLine: { what: "This voucher would go over the line's limit.", fix: "Ask for a smaller voucher, or ask the business to top up the line." },
  NotYetValid: { what: "This authorization isn't valid yet. Nothing was charged.", fix: "Try again a little later." },
  Expired: { what: "This authorization expired before it was submitted. Nothing was charged.", fix: "Sign a new one." },
  RevokedIssuer: { what: "This rider key was revoked (lost or compromised phone) and can't be approved or given new lines.", fix: "Make a new key on the Pay page." },
  LengthMismatch: { what: "The batch is malformed: each item needs exactly one signature.", fix: "Try again; if it repeats, refresh the page." },
  OnlySelf: { what: "That function is internal to the vault.", fix: "Use redeem / redeemBatch or payBySig / payBySigBatch." },
};

/** Problems that aren't the vault's: network, wallet, servers. */
function infra(all: string): string | null {
  if (/user rejected|user denied|rejected the request|request rejected|4001/i.test(all)) return "You cancelled the request in your wallet. Nothing was sent.";
  if (/insufficient funds/i.test(all)) return `Not enough tQDAY for gas. Get some from the faucet (${links.faucetWeb}), or use Gasless mode.`;
  if (/chain mismatch|does not match the target chain|wrong network|unsupported chain/i.test(all)) return "Your wallet is on a different network. Switch to Aevum Testnet (the banner at the top does it in one tap), then try again.";
  if (/connector not connected|no account|connect a wallet/i.test(all)) return "No wallet is connected. Tap Connect at the top, then try again.";
  if (/took too long|timed? ?out|timeout/i.test(all)) return "The Aevum network was slow to answer. Check your connection, then try again.";
  if (/http request failed|fetch failed|failed to fetch|network ?error|load failed|econnrefused|enotfound/i.test(all)) return "Couldn't reach the Aevum network. Check your internet connection, then try again.";
  if (/reverted for an unknown reason|returned no data \("0x"\)/i.test(all)) return "The vault refused this without giving a reason. That usually means the vault is an older version than this app: tell the business owner. Nothing was sent.";
  if (/unknown error occurred|internal json-rpc error|-32603|header not found|missing trie node/i.test(all)) return "The Aevum network had a hiccup answering. Wait a few seconds, then try again.";
  if (/429|rate limit|too many requests/i.test(all)) return "The network is busy right now. Wait a few seconds, then try again.";
  return null;
}

/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    if (!error.walk((e) => e instanceof ContractFunctionRevertedError)) {
      const known = infra(fullMessage(error));
      if (known) return known;
    }
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name === "AlreadyPaid") return "This order is already paid. Start a new order.";
      if (name === "ZeroAmount") return "The amount must be more than zero.";

      if (name && vaultErrorsWithArgs[name]) return vaultErrorsWithArgs[name](revert.data?.args ?? []);
      if (name && VAULT_ERRORS[name]) return `${VAULT_ERRORS[name].what} ${VAULT_ERRORS[name].fix}`;
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The signature doesn't match this order or amount. Sign again.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in your wallet for this order.";
      if (/allowance/i.test(reason)) return "The approval is lower than the order total. Approve again.";
      if (reason) return reason;
    }
    return humanize(error.shortMessage);
  }
  return humanize(infra(fullMessage(error)) ?? error.message.split("\n")[0]);
}

const TECHNICAL = /D1_ERROR|SQLITE|URL:|Request body|Raw Call|execution reverted|reverted with|Contract Call|TypeError|ReferenceError|\[object|undefined|NaN|stack|0x[0-9a-fA-F]{8}(?![0-9a-fA-F])|\bHTTP \d{3}\b|Unexpected token|contract function|unknown error occurred|unknown reason/;

/**
 * Last line of defence for any message about to be shown: known technical text becomes words, and
 * anything still technical becomes a plain apology with a next step. Exported for the error audit.
 */
export function humanize(message: string): string {
  const vault = Object.keys(VAULT_ERRORS).find((n) => new RegExp(`(^|[:\\s"'(])${n}(?=$|[("'),.:]|\\s*$)`).test(message));
  if (vault) return `${VAULT_ERRORS[vault].what} ${VAULT_ERRORS[vault].fix}`;
  const known = infra(message);
  if (known) return known;
  const p = plainText(message);
  if (!TECHNICAL.test(p)) return p;
  return "Something went wrong on our side. Nothing was sent. Try again in a minute; if it keeps happening, tell the business owner.";
}

/** Text that a person should never see. Used by the end-to-end error audit too. */
export function looksTechnical(message: string): boolean {
  return TECHNICAL.test(message);
}

export interface ExplainedError {
  text: string;
  /** Something the user can do about it, e.g. the faucet when they lack tQDAY or tUSD8. */
  action?: { href: string; label: string };
}

/** explain(), plus a link when the fix is to get test tokens. */
export function explainAction(error: unknown): ExplainedError {
  const text = typeof error === "string" ? humanize(error) : explain(error);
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

/**
 * A plain message for a failed call to one of our own services (the agent or the payment relayer).
 * Uses the service's own message when it's already in plain words.
 */
export function serviceError(service: "agent" | "payment service", status: number, message?: string): string {
  if (message && !looksTechnical(message) && !/^HTTP \d{3}$/.test(message) && status !== 429 && status < 500) return message;
  if (status === 429) return `The ${service} is busy right now. Wait a few seconds, then try again.`;
  if (status === 401 || status === 403) return `That needs the business owner's admin token. Enter it in the box above, then try again.`;
  if (status === 404) return `The ${service} is out of date and doesn't know this request yet. Ask the business owner to redeploy it.`;
  return `The ${service} is having a problem right now. Nothing was sent. Try again in a minute.`;
}

/** When fetch() itself fails: the browser is offline or the service is down. */
export function unreachable(service: "agent" | "payment service"): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "You're offline. Reconnect, then try again.";
  return `Couldn't reach the ${service}. Check your internet connection, then try again in a minute.`;
}
