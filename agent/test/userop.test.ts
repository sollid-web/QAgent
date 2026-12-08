import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, getAddress, recoverMessageAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { payeeNameHash, qagentVaultAbi } from "@aevum-kit/aevum";
import { checkUserOpRequest, localSigner, payDigest, SignerRefused, signUserOp, type UserOpRules } from "../src/signer";
import signerWorker from "../src/signer-worker";
import { executeCallData, innerVaultCall, userOpHash, type UserOpJson } from "../src/userop";

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const session = privateKeyToAccount(KEY).address;
const vault = getAddress("0x00000000000000000000000000000000000000aa");
const account = getAddress("0x00000000000000000000000000000000000000bb");
const payee = getAddress("0x00000000000000000000000000000000000000cc");
const rules: UserOpRules = { chainId: 44005, vault, account, maxGas: 1_500_000n, maxGasPrice: 20_000_000_000n };

const pay = (amount = 100_000n): Hex =>
  encodeFunctionData({ abi: qagentVaultAbi, functionName: "pay", args: [payee, payeeNameHash("Mama Nkechi"), amount, `0x${"11".repeat(32)}`] });

function req(inner = pay(), over: Partial<UserOpJson> = {}, digestOf = inner) {
  const userOp: UserOpJson = {
    sender: account,
    nonce: "0",
    callData: executeCallData(vault, inner),
    callGasLimit: "200000",
    verificationGasLimit: "100000",
    preVerificationGas: "50000",
    maxFeePerGas: "1300000000",
    maxPriorityFeePerGas: "1300000000",
    signature: "0x",
    ...over,
  };
  return { chainId: 44005, userOp, digest: payDigest(44005, vault, digestOf) };
}

const refused = (fn: () => unknown, msg: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof SignerRefused && msg.test((e as Error).message));

describe("session-key UserOperations", () => {
  it("signs the operation hash it computes itself, recoverable to the session key", async () => {
    const r = req();
    const sig = await signUserOp(KEY, r, rules);
    const signer = await recoverMessageAddress({ message: { raw: userOpHash(r.userOp, 44005) }, signature: sig });
    assert.equal(signer, session);
  });

  it("unwraps execute(vault, 0, …) and nothing else", () => {
    assert.equal(innerVaultCall(executeCallData(vault, pay()), vault), pay());
    assert.equal(innerVaultCall(executeCallData(payee, pay()), vault), null);
    assert.equal(innerVaultCall("0x1234", vault), null);
  });

  it("refuses a different sender, chain, target or function", () => {
    refused(() => checkUserOpRequest(req(pay(), { sender: payee as Address }), rules), /sender/);
    refused(() => checkUserOpRequest({ ...req(), chainId: 1 }, rules), /wrong chain/);
    refused(() => checkUserOpRequest(req(pay(), { callData: executeCallData(payee, pay()) }), rules), /execute\(vault/);
    const unpause = encodeFunctionData({ abi: qagentVaultAbi, functionName: "setPaused", args: [false] });
    refused(() => checkUserOpRequest(req(unpause), rules), /setPaused is not allowed/);
    const line = encodeFunctionData({ abi: qagentVaultAbi, functionName: "closeLine", args: [payee] });
    refused(() => checkUserOpRequest(req(line), rules), /closeLine is not allowed for the session key/);
  });

  it("refuses a call that differs from the one the dry run approved", () => {
    refused(() => checkUserOpRequest(req(pay(999_999n), {}, pay()), rules), /digest mismatch/);
  });

  it("refuses runaway gas and fees", () => {
    refused(() => checkUserOpRequest(req(pay(), { callGasLimit: "2000000" }), rules), /gas limit/);
    refused(() => checkUserOpRequest(req(pay(), { maxFeePerGas: "30000000000", maxPriorityFeePerGas: "1" }), rules), /gas price/);
    refused(() => checkUserOpRequest(req(pay(), { maxPriorityFeePerGas: "1300000001" }), rules), /bad fees/);
  });

  it("local signer only offers UserOperations when a session account is configured", () => {
    const base = { chainId: 44005, vault, maxGas: 400_000n, maxGasPrice: 20_000_000_000n };
    assert.equal(localSigner(KEY, base).signUserOp, undefined);
    assert.equal(typeof localSigner(KEY, base, rules).signUserOp, "function");
  });

  it("signer Worker: /sign-userop off without SMART_ACCOUNT, refuses out-of-scope calls with it", async () => {
    const env = { AGENT_PRIVATE_KEY: KEY, SIGNER_TOKEN: "t", CHAIN_ID: "44005", VAULT_ADDRESS: vault };
    const post = (e: object, body: unknown) =>
      signerWorker.fetch(
        new Request("https://s/sign-userop", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify(body) }),
        e as never,
      );
    assert.equal((await post(env, req())).status, 404);
    const on = { ...env, SMART_ACCOUNT: account };
    const ok = await post(on, req());
    assert.equal(ok.status, 200);
    assert.match(((await ok.json()) as { signature: string }).signature, /^0x[0-9a-f]{130}$/);
    const unpause = encodeFunctionData({ abi: qagentVaultAbi, functionName: "setPaused", args: [false] });
    assert.equal((await post(on, req(unpause))).status, 403);
  });
});
