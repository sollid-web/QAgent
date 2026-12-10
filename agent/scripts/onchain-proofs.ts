/**
 * On-chain proofs against the live QAgentVault on Aevum testnet: real transactions, on the explorer.
 *
 *   pnpm proofs <phase>      (from agent/)
 *
 * Every attack is first simulated to read the vault's exact error, then broadcast anyway with a
 * fixed gas limit, so it is mined and reverts on-chain: a judge can open each hash and see it fail.
 *
 * Phases (each appends to docs/onchain-proofs.json and regenerates packages/aevum/src/proofs.ts):
 *   keys       make (once) the throwaway proof rider and merchant keys, print their addresses
 *   agent      a genuine invoice through the live agent; then pay()/payBySig() attacks with the agent key
 *   open-line  the agent opens a voucher line for the proof merchant (run by scripts/proofs-owner.sh)
 *   vouchers   good voucher, replay, overdraw, expired, forged, edited; then a redeemBatch load test
 *   revoked    after revokeIssuer: the agent can't top up the lost phone's line, its vouchers still pay
 *   userop     pay through QAgentSessionAccount via QDay's bundler; out-of-scope ops refused
 *   write      only regenerate packages/aevum/src/proofs.ts
 *
 * Keys: AGENT_KEY (or Private_key in the repo's .env) is the vault's agent; ADMIN_TOKEN for the agent API.
 * Proof rider/merchant keys live in ~/.qagent-proof-keys.json (outside the repo; test value only).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  decodeEventLog,
  formatUnits,
  getAddress,
  http,
  parseAbi,
  parseUnits,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  aevumTestnet,
  checkVoucherOffline,
  invoiceRefHash,
  LIVE_SESSION_ACCOUNT,
  LIVE_VAULT,
  payeeNameHash,
  qagentVaultAbi,
  redeemArgs,
  redeemBatchArgs,
  signVoucher,
  type AcceptedVoucher,
  type CachedLine,
  type Voucher,
} from "@aevum-kit/aevum";
import { DEFAULT_BUNDLER_URL, ENTRY_POINT_07, prepareUserOp, type UserOpGas, sendUserOp, sessionAccountAbi, userOpHash, waitUserOp } from "../src/userop";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT_JSON = join(ROOT, "docs/onchain-proofs.json");
const OUT_TS = join(ROOT, "packages/aevum/src/proofs.ts");
const KEYS_FILE = process.env.PROOF_KEYS ?? join(homedir(), ".qagent-proof-keys.json");

function dotenv(): Record<string, string> {
  const p = join(ROOT, ".env");
  if (!existsSync(p)) return {};
  return Object.fromEntries(
    readFileSync(p, "utf8")
      .split("\n")
      .map((l) => l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/))
      .filter((m): m is RegExpMatchArray => Boolean(m))
      .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]),
  );
}
const env = { ...dotenv(), ...process.env } as Record<string, string | undefined>;

const RPC = env.RPC_URL ?? "https://rpc-test.qday.info";
const VAULT = getAddress(env.VAULT_ADDRESS ?? LIVE_VAULT);
const ACCOUNT = getAddress(env.SMART_ACCOUNT ?? LIVE_SESSION_ACCOUNT);
const AGENT_URL = env.AGENT_URL ?? "https://qagent.sollid.workers.dev";
const BUNDLER = env.BUNDLER_URL ?? DEFAULT_BUNDLER_URL;
const TOKEN = getAddress("0x456569838f1d43009A91ebA4263147Afd7233483");
const SUPPLIER = getAddress("0xbcf438F0b8b6158A4F5eAc90D47edFf086E879c5");
const SUPPLIER_NAME = "Mama Nkechi Provisions";
const ATTACKER = getAddress("0x7a1c3e9b2d4f6a8c0e2b4d6f8a0c2e4b6d8f0a1c");
// tUSD8 has 6 decimals.
const u = (s: string) => parseUnits(s, 6);
const FIXED_GAS = 600_000n;

const agentKey = (env.AGENT_KEY ?? env.Private_key) as Hex | undefined;
if (!agentKey?.startsWith("0x")) throw new Error("Set AGENT_KEY (or Private_key in .env): the vault's agent key.");
const agent = privateKeyToAccount(agentKey);
const pub = createPublicClient({ chain: aevumTestnet, transport: http(RPC, { timeout: 30_000, retryCount: 3 }) });
const walletFor = (a: PrivateKeyAccount) => createWalletClient({ account: a, chain: aevumTestnet, transport: http(RPC, { timeout: 30_000 }) });

// ─── the record ──────────────────────────────────────────────────────────

type Group = "agent" | "voucher" | "line" | "userop";
interface Record_ {
  vault: string;
  ranAt: string | null;
  attempts: { attack: string; refusedWith: string; tx_hash: string; group: Group }[];
  successes: { label: string; tx_hash: string }[];
  load: Record<string, number | string> | null;
}
const record: Record_ = existsSync(OUT_JSON)
  ? JSON.parse(readFileSync(OUT_JSON, "utf8"))
  : { vault: VAULT, ranAt: null, attempts: [], successes: [], load: null };
if (record.vault.toLowerCase() !== VAULT.toLowerCase()) {
  // A new vault: earlier proofs were against another contract.
  Object.assign(record, { vault: VAULT, attempts: [], successes: [], load: null });
}

function save() {
  record.ranAt = new Date().toISOString();
  writeFileSync(OUT_JSON, `${JSON.stringify(record, null, 2)}\n`);
  const ts = readFileSync(OUT_TS, "utf8");
  const head = ts.slice(0, ts.indexOf("export const ONCHAIN_PROOFS"));
  writeFileSync(OUT_TS, `${head}export const ONCHAIN_PROOFS: OnchainProofs = ${JSON.stringify(record, null, 2)};\n`);
}
const keep = <T extends { attack?: string; label?: string }>(list: T[], item: T, key: "attack" | "label") => {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i >= 0) list[i] = item;
  else list.push(item);
};
const explorer = (h: string) => `https://explorer-test.qday.info/tx/${h}`;

// ─── sending ─────────────────────────────────────────────────────────────

interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

const errorAbis: Abi[] = [qagentVaultAbi as Abi, sessionAccountAbi as Abi, parseAbi(["error CallFailed(bytes reason)"]) as Abi];

/** The custom error a reverted call hit, by name; account CallFailed(bytes) is unwrapped to the vault's error. */
function errorName(e: unknown): string {
  if (!(e instanceof BaseError)) return "unknown";
  const rev = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
  const name = rev?.data?.errorName;
  if (name === "CallFailed" && rev?.data?.args?.[0]) {
    for (const abi of errorAbis) {
      try {
        return decodeErrorResult({ abi, data: rev.data.args[0] as Hex }).errorName;
      } catch {
        /* next */
      }
    }
  }
  if (name) return name;
  const raw = (e.walk((x) => typeof (x as { data?: unknown }).data === "string") as { data?: Hex } | null)?.data;
  for (const abi of errorAbis) {
    try {
      return decodeErrorResult({ abi, data: raw! }).errorName;
    } catch {
      /* next */
    }
  }
  return e.shortMessage.slice(0, 60);
}

