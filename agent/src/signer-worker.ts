/**
 * QAgent signer: a separate Worker that holds the agent key and nothing else.
 *
 *   GET  /address  -> { address }
 *   POST /sign     -> { signed }   body: SignRequest, header: Authorization: Bearer SIGNER_TOKEN
 *   POST /sign-userop -> { signature }  body: SignUserOpRequest (only if SMART_ACCOUNT is set)
 *
 * It signs only QAgentVault.pay / openLine / extendLine / closeLine on the configured chain and
 * vault, with capped gas, and only when the calldata still matches the digest recorded at the dry run.
 */
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { SignerRefused, signPayTx, signUserOp, type SignRequest, type SignUserOpRequest } from "./signer";

export interface SignerEnv {
  AGENT_PRIVATE_KEY: string;
  SIGNER_TOKEN: string;
  CHAIN_ID: string;
  VAULT_ADDRESS: string;
  MAX_GAS?: string;
  MAX_GAS_PRICE_GWEI?: string;
  /** QAgentSessionAccount whose session key is AGENT_PRIVATE_KEY. Unset: /sign-userop is off. */
  SMART_ACCOUNT?: string;
  MAX_USEROP_GAS?: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request: Request, env: SignerEnv): Promise<Response> {
    const url = new URL(request.url);
    const auth = request.headers.get("authorization") ?? "";
    if (!env.SIGNER_TOKEN || !sameSecret(auth, `Bearer ${env.SIGNER_TOKEN}`)) {
      return json({ error: "unauthorised" }, 401);
    }
    const key = env.AGENT_PRIVATE_KEY as Hex;
    if (url.pathname === "/address" && request.method === "GET") {
      return json({ address: privateKeyToAccount(key).address });
    }
    if (url.pathname === "/sign" && request.method === "POST") {
      try {
        const req = (await request.json()) as SignRequest;
        const signed = await signPayTx(key, req, {
          chainId: Number(env.CHAIN_ID),
          vault: getAddress(env.VAULT_ADDRESS),
          maxGas: BigInt(env.MAX_GAS ?? "400000"),
          maxGasPrice: BigInt(Number(env.MAX_GAS_PRICE_GWEI ?? "20") * 1e9),
        });
        return json({ signed });
      } catch (e) {
        const msg = e instanceof SignerRefused ? e.message : "bad request";
        return json({ error: msg }, 403);
      }
    }
    if (url.pathname === "/sign-userop" && request.method === "POST") {
      if (!env.SMART_ACCOUNT) return json({ error: "no smart account configured" }, 404);
      try {
        const req = (await request.json()) as SignUserOpRequest;
        const signature = await signUserOp(key, req, {
          chainId: Number(env.CHAIN_ID),
          vault: getAddress(env.VAULT_ADDRESS),
          account: getAddress(env.SMART_ACCOUNT),
          maxGas: BigInt(env.MAX_USEROP_GAS ?? "1500000"),
          maxGasPrice: BigInt(Number(env.MAX_GAS_PRICE_GWEI ?? "20") * 1e9),
        });
        return json({ signature });
      } catch (e) {
        const msg = e instanceof SignerRefused ? e.message : "bad request";
        return json({ error: msg }, 403);
      }
    }
    return json({ error: "not found" }, 404);
  },
};
