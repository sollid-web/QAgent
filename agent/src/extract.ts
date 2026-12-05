// The invoice reader lives in the shared package (packages/aevum/src/invoice.ts) so the web app's
// "Try it" page reads invoices exactly the way the agent does.
export { ExtractError, extractInvoice, parseByRules, redFlags, validate } from "@aevum-kit/aevum";
export type { ExtractedInvoice, ExtractResult } from "@aevum-kit/aevum";