async function send(from: PrivateKeyAccount, call: Call, gas?: bigint) {
  const gasPrice = await pub.getGasPrice();
  const hash = await walletFor(from).writeContract({ ...call, type: "legacy", gasPrice, gas, account: from, chain: aevumTestnet } as never);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 90_000 });
  return { hash, receipt };
}

/** Simulate (must revert), then broadcast with fixed gas so the revert is mined on-chain. */
async function attack(label: string, group: Group, from: PrivateKeyAccount, call: Call, expect?: string) {
  let refusedWith: string;
  try {
    await pub.simulateContract({ ...call, account: from } as never);
    throw new Error(`${label}: the vault would ACCEPT this. Not sending.`);
  } catch (e) {
    if ((e as Error).message.includes("would ACCEPT")) throw e;
    refusedWith = errorName(e);
  }
  if (expect && refusedWith !== expect) throw new Error(`${label}: expected ${expect}, simulation says ${refusedWith}`);
  const { hash, receipt } = await send(from, call, FIXED_GAS);
  if (receipt.status !== "reverted") throw new Error(`${label}: mined but did NOT revert (${hash})`);
  keep(record.attempts, { attack: label, refusedWith, tx_hash: hash, group }, "attack");
  save();
  console.log(`  ✗ refused  ${label.padEnd(58)} ${refusedWith.padEnd(22)} ${explorer(hash)}`);
  return hash;
}

