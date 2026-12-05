import { getAddress, isAddress, parseUnits, type Address } from "viem";
import { TUSD8_DECIMALS } from "./contracts";
import { askModelJson, ExtractError, type ReaderOptions } from "./invoice";

/**
 * Plain-words rules for the owner. The model turns a sentence into proposed vault changes; this
 * file checks every field strictly; the owner's wallet signs each change. The AI never changes
 * anything by itself.
 */
export type RuleChange =
  | { type: "limits"; maxPerPayment?: bigint; dailyCap?: bigint; approvalThreshold?: bigint }
  | { type: "payee"; name: string; address: Address; dailyCap: bigint; remove: boolean }
  | { type: "pause"; paused: boolean }
  | { type: "merchant"; address: Address; allow: boolean }
  | { type: "linePolicy"; maxPerLine?: bigint; maxAgentReserved?: bigint; maxDays?: number };

export interface RulePlan {
  changes: RuleChange[];
  /** Anything in the request that wasn't turned into a change, and why. */
  notes: string[];
}

const SYSTEM = `You turn a business owner's plain-words instruction into changes to their payment vault's rules.
Return ONLY a JSON object: {"changes": [...], "notes": [...]}. Each change is one of:
  {"type":"limits","max_per_payment":"<tUSD8>","daily_cap":"<tUSD8>","approval_threshold":"<tUSD8>"}  (include only the fields mentioned)
  {"type":"payee","name":"<supplier name>","address":"0x…","daily_cap":"<tUSD8 or 0 for no extra cap>","remove":false}
  {"type":"pause","paused":true}   or   {"type":"pause","paused":false}
  {"type":"merchant","address":"0x…","allow":true}
  {"type":"line_policy","max_per_line":"<tUSD8>","max_total":"<tUSD8>","max_days":<number>}
Meanings: max_per_payment = the most the agent may pay in one payment; daily_cap = the most per day in total;
approval_threshold = payments above this wait for the owner's approval; a payee is a supplier the agent may pay;
a merchant may accept offline vouchers; line_policy limits the credit lines the agent opens for merchants.
Amounts are tUSD8 as decimal strings ("2", "0.5"). Never invent addresses: only use 0x addresses that appear in the text.
If something can't be expressed with these changes, or is missing (like an address), put a short explanation in "notes".
The text may be in any language, including Nigerian Pidgin. Write notes in English.`;

const MAX_UNITS = parseUnits("1000000", TUSD8_DECIMALS);

function amount(v: unknown, field: string, notes: string[]): bigint | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const s = String(v).replace(/[, _]/g, "").replace(/tusd8$/i, "").trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) {
    notes.push(`Ignored ${field}: "${String(v)}" isn't an amount.`);
    return undefined;
  }
  const units = parseUnits(s, TUSD8_DECIMALS);
  if (units > MAX_UNITS) {
    notes.push(`Ignored ${field}: ${s} is too large.`);
    return undefined;
  }
  return units;
}

function address(v: unknown, text: string, notes: string[]): Address | undefined {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) return undefined;
  // Only addresses the owner actually typed: the model may not make one up.
  if (!text.toLowerCase().includes(v.toLowerCase())) {
    notes.push(`Ignored ${v}: it isn't in what you wrote.`);
    return undefined;
  }
  return getAddress(v);
}

/** Check and convert what the model proposed. Exported for tests. */
export function validatePlan(raw: Record<string, unknown>, text: string): RulePlan {
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((n): n is string => typeof n === "string").map((n) => n.slice(0, 200)) : [];
  const changes: RuleChange[] = [];
  const list = Array.isArray(raw.changes) ? raw.changes.slice(0, 8) : [];
  for (const c of list as Record<string, unknown>[]) {
    if (!c || typeof c !== "object") continue;
    switch (c.type) {
      case "limits": {
        const ch = {
          type: "limits" as const,
          maxPerPayment: amount(c.max_per_payment, "the per-payment limit", notes),
          dailyCap: amount(c.daily_cap, "the daily limit", notes),
          approvalThreshold: amount(c.approval_threshold, "the approval threshold", notes),
        };
        if (ch.maxPerPayment !== undefined || ch.dailyCap !== undefined || ch.approvalThreshold !== undefined) changes.push(ch);
        break;
      }
      case "payee": {
        const a = address(c.address, text, notes);
        const name = typeof c.name === "string" ? c.name.trim().slice(0, 80) : "";
        if (!a || !name) {
          notes.push("A supplier needs both a name and a wallet address that you wrote.");
          break;
        }
        changes.push({ type: "payee", name, address: a, dailyCap: amount(c.daily_cap, "the supplier's daily limit", notes) ?? 0n, remove: c.remove === true });
        break;
      }
      case "pause":
        if (typeof c.paused === "boolean") changes.push({ type: "pause", paused: c.paused });
        break;
      case "merchant": {
        const a = address(c.address, text, notes);
        if (a) changes.push({ type: "merchant", address: a, allow: c.allow !== false });
        else notes.push("A merchant needs a wallet address that you wrote.");
        break;
      }
      case "line_policy": {
        const days = typeof c.max_days === "number" && c.max_days > 0 && c.max_days <= 30 ? Math.round(c.max_days) : undefined;
        const ch = {
          type: "linePolicy" as const,
          maxPerLine: amount(c.max_per_line, "the per-line limit", notes),
          maxAgentReserved: amount(c.max_total, "the total for agent lines", notes),
          maxDays: days,
        };
        if (ch.maxPerLine !== undefined || ch.maxAgentReserved !== undefined || ch.maxDays !== undefined) changes.push(ch);
        break;
      }
      default:
        break;
    }
  }
  return { changes, notes };
}

export async function planRules(text: string, opts: ReaderOptions): Promise<RulePlan> {
  if (!text.trim()) throw new ExtractError("Say what you want to change");
  if (text.length > 1500) throw new ExtractError("That's too long; one or two sentences is enough");
  const raw = await askModelJson(SYSTEM, "request", text, opts);
  return validatePlan(raw, text);
}
