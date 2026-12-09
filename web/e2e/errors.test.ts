/**
 * Every error a person can meet says what happened and what to do, in plain words.
 *   cd web && npx tsx --test e2e/errors.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, HttpRequestError, TimeoutError, UserRejectedRequestError, zeroAddress } from "viem";
type AbiError = { type: "error"; name: string; inputs: readonly { type: string }[] };
import { qagentVaultAbi } from "@aevum-kit/aevum";
import { explain, explainAction, humanize, looksTechnical, VAULT_ERRORS } from "../src/lib/errors";

const errors = (qagentVaultAbi as readonly { type: string }[]).filter((x): x is AbiError => x.type === "error");
const sample = (type: string): unknown => (type === "address" ? zeroAddress : type === "bool" ? false : type.startsWith("bytes") ? `0x${"00".repeat(Number(type.slice(5)) || 32)}` : type === "string" ? "x" : 1_500_000n);

function revert(e: AbiError): Error {
  const data = (encodeErrorResult as (x: unknown) => `0x${string}`)({ abi: [e], errorName: e.name, args: e.inputs.map((i) => sample(i.type)) });
  return new BaseError("call failed", { cause: new ContractFunctionRevertedError({ abi: [e] as never, data, functionName: "x" }) });
}

describe("vault errors", () => {
  it("every error in the vault's ABI has a plain explanation with a fix", () => {
    const missing = errors.map((e) => e.name).filter((n) => !VAULT_ERRORS[n]);
    assert.deepEqual(missing, [], `no explanation for: ${missing.join(", ")}`);
    for (const [name, { what, fix }] of Object.entries(VAULT_ERRORS)) {
      assert.ok(what.length > 10 && fix.length > 8, `${name} needs both what happened and what to do`);
      assert.ok(!looksTechnical(`${what} ${fix}`), `${name} reads as technical`);
    }
  });

  for (const e of errors) {
    it(`${e.name} → a sentence, not a code`, () => {
      const text = explain(revert(e));
      assert.ok(!text.includes(e.name), text);
      assert.ok(!looksTechnical(text), text);
      assert.ok(text.length > 20, text);
    });
  }
});

describe("wallet, network and server problems", () => {
  const cases: [string, Error, RegExp][] = [
    ["cancelled in the wallet", new BaseError("x", { cause: new UserRejectedRequestError(new Error("User rejected the request.")) }), /cancelled/],
    ["no gas", new BaseError("insufficient funds for gas * price + value"), /tQDAY.*faucet/],
    ["RPC down", new HttpRequestError({ url: "https://rpc-test.qday.info", body: { a: 1 }, details: "fetch failed" }), /Couldn't reach the Aevum network/],
    ["RPC slow", new TimeoutError({ body: { a: 1 }, url: "https://rpc-test.qday.info" }), /slow to answer/],
    ["browser offline", new TypeError("Failed to fetch"), /Couldn't reach/],
    ["agent database", new Error("D1_ERROR: no such table: voucher_redemptions: SQLITE_ERROR"), /records need/],
    ["anything else technical", new TypeError("Cannot read properties of undefined (reading 'x')"), /Something went wrong on our side/],
  ];
  for (const [name, err, want] of cases) {
    it(name, () => {
      const text = explain(err);
      assert.match(text, want);
      assert.ok(!looksTechnical(text), text);
    });
  }

  it("no gas comes with the faucet link", () => {
    assert.match(explainAction(new BaseError("insufficient funds for gas")).action?.href ?? "", /faucet/);
  });

  it("messages already in plain words pass through unchanged", () => {
    const s = "This voucher expires too soon to redeem safely. Ask the rider to sign a new one.";
    assert.equal(humanize(s), s);
  });
});

describe("our own services (agent, payment relayer)", async () => {
  const { serviceError, unreachable } = await import("../src/lib/errors");
  for (const status of [400, 401, 403, 404, 429, 500, 502, 503]) {
    it(`HTTP ${status} → plain words with a next step`, () => {
      const t = serviceError("agent", status, `HTTP ${status}`);
      assert.ok(!looksTechnical(t), t);
      assert.match(t, /try again|token|redeploy|wait/i);
    });
  }
  it("server error text is never shown raw", () => {
    assert.ok(!looksTechnical(serviceError("payment service", 500, "D1_ERROR: SQLITE_ERROR no such table")));
  });
  it("the service's own plain sentence is kept", () => {
    assert.equal(serviceError("agent", 400, "That invoice has no amount."), "That invoice has no amount.");
  });
  it("down or offline", () => assert.match(unreachable("agent"), /Couldn't reach the agent/));
  it("explorer/agent HTTP codes inside a message are hidden", () => assert.ok(!looksTechnical(humanize("explorer HTTP 500"))));
});

describe("reported from the live app", () => {
  it("an unknown RPC error reading the line is never shown raw", () => {
    const t = humanize(`Couldn't reach the network: An unknown error occurred while executing the contract function "lines".`);
    assert.ok(!looksTechnical(t), t);
    assert.match(t, /try again/i);
  });
});