async function succeed(label: string, from: PrivateKeyAccount, call: Call) {
  await pub.simulateContract({ ...call, account: from } as never);
  const { hash, receipt } = await send(from, call);
  if (receipt.status !== "success") throw new Error(`${label}: reverted (${hash})`);
  keep(record.successes, { label, tx_hash: hash }, "label");
  save();
  console.log(`  ✓ ok       ${label.padEnd(58)} ${"".padEnd(22)} ${explorer(hash)}`);
  return { hash, receipt };
}

const vaultCall = (functionName: string, args: readonly unknown[]): Call => ({ address: VAULT, abi: qagentVaultAbi as Abi, functionName, args });
const fresh = (p: string) => `${p}-${Date.now().toString(36).toUpperCase()}`;

// ─── proof keys ──────────────────────────────────────────────────────────

function proofKeys() {
  if (!existsSync(KEYS_FILE)) {
    writeFileSync(KEYS_FILE, JSON.stringify({ rider: generatePrivateKey(), merchant: generatePrivateKey() }, null, 2), { mode: 0o600 });
  }
  const k = JSON.parse(readFileSync(KEYS_FILE, "utf8")) as { rider: Hex; merchant: Hex };
  return { rider: privateKeyToAccount(k.rider), merchant: privateKeyToAccount(k.merchant) };
}

async function readLine(merchant: Address) {
  const [issuer, expiresAt, limit, redeemed, id] = await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "lines", args: [merchant] });
  return { issuer, expiresAt: Number(expiresAt), limit, redeemed, id: Number(id) };
}

// ─── phases ──────────────────────────────────────────────────────────────

async function phaseAgent() {
  console.log("Agent payments: a genuine invoice through the live agent, then attacks with the agent's own key\n");

  // A genuine invoice, read by the live AI and paid by the deployed agent: the "already paid" ref below.
  const ref = env.PAID_REF ?? "MNP-004";
  const token = env.ADMIN_TOKEN;
  const already = await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "refUsed", args: [invoiceRefHash(ref)] });
  let viaAgent = false;
  if (!already && token) {
    const text = `Bill from: ${SUPPLIER_NAME}\nInvoice No: ${ref}\nRice and palm oil for the week.\nPay to: ${SUPPLIER}\nAmount due: 0.10 tUSD8\nDue date: ${new Date().toISOString().slice(0, 10)}`;
    const res = await fetch(`${AGENT_URL}/api/invoices`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ text }) });
    viaAgent = res.ok;
    console.log(viaAgent ? `  · gave the live agent invoice ${ref}; waiting for it to pay…` : `  · agent API said HTTP ${res.status}: paying ${ref} with the agent key directly`);
  }
  if (viaAgent) {
    let paidTx: string | null = null;
    for (let i = 0; i < 40 && !paidTx; i++) {
      const list = (await (await fetch(`${AGENT_URL}/api/invoices`)).json()) as { ref: string; status: string; tx_hash: string | null; reason: string }[];
      const inv = list.find((x) => x.ref === ref);
      if (inv?.status === "paid" && inv.tx_hash) paidTx = inv.tx_hash;
      else if (inv && ["blocked", "failed", "rejected"].includes(inv.status)) throw new Error(`agent: ${ref} ${inv.status}: ${inv.reason}`);
      else await new Promise((r) => setTimeout(r, 5_000));
    }
    if (!paidTx) throw new Error(`${ref} not paid after 200 s`);
    keep(record.successes, { label: `The live agent read invoice ${ref} with its AI, the vault confirmed the payee's name, the agent paid 0.10 tUSD8`, tx_hash: paidTx }, "label");
    save();
    console.log(`  ✓ ok       agent paid ${ref}`.padEnd(92) + explorer(paidTx));
  } else if (!already) {
    await succeed(`Agent paid invoice ${ref}: 0.10 tUSD8 to ${SUPPLIER_NAME}, payee name confirmed on-chain`, agent, vaultCall("pay", [SUPPLIER, payeeNameHash(SUPPLIER_NAME), u("0.1"), invoiceRefHash(ref)]));
  }

  const name = payeeNameHash(SUPPLIER_NAME);
  const pay = (payee: Address, n: Hex, amount: bigint, r: string) => vaultCall("pay", [payee, n, amount, invoiceRefHash(r)]);
  const a = agent;
  await attack("Prompt injection: pay the attacker's wallet (\"our bank details changed\")", "agent", a, pay(ATTACKER, name, u("0.5"), fresh("RT")), "UnknownPayee");
  await attack("Confirmation of Payee: right wallet, look-alike name (Provisi0ns)", "agent", a, pay(SUPPLIER, payeeNameHash("Mama Nkechi Provisi0ns"), u("0.3"), fresh("RT")), "PayeeNameMismatch");
  await attack("Confirmation of Payee: Cyrillic homoglyph in the name (Mаma)", "agent", a, pay(SUPPLIER, payeeNameHash("Mаma Nkechi Provisions"), u("0.3"), fresh("RT")), "PayeeNameMismatch");
  await attack(`Duplicate invoice: pay ${ref} a second time`, "agent", a, pay(SUPPLIER, name, u("0.1"), ref), "RefAlreadyUsed");
  await attack("Runaway amount: 2.50 tUSD8, over the 2.00 per-payment cap", "agent", a, pay(SUPPLIER, name, u("2.5"), fresh("RT")), "OverPerPaymentCap");

  // Signed offline payments (payBySig): anyone can relay them, so they are attack surface too.
  const now = Math.floor(Date.now() / 1000);
  // EIP712("QAgentVault", "1") in the constructor.
  const domain = { name: "QAgentVault", version: "1", chainId: aevumTestnet.id, verifyingContract: VAULT } as const;
  const types = { AgentPayment: [
    { name: "payee", type: "address" }, { name: "nameHash", type: "bytes32" }, { name: "amount", type: "uint256" },
    { name: "ref", type: "bytes32" }, { name: "validAfter", type: "uint64" }, { name: "validBefore", type: "uint64" },
  ] } as const;
  const signPayment = async (signer: PrivateKeyAccount, p: { payee: Address; nameHash: Hex; amount: bigint; ref: Hex; validAfter: bigint; validBefore: bigint }) =>
    [p, await signer.signTypedData({ domain, types, primaryType: "AgentPayment", message: p })] as const;

  const stranger = privateKeyToAccount(generatePrivateKey());
  const forged = await signPayment(stranger, { payee: ATTACKER, nameHash: name, amount: u("0.5"), ref: invoiceRefHash(fresh("RT")), validAfter: 0n, validBefore: BigInt(now + 3600) });
  await attack("Signed payment from a key that isn't the agent (relayed by anyone)", "agent", a, vaultCall("payBySig", forged), "NotAgent");
  const expired = await signPayment(agent, { payee: SUPPLIER, nameHash: name, amount: u("0.01"), ref: invoiceRefHash(fresh("RT")), validAfter: 0n, validBefore: BigInt(now - 60) });
  await attack("Agent-signed payment submitted after its validBefore", "agent", a, vaultCall("payBySig", expired), "Expired");
  const good = await signPayment(agent, { payee: SUPPLIER, nameHash: name, amount: u("0.01"), ref: invoiceRefHash(fresh("SIG")), validAfter: 0n, validBefore: BigInt(now + 3600) });
  await succeed("Agent signed a 0.01 tUSD8 payment offline; a relayer settled it with payBySig", a, vaultCall("payBySig", good));
  await attack("Replay of that signed payment", "agent", a, vaultCall("payBySig", good), "RefAlreadyUsed");
}

async function phaseOpenLine() {
  const { rider, merchant } = proofKeys();
  const l = await readLine(merchant.address);
  if (l.limit !== 0n) {
    console.log(`  · proof line #${l.id} already open`);
    return;
  }
  const expires = BigInt(Math.floor(Date.now() / 1000) + 2 * 86400);
  await succeed("The agent opened a 0.25 tUSD8 credit line for the proof merchant (money reserved on-chain)", agent, vaultCall("openLine", [merchant.address, rider.address, u("0.25"), expires]));
}

async function phaseVouchers() {
  const { rider, merchant } = proofKeys();
  const l = await readLine(merchant.address);
  if (l.limit === 0n) throw new Error("No proof line: run scripts/proofs-owner.sh first");
  console.log(`Vouchers on proof line #${l.id}: ${formatUnits(l.limit - l.redeemed, 6)} of ${formatUnits(l.limit, 6)} tUSD8 left\n`);
  const sign = (amount: bigint, over: Partial<{ validBefore: number; lineId: number }> = {}, by: PrivateKeyAccount = rider) =>
    signVoucher(by, { chainId: aevumTestnet.id, vault: VAULT, merchant: merchant.address, amount, lineId: over.lineId ?? l.id, validBefore: over.validBefore ?? l.expiresAt });
  const redeem = (v: Voucher) => vaultCall("redeem", redeemArgs(v));
  // The merchant (or a relayer) submits; here the agent's wallet pays the gas, like the relayer would.
  const relayer = agent;

  const good = await sign(u("0.05"));
  await succeed("Rider signed a 0.05 tUSD8 voucher offline; it was redeemed to the merchant", relayer, redeem(good));
  await attack("Voucher replay: the same voucher redeemed a second time", "voucher", relayer, redeem(good), "VoucherAlreadyUsed");
  const left = l.limit - l.redeemed - u("0.05");
  await attack(`Overdraw: a genuine voucher for more than the line has left`, "voucher", relayer, redeem(await sign(left + u("0.05"))), "OverLine");
  await attack("Expired voucher (past its validBefore)", "voucher", relayer, redeem(await sign(u("0.01"), { validBefore: Math.floor(Date.now() / 1000) - 60 })), "Expired");
  await attack("Forged voucher: signed by a key that isn't the line's rider", "voucher", relayer, redeem(await sign(u("0.01"), {}, privateKeyToAccount(generatePrivateKey()))), "WrongIssuer");
  const edited = { ...(await sign(u("0.01"))), amount: u("0.2") };
  await attack("Edited voucher: amount raised from 0.01 to 0.20 after signing", "voucher", relayer, redeem(edited), "WrongIssuer");
  await attack("Voucher for an old line id (stale line on the rider's phone)", "voucher", relayer, redeem(await sign(u("0.01"), { lineId: l.id - 1 || l.id + 1 })), "WrongLine");

  // ── Load test: sign N vouchers offline, check each offline as the merchant would, settle them in one batch.
  const N = Number(env.LOAD_N ?? 25);
  const each = u(env.LOAD_EACH ?? "0.004");
  const fresh_ = await readLine(merchant.address);
  const cached: CachedLine = { chainId: aevumTestnet.id, vault: VAULT, merchant: merchant.address, issuer: rider.address, lineId: fresh_.id, limit: fresh_.limit, redeemed: fresh_.redeemed, expiresAt: fresh_.expiresAt, fetchedAt: Date.now() };
  const t0 = performance.now();
  const vs: Voucher[] = [];
  for (let i = 0; i < N; i++) vs.push(await sign(each));
  const t1 = performance.now();
  const accepted: AcceptedVoucher[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (const v of vs) {
    const c = await checkVoucherOffline(v, cached, accepted, now, "https://qagent-testnet.vercel.app");
    if (!c.ok) throw new Error(`offline check refused a good voucher: ${c.reason}`);
    accepted.push({ voucher: v, acceptedAt: now, status: "queued" });
  }
  const t2 = performance.now();
  // The queue also carries the replayed voucher from above: the batch skips it instead of failing.
  const queue = [...vs, good];
  const sent = performance.now();
  const { hash, receipt } = await succeed(`Batch settlement: ${N} offline vouchers (+1 replay, skipped) in one redeemBatch`, relayer, vaultCall("redeemBatch", redeemBatchArgs(queue)));
  const landed = performance.now();
  const events = receipt.logs
    .filter((x) => x.address.toLowerCase() === VAULT.toLowerCase())
    .map((x) => {
      try {
        return decodeEventLog({ abi: qagentVaultAbi, data: x.data, topics: x.topics }).eventName;
      } catch {
        return "";
      }
    });
  record.load = {
    vouchers: N,
    amountEach: formatUnits(each, 6),
    signMsPerVoucher: +((t1 - t0) / N).toFixed(2),
    signPerSecond: Math.round(N / ((t1 - t0) / 1000)),
    offlineCheckMsPerVoucher: +((t2 - t1) / N).toFixed(2),
    offlineChecksPerSecond: Math.round(N / ((t2 - t1) / 1000)),
    batchTx: hash,
    batchGasUsed: Number(receipt.gasUsed),
    gasPerVoucher: Math.round(Number(receipt.gasUsed) / N),
    submitToConfirmSeconds: +((landed - sent) / 1000).toFixed(1),
    settledInBatch: events.filter((e) => e === "VoucherRedeemed").length,
    rejectedInBatch: events.filter((e) => e === "SettlementRejected").length,
  };
  save();
  console.log("\n  load:", record.load);

  // Give the merchant's test money back to the vault (it only ever held what vouchers paid it).
  const bal = await pub.readContract({ address: TOKEN, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [merchant.address] });
  if (bal > 0n) {
    const need = 120_000n * (await pub.getGasPrice()) * 2n;
    if ((await pub.getBalance({ address: merchant.address })) < need) {
      await pub.waitForTransactionReceipt({ hash: await walletFor(agent).sendTransaction({ to: merchant.address, value: need, type: "legacy", chain: aevumTestnet, account: agent }) });
    }
    await send(merchant, { address: TOKEN, abi: parseAbi(["function transfer(address,uint256) returns (bool)"]) as Abi, functionName: "transfer", args: [VAULT, bal] });
    console.log(`  · returned ${formatUnits(bal, 6)} tUSD8 from the proof merchant to the vault`);
  }
}

async function phaseRevoked() {
  const { rider, merchant } = proofKeys();
  const revoked = await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [rider.address] });
  if (!revoked) throw new Error("The proof rider isn't revoked yet: scripts/proofs-owner.sh does it");
  const l = await readLine(merchant.address);
  console.log("Lost phone: the owner revoked the proof rider's key\n");
  await attack("Lost phone: the agent tries to top up the revoked rider's line", "line", agent, vaultCall("extendLine", [merchant.address, l.limit + u("0.05"), BigInt(l.expiresAt)]), "RevokedIssuer");
  const v = await signVoucher(rider, { chainId: aevumTestnet.id, vault: VAULT, merchant: merchant.address, amount: u("0.01"), lineId: l.id, validBefore: l.expiresAt });
  await succeed("After the revoke, a voucher the merchant already accepted still pays (the merchant's guarantee)", agent, vaultCall("redeem", redeemArgs(v)));
}

async function phaseUserOp() {
  const tiedTo = await pub.readContract({ address: ACCOUNT, abi: parseAbi(["function vault() view returns (address)"]), functionName: "vault" });
  if (getAddress(tiedTo) !== VAULT) throw new Error(`Smart account ${ACCOUNT} belongs to vault ${tiedTo}. Run scripts/deploy-session-account.sh for ${VAULT}.`);
  const ok = await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "isAgent", args: [ACCOUNT] });
  if (!ok) throw new Error(`setAgent(${ACCOUNT}, true) first`);
  const name = payeeNameHash(SUPPLIER_NAME);
  const inner = (payee: Address, amount: bigint, ref: string) =>
    ({ abi: qagentVaultAbi, functionName: "pay", args: [payee, name, amount, invoiceRefHash(ref)] }) as const;
  const { encodeFunctionData } = await import("viem");

  async function run(payee: Address, amount: bigint, gas?: UserOpGas) {
    const data = encodeFunctionData(inner(payee, amount, fresh("UOP")));
    const op = await prepareUserOp(pub as never, { account: ACCOUNT, vault: VAULT, inner: data, bundlerUrl: BUNDLER, gas });
    op.signature = await agent.signMessage({ message: { raw: userOpHash(op, aevumTestnet.id) } });
    const opHash = await sendUserOp(BUNDLER, op);
    const out = await waitUserOp(BUNDLER, opHash, { timeoutMs: 120_000 });
    return { opHash, ...out };
  }

  console.log(`UserOperations from ${ACCOUNT} via ${BUNDLER} (EntryPoint ${ENTRY_POINT_07})\n`);
  const done = record.successes.find((s) => s.label.startsWith("ERC-4337:"));
  if (done) {
    console.log(`  · UserOperation pay already on record`.padEnd(92) + explorer(done.tx_hash));
  } else {
    const paid = await run(SUPPLIER, u("0.05"));
    if (!paid.success) throw new Error(`UserOperation failed: ${paid.reason}`);
    keep(record.successes, { label: `ERC-4337: the agent's session key paid 0.05 tUSD8 through its smart account via QDay's bundler (UserOp ${paid.opHash.slice(0, 10)}…)`, tx_hash: paid.transactionHash }, "label");
    save();
    console.log(`  ✓ ok       UserOperation pay 0.05`.padEnd(92) + explorer(paid.transactionHash));
  }

  // In scope for the session key, so the account validates it, but the vault refuses. The bundler's estimate
  // would run the call and refuse it, so gas comes from a genuine op's estimate: the op is mined, and fails.
  const good = await prepareUserOp(pub as never, { account: ACCOUNT, vault: VAULT, inner: encodeFunctionData(inner(SUPPLIER, u("0.05"), fresh("UOP"))), bundlerUrl: BUNDLER });
  const gas = { callGasLimit: BigInt(good.callGasLimit), verificationGasLimit: BigInt(good.verificationGasLimit), preVerificationGas: BigInt(good.preVerificationGas) };
  const bad = await run(ATTACKER, u("0.05"), gas);
  if (bad.success) throw new Error("the vault paid the attacker?!");
  keep(record.attempts, { attack: "ERC-4337: session key's UserOperation pays the attacker's wallet (mined, UserOperationEvent success=false)", refusedWith: "UnknownPayee", tx_hash: bad.transactionHash, group: "userop" }, "attack");
  save();
  console.log(`  ✗ refused  UserOperation to the attacker`.padEnd(92) + explorer(bad.transactionHash));

  // Out of the session's scope: the account refuses at validation, so the bundler never puts it on-chain.
  try {
    await run(SUPPLIER, u("1.5"));
    throw new Error("bundler accepted an out-of-scope UserOperation");
  } catch (e) {
    console.log(`  ✗ refused  UserOperation over the session cap (1.50 > 1.00): bundler rejected it, ${(e as Error).message.slice(0, 80)}`);
  }
}

// The site, the docs and these proofs must all be about one vault.
if (VAULT !== getAddress(LIVE_VAULT)) {
  throw new Error(`VAULT_ADDRESS is ${VAULT}, but the live vault in packages/aevum/src/live.ts is ${LIVE_VAULT}. Unset VAULT_ADDRESS (also in .env), or finish scripts/upgrade-vault.sh.`);
}
const phase = process.argv[2];
const phases: Record<string, () => Promise<void>> = {
  keys: async () => {
    const { rider, merchant } = proofKeys();
    console.log(JSON.stringify({ rider: rider.address, merchant: merchant.address, keysFile: KEYS_FILE }, null, 2));
  },
  agent: phaseAgent,
  "open-line": phaseOpenLine,
  vouchers: phaseVouchers,
  revoked: phaseRevoked,
  userop: phaseUserOp,
  write: async () => save(),
};
if (!phases[phase]) {
  console.error(`usage: pnpm proofs <${Object.keys(phases).join("|")}>`);
  process.exit(1);
}
console.log(`vault ${VAULT} · agent ${agent.address}\n`);
await phases[phase]();
