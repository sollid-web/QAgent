/**
 * Browser smoke pass on a local chain: the four checks before going live.
 *
 *   ./scripts/smoke.sh            (starts anvil, deploys, builds the web app, runs this, cleans up)
 *
 * Or, with anvil on :8545 (vault deployed by `make deploy-vault-local`) and the app on :3100:
 *   cd web && npx tsx e2e/smoke.ts
 *
 * 1. Merchant: batch redemption (chunks of 20 → one tx each), settled/already/refused/expired states, tx links.
 * 2. Network: the once-per-session switch prompt and the "Switch to …" button, with a mock wallet.
 * 3. /try: "Load Sample Offline Authorization" → lifecycle, digest match, simulation labels, payload inspector.
 * 4. Rules: two-step "Revoke rider key permanently", the revoked state, and named errors.
 * 5. Merchant: a busy relayer keeps vouchers queued, the queue survives a reload, SettlementRejected → rejected with the reason.
 * 6. Errors: a wallet with no gas gets the faucet link.
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { encodeVoucher, qagentVaultAbi, randomId, redeemBatchArgs, signVoucher } from "@aevum-kit/aevum";

import { looksTechnical } from "../src/lib/errors";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const RPC = process.env.RPC ?? "http://127.0.0.1:8545";
const VAULT = getAddress(process.env.VAULT ?? "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512");
const TOKEN = getAddress(process.env.TOKEN ?? "0x5FbDB2315678afecb367f032d93F642f64180aa3");
const OWNER = getAddress("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"); // anvil 0, unlocked
const RIDER = privateKeyToAccount("0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356"); // anvil 7
const MERCHANT = getAddress("0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"); // anvil 9
const CHROME = process.env.CHROME_PATH; // optional: use an installed Chrome instead of Playwright's

const pub = createPublicClient({ chain: foundry, transport: http(RPC) });
const owner = createWalletClient({ chain: foundry, transport: http(RPC), account: OWNER });

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

/** An EIP-1193 wallet in the page: owner account, starts on `startChain`, forwards everything else to anvil. */
function mockWallet(startChain: number, rejectFirstSwitch: boolean, noGas = false, rejectTx = false) {
  return `(() => {
    const RPC = ${JSON.stringify(RPC)};
    let chainId = Number(sessionStorage.getItem("mock:chain") || ${startChain}); // a wallet keeps its chain across page loads
    // Decline only the very first switch request (the auto-prompt), even across reloads.
    let rejectNext = ${rejectFirstSwitch} && !sessionStorage.getItem("mock:declined");
    const listeners = {};
    window.__switchCalls = 0;
    const emit = (ev, v) => (listeners[ev] || []).forEach((f) => f(v));
    const provider = {
      isMetaMask: true,
      on: (ev, f) => ((listeners[ev] = listeners[ev] || []).push(f), provider),
      removeListener: (ev, f) => (listeners[ev] = (listeners[ev] || []).filter((x) => x !== f), provider),
      async request({ method, params }) {
        if (method === "eth_requestAccounts" || method === "eth_accounts") return [${JSON.stringify(OWNER)}];
        if (method === "eth_chainId") return "0x" + chainId.toString(16);
        if (method === "net_version") return String(chainId);
        if (method === "wallet_requestPermissions" || method === "wallet_getPermissions") return [{ parentCapability: "eth_accounts" }];
        if (method === "wallet_switchEthereumChain") {
          window.__switchCalls++;
          if (rejectNext) { rejectNext = false; sessionStorage.setItem("mock:declined", "1"); const e = new Error("User rejected the request."); e.code = 4001; throw e; }
          chainId = parseInt(params[0].chainId, 16);
          sessionStorage.setItem("mock:chain", String(chainId));
          emit("chainChanged", "0x" + chainId.toString(16));
          return null;
        }
        if (method === "wallet_addEthereumChain") return null;
        if (${rejectTx} && method === "eth_sendTransaction") { const e = new Error("User rejected the request."); e.code = 4001; throw e; }
        if (${noGas} && method === "eth_sendTransaction") { const e = new Error("insufficient funds for gas * price + value: have 0 want 21000000000000"); e.code = -32000; throw e; }
        const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }) });
        const body = await res.json();
        if (body.error) { const e = new Error(body.error.message); e.code = body.error.code; e.data = body.error.data; throw e; }
        return body.result;
      },
    };
    window.__setChainSilently = (n) => { chainId = n; sessionStorage.setItem("mock:chain", String(n)); }; // like a per-site network change that fires no event
    window.ethereum = provider;
    const info = { uuid: "0d9c1d6e-0000-4000-8000-00000000qa01", name: "MetaMask", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", rdns: "io.metamask" };
    const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
  })();`;
}

/** The mock wallet is often picked up straight away (wagmi reconnects injected wallets); otherwise connect through the modal. */
async function connect(page: Page) {
  const btn = page.getByRole("button", { name: /^connect$/i }).first();
  if (!(await btn.isVisible().catch(() => false))) return;
  await btn.click();
  await page.getByText(/^(MetaMask|Browser Wallet|Injected)$/i).first().click();
  await page.waitForTimeout(1500);
}

async function newPage(browser: Browser, opts: { wallet?: { chain: number; rejectFirstSwitch: boolean; noGas?: boolean; rejectTx?: boolean } } = {}) {
  const ctx: BrowserContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  if (opts.wallet) await ctx.addInitScript(mockWallet(opts.wallet.chain, opts.wallet.rejectFirstSwitch, opts.wallet.noGas, opts.wallet.rejectTx));
  // The smoke build points at an agent that isn't there; sections that need answers route it themselves.
  await ctx.route("http://agent.invalid/**", (r) => r.abort("connectionrefused"));
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Every section ends with the error audit: whatever problem is on screen must be in plain words with a next step.
  const close = ctx.close.bind(ctx);
  ctx.close = async (...a: Parameters<BrowserContext["close"]>) => {
    for (const p of ctx.pages()) await audit(p, new URL(p.url()).pathname);
    return close(...a);
  };
  return { ctx, page, errors };
}

/** Words that tell a person what to do next. An error without one is a dead end. */
const NEXT_STEP = /try|tap|ask|check|switch|connect|get |wait|open|enter|use |refresh|reload|nothing (to do|was)|deposit|raise|lower|top up|register|approve|sign|copy|pick|make|don.t accept|resume|tell|redeem|reconnect|scan|paste|send|stay(s)? queued|faucet|→/i;

/** What a person sees as a problem on this page right now: error notes, alerts and red toasts. */
async function problemsOnScreen(page: Page): Promise<string[]> {
  const t = await page.locator(".err:visible, [role=alert]:visible, .toast.bad:visible").allInnerTexts().catch(() => [] as string[]);
  return [...new Set(t.map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))];
}

/** The error audit: no technical text, and every problem says what to do. */
async function audit(page: Page, where: string, opts: { expect?: RegExp } = {}) {
  const shown = await problemsOnScreen(page);
  const technical = shown.filter(looksTechnical);
  const deadEnds = shown.filter((t) => !NEXT_STEP.test(t));
  if (opts.expect) check(`${where}: explains it`, shown.some((t) => opts.expect!.test(t)), shown.join(" | ").slice(0, 200) || "nothing shown");
  check(`${where}: errors in plain words (${shown.length} on screen)`, technical.length === 0, technical.join(" | ").slice(0, 200));
  check(`${where}: every error says what to do`, deadEnds.length === 0, deadEnds.join(" | ").slice(0, 200));
}

/* ------------------------------------------------------------------ */

async function setupLine() {
  const send = async (functionName: string, args: unknown[]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hash = await owner.writeContract({ address: VAULT, abi: qagentVaultAbi, functionName: functionName as any, args: args as any });
    await pub.waitForTransactionReceipt({ hash });
  };
  const line = (await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "lines", args: [MERCHANT] })) as unknown as readonly unknown[];
  if (line[0] === "0x0000000000000000000000000000000000000000") {
    const block = await pub.getBlock();
    await send("openLine", [MERCHANT, RIDER.address, 10_000_000n, block.timestamp + 2n * 86400n]);
  }
  const l = (await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "lines", args: [MERCHANT] })) as unknown as readonly [Address, bigint, bigint, bigint, bigint, boolean];
  return { lineId: Number(l[4]), expiresAt: Number(l[1]) };
}

async function merchantBatch(browser: Browser) {
  console.log("\n1. Merchant: batch redemption");
  const { lineId, expiresAt } = await setupLine();
  const now = Math.floor(Date.now() / 1000);
  const mk = (amount: bigint, validBefore = expiresAt) =>
    signVoucher(RIDER, { chainId: 31337, vault: VAULT, merchant: MERCHANT, amount, lineId, validBefore, now });

  // 21 small vouchers (two chunks: 20 + 1), one that expires soon, and one redeemed behind the merchant's back.
  const many = await Promise.all(Array.from({ length: 21 }, () => mk(10_000n)));
  const soon = await mk(20_000n, now + 25);
  const sneaky = await mk(30_000n);

  const { ctx, page, errors } = await newPage(browser);
  await page.goto(`${BASE}/merchant`);
  await page.waitForTimeout(1500);
  const meInput = page.locator("input[placeholder='0x…']").first();
  await meInput.fill(MERCHANT);
  await page.waitForTimeout(3000); // saves the line while online
  check("line saved while online", (await page.locator("text=Safe to accept now").count()) > 0);

  await ctx.setOffline(true);
  let accepted = 0;
  let soonReason = "";
  for (const v of [...many, soon, sneaky]) {
    if (!(await page.locator("textarea").isVisible())) await page.locator("summary", { hasText: "Paste it" }).click();
    await page.locator("textarea").fill(encodeVoucher(v));
    await page.getByRole("button", { name: "Check code" }).click();
    await page.waitForTimeout(250);
    const acceptBtn = page.getByRole("button", { name: "Accept", exact: true });
    if (await acceptBtn.count()) {
      await acceptBtn.click();
      accepted++;
    } else {
      if (v === soon) soonReason = (await page.locator("main").innerText()).split("\n").find((l) => /expire|time|window|before/i.test(l)) ?? "(no reason shown)";
      await page.getByRole("button", { name: /cancel|back|scan another|try another/i }).first().click().catch(() => undefined);
    }
    await page.waitForTimeout(150);
  }
  check("22 good vouchers accepted offline", accepted === 22, `${accepted}`);
  check("voucher expiring too soon to redeem safely is refused at the counter", soonReason !== "", soonReason.slice(0, 120));

  // Someone else redeems "sneaky" first: the merchant should see it as already paid, not as an error.
  const r = await owner.writeContract({ address: VAULT, abi: qagentVaultAbi, functionName: "redeem", args: [
    { merchant: sneaky.merchant, amount: sneaky.amount, voucherId: sneaky.voucherId, issuedAt: BigInt(sneaky.issuedAt), lineId: BigInt(sneaky.lineId), validAfter: BigInt(sneaky.validAfter), validBefore: BigInt(sneaky.validBefore) },
    sneaky.signature,
  ] as never });
  await pub.waitForTransactionReceipt({ hash: r });

  const before = await pub.getTransactionCount({ address: getAddress("0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc") }); // relayer (anvil 5)
  await ctx.setOffline(false);
  await page.waitForTimeout(12_000); // auto-redeem on reconnect
  const after = await pub.getTransactionCount({ address: getAddress("0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc") });
  const text = await page.locator("main").innerText();
  check("one transaction per chunk of 20 (2 for 21 vouchers)", after - before === 2, `relayer sent ${after - before}`);
  check("settled vouchers shown as paid", /settled|paid/i.test(text));
  check("voucher redeemed elsewhere shown as already paid, not failed", !/rejected[^\n]*0\.03/i.test(text));
  const links = await page.locator("a[href*='/tx/']").count();
  check("transaction links shown", links > 0, `${links} links`);
  const bal = (await pub.readContract({ address: TOKEN, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [MERCHANT] })) as bigint;
  check("merchant received 0.21 (+0.03 redeemed elsewhere)", bal >= 240_000n, `${Number(bal) / 1e6} tUSD8`);
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.screenshot({ path: "e2e/out-merchant.png", fullPage: true });
  await ctx.close();
}

async function networkSwitch(browser: Browser) {
  console.log("\n2. Network: switch prompt and button");
  const { ctx, page, errors } = await newPage(browser, { wallet: { chain: 1, rejectFirstSwitch: true } });
  await page.goto(`${BASE}/rules`);
  await page.waitForTimeout(1500);
  await connect(page);
  await page.waitForTimeout(2000);
  const calls1 = await page.evaluate(() => (window as unknown as { __switchCalls: number }).__switchCalls);
  check("auto-prompt fired once when connected on the wrong chain", calls1 === 1, `${calls1} calls`);
  const btn = page.getByRole("button", { name: /^Switch to /i }).first();
  check("'Switch to …' button shown after the user declined", (await btn.count()) > 0);
  await page.reload();
  await page.waitForTimeout(2500);
  const calls2 = await page.evaluate(() => (window as unknown as { __switchCalls: number }).__switchCalls);
  check("no second auto-prompt in the same session", calls2 === 0, `${calls2} calls after reload`);
  if (await btn.count()) {
    await btn.click();
    await page.waitForTimeout(1500);
  }
  const chain = await page.evaluate(() => (window as unknown as { ethereum: { request: (a: { method: string }) => Promise<string> } }).ethereum.request({ method: "eth_chainId" }));
  check("button switches the wallet to the app's chain", parseInt(chain, 16) === 31337, `now ${parseInt(chain, 16)}`);
  // Detection without any action: on Home, a wallet that moves chain without an event is caught when the tab regains focus.
  await page.goto(`${BASE}/`);
  await page.waitForTimeout(2500);
  check("Home: no banner while on the right chain", (await page.getByRole("button", { name: /^Switch to /i }).count()) === 0);
  await page.evaluate(() => (window as unknown as { __setChainSilently: (n: number) => void }).__setChainSilently(56));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(2000);
  check("Home: wrong chain detected within 2s, no transaction attempted", (await page.getByRole("button", { name: /^Switch to /i }).count()) > 0);
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await ctx.close();

  // A fresh session that connects on the wrong chain: the prompt comes by itself on Home, before anything else.
  const fresh = await newPage(browser, { wallet: { chain: 56, rejectFirstSwitch: true } });
  await fresh.page.goto(`${BASE}/`);
  await fresh.page.waitForTimeout(1000);
  await connect(fresh.page);
  await fresh.page.waitForTimeout(3000);
  const n = await fresh.page.evaluate(() => (window as unknown as { __switchCalls: number }).__switchCalls);
  check("fresh connect on Home: switch prompted within 3s, before any action", n === 1, `${n} prompt(s)`);
  check("fresh connect on Home: banner shown after declining", (await fresh.page.getByRole("button", { name: /^Switch to /i }).count()) > 0);
  await fresh.ctx.close();

  const late = await newPage(browser);
  await late.page.goto(`${BASE}/`);
  await late.page.getByRole("button", { name: /^Connect$/i }).click();
  check("mobile with no injected provider shows wallet-app instructions", (await late.page.getByRole("link", { name: /Open in MetaMask/ }).count()) === 1);
  await late.page.getByRole("button", { name: "Not now" }).click();
  await late.page.evaluate(() => {
    const listeners: Record<string, ((value: unknown) => void)[]> = {};
    const provider = {
      isMetaMask: true,
      on(event: string, listener: (value: unknown) => void) {
        listeners[event] = [...(listeners[event] ?? []), listener];
        return provider;
      },
      removeListener(event: string, listener: (value: unknown) => void) {
        listeners[event] = (listeners[event] ?? []).filter((item) => item !== listener);
        return provider;
      },
      async request({ method }: { method: string }) {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return ["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"];
        if (method === "eth_chainId") return "0x7a69";
        return null;
      },
    };
    Object.assign(window, { ethereum: provider });
    window.dispatchEvent(new Event("ethereum#initialized"));
    window.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", {
        detail: {
          info: { uuid: "late-wallet-test", name: "MetaMask", icon: "", rdns: "io.metamask" },
          provider,
        },
      }),
    );
  });
  await late.page.getByRole("button", { name: /^Connect$/i }).click();
  await late.page.getByText(/MetaMask|Injected/i).first().waitFor({ timeout: 3_000 });
  check("late-injected wallet is selectable without a page reload", (await late.page.getByRole("link", { name: /Open in MetaMask/ }).count()) === 0);
  check("no page errors after wallet injection", late.errors.length === 0, late.errors.slice(0, 2).join(" | "));
  await late.ctx.close();
}

async function trySample(browser: Browser) {
  console.log("\n3. /try: sample offline authorization");
  const { ctx, page, errors } = await newPage(browser);
  let rpcRequests = 0;
  page.on("request", (request) => {
    if (request.url().startsWith(RPC)) rpcRequests++;
  });
  await page.goto(`${BASE}/try`);
  await page.waitForTimeout(2500);
  check("read-only connection indicator confirms an active chain", await page.locator(".network-status.connected").count() === 1);
  await page.route("https://rpc-test.qday.info/**", (route) => route.abort());
  await page.getByRole("button", { name: /Bank Details Changed/ }).click();
  await page.getByRole("heading", { name: "Live RPC unavailable; cached proof ready" }).waitFor({ timeout: 8_000 });
  const cachedProof = page.locator(".revert-proof");
  check("attack remains judge-playable on RPC failure using cached proof", (await cachedProof.innerText()).includes("UnknownPayee"));
  check(
    "cached attack proof links to the mined revert",
    (await cachedProof.getByRole("link").getAttribute("href"))?.includes(
      "0x10599278717fb7f41fddc8a2172ab73ffdea364fc5213d889a4e03bb97088f47",
    ) ?? false,
  );
  await page.unroute("https://rpc-test.qday.info/**");
  const airplaneMode = page.getByRole("checkbox", { name: "Simulate Airplane Mode" });
  check("airplane mode starts disconnected", await airplaneMode.isChecked());
  rpcRequests = 0;
  await page.getByRole("button", { name: "Sign & Check Sample Offline" }).click();
  await page.waitForTimeout(1000);
  check("offline sample makes no RPC calls", rpcRequests === 0, `${rpcRequests} request(s)`);
  check("offline sample says its live checks were skipped", /Airplane Mode was active/.test(await page.locator("main").innerText()));
  await airplaneMode.uncheck();
  await page.getByRole("button", { name: "Sign Sample + Live Checks" }).click();
  await page.waitForTimeout(5000);
  const t = await page.locator("main").innerText();
  check("lifecycle: signed → queued → relayed → settled", /Signed offline/.test(t) && /Stored \/ queued/.test(t) && /Relayed/.test(t) && /Settled/.test(t));
  check("digest matches the contract's voucherDigest()", /voucherDigest\(\)[\s\S]{0,80}same digest/.test(t));
  check("dry-run explains LineNotOpen", /LineNotOpen/.test(t));
  check("SIMULATION / (simulated) labels", /SIMULATION/.test(t) && /\(simulated\)/.test(t));
  for (const f of ["QR", "EIP-712", "domain", "types", "message", "digest", "signer", "calldata"]) check(`inspector shows ${f}`, new RegExp(f, "i").test(t));
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.screenshot({ path: "e2e/out-try.png", fullPage: true });
  await ctx.close();
}

const pubClientLine = (m: Address) => pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "lines", args: [m] });

async function rulesRevoke(browser: Browser) {
  console.log("\n4. Rules: revoke rider key, named errors");
  const target = privateKeyToAccount(`0x${randomId().slice(2)}` as Hex).address;
  const { ctx, page, errors } = await newPage(browser, { wallet: { chain: 31337, rejectFirstSwitch: false } });
  await page.goto(`${BASE}/rules`);
  await page.waitForTimeout(1500);
  await connect(page);
  await page.waitForTimeout(2000);
  const input = page.getByLabel("Merchant or rider key address");
  await input.fill(target);
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Revoke rider key permanently" }).click();
  check("asks to confirm first", (await page.getByRole("alertdialog").count()) === 1);
  await page.getByRole("button", { name: "Yes, revoke permanently" }).click();
  await page.waitForTimeout(4000);
  const onchain = await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [target] });
  check("revoked on-chain", onchain === true);
  check("page shows the permanently revoked state", (await page.locator("text=permanently revoked").count()) > 0);
  check("revoke button gone once revoked", (await page.getByRole("button", { name: "Revoke rider key permanently" }).count()) === 0);
  const approve = page.getByRole("button", { name: "Approve rider key" });
  await approve.click();
  await page.waitForTimeout(2500);
  const err = await page.locator("[role=alert]").allInnerTexts();
  check("approving a revoked key explains why it failed", err.some((e) => /revoked/i.test(e)), err.join(" | ").slice(0, 160));

  // An action the owner can't afford: open a line bigger than the free balance → an explained error.
  const merchant2 = privateKeyToAccount(`0x${randomId().slice(2)}` as Hex).address;
  await page.locator("input[placeholder='0x… fuel station']").fill(merchant2);
  await page.locator("input[placeholder^='Paste from the Pay page']").fill(RIDER.address);
  await page.locator("input[placeholder^='up to']").fill("100000");
  await page.getByRole("button", { name: /open line/i }).first().click();
  await page.waitForTimeout(2500);
  const err2 = (await page.locator("[role=alert]").allInnerTexts()).join(" | ");
  check("too-large line gives a plain error", err2.length > 0, err2.slice(0, 160));
  // A passkey rider, as "Copy key" on the Pay page gives it: the owner pastes it and opens a line, in the app.
  const { P256 } = await import("ox");
  const pkPoint = P256.getPublicKey({ privateKey: P256.randomPrivateKey() });
  const pkText = `0x${pkPoint.x.toString(16).padStart(64, "0")}${pkPoint.y.toString(16).padStart(64, "0")}`;
  const shop = privateKeyToAccount(`0x${randomId().slice(2)}` as Hex).address;
  await page.locator("input[placeholder='0x… fuel station']").fill(shop);
  await page.locator("input[placeholder^='Paste from the Pay page']").fill(pkText);
  await page.locator("input[placeholder^='up to']").fill("0.5");
  await page.waitForTimeout(1500);
  const openBtn = page.getByRole("button", { name: /Register the rider's passkey and open line/ });
  check("passkey key accepted in the owner's form", (await openBtn.count()) === 1);
  if (await openBtn.count()) await openBtn.click();
  await page.waitForTimeout(6000);
  const shopLine = (await pubClientLine(shop)) as unknown as readonly [Address, bigint, bigint];
  const { passkeyAddress } = await import("@aevum-kit/aevum");
  check("line opened for the passkey rider from the app", shopLine[2] === 500_000n && shopLine[0] === passkeyAddress(`0x${pkText.slice(2, 66)}`, `0x${pkText.slice(66)}`), `line ${shopLine[2]} · on screen: ${(await problemsOnScreen(page)).join(" | ").slice(0, 200)}`);
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.screenshot({ path: "e2e/out-rules.png", fullPage: true });
  await ctx.close();
}

async function merchantRecovery(browser: Browser) {
  console.log("\n5. Merchant: busy relayer, reload, rejected in a batch");
  const { lineId, expiresAt } = await setupLine();
  const now = Math.floor(Date.now() / 1000);
  const mk = (amount: bigint) => signVoucher(RIDER, { chainId: 31337, vault: VAULT, merchant: MERCHANT, amount, lineId, validBefore: expiresAt, now });
  const ok1 = await mk(11_000n);
  const bad = await mk(12_000n);

  const { ctx, page, errors } = await newPage(browser);
  await page.goto(`${BASE}/merchant`);
  await page.waitForTimeout(1500);
  await page.locator("input[placeholder='0x…']").first().fill(MERCHANT);
  await page.waitForTimeout(3000);

  // The relayer is busy: every voucher comes back "already being redeemed".
  let busyCalls = 0;
  await page.route("**/api/redeem", (route) => {
    busyCalls++;
    return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ results: [{ status: "refused", reason: "This voucher is already being redeemed." }, { status: "refused", reason: "This voucher is already being redeemed." }] }) });
  });
  await ctx.setOffline(true);
  for (const v of [ok1, bad]) {
    if (!(await page.locator("textarea").isVisible())) await page.locator("summary", { hasText: "Paste it" }).click();
    await page.locator("textarea").fill(encodeVoucher(v));
    await page.getByRole("button", { name: "Check code" }).click();
    await page.waitForTimeout(250);
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await page.waitForTimeout(150);
  }
  await ctx.setOffline(false);
  await page.waitForTimeout(4000);
  let text = await page.locator("main").innerText();
  check("busy relayer: vouchers stay queued, not rejected", /to redeem/.test(text) && !/rejected/i.test(text));
  check("busy relayer: the reason is shown", /already being redeemed/i.test(text));

  // Reload mid-flow (relayer still busy): the queue is still there, and the phone tries again without a tap.
  const before = busyCalls;
  await page.reload();
  await page.waitForTimeout(3000);
  text = await page.locator("main").innerText();
  check("queue survives a reload", (text.match(/to redeem/g) ?? []).length >= 2 || /Redeem 2/.test(text));
  check("after a failed try, it retries by itself", busyCalls > before, `${busyCalls - before} retries`);
  await page.unroute("**/api/redeem");

  // A real mixed batch on-chain: ok1 is valid, "bad" has a broken signature (same voucherId), so the
  // vault settles one and skips the other with SettlementRejected. Hand the merchant that transaction.
  const forged = { ...bad, amount: bad.amount + 1n };
  const mixed = await owner.writeContract({ address: VAULT, abi: qagentVaultAbi, functionName: "redeemBatch", args: redeemBatchArgs([ok1, forged]) as never });
  await pub.waitForTransactionReceipt({ hash: mixed });
  await page.route("**/api/redeem", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ hash: mixed, results: [{ status: "submitted" }, { status: "submitted" }] }) }),
  );
  await page.getByRole("button", { name: /^Redeem/ }).first().click();
  await page.waitForTimeout(8000);
  text = await page.locator("main").innerText();
  check("SettlementRejected → shown as rejected", /rejected/i.test(text));
  { const why = text.split("\n").find((l) => /^Not settled:/.test(l)) ?? ""; check("rejection gives the vault's reason", why.length > 14, why.slice(0, 140)); }
  check("the good voucher still settled", /settled|paid/i.test(text));
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.screenshot({ path: "e2e/out-merchant-recovery.png", fullPage: true });
  await ctx.close();
}

async function faucetLink(browser: Browser) {
  console.log("\n6. Errors: no gas → faucet link");
  const { ctx, page, errors } = await newPage(browser, { wallet: { chain: 31337, rejectFirstSwitch: false, noGas: true } });
  await page.goto(`${BASE}/rules`);
  await page.waitForTimeout(1500);
  await connect(page);
  await page.waitForTimeout(2000);
  const someone = privateKeyToAccount(`0x${randomId().slice(2)}` as Hex).address;
  await page.getByLabel("Merchant or rider key address").fill(someone);
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Approve rider key" }).click();
  await page.waitForTimeout(2500);
  const note = (await page.locator("[role=alert]").allInnerTexts()).join(" | ");
  check("explains there's no gas", /tQDAY|gas/i.test(note), note.slice(0, 140));
  const link = page.locator("[role=alert] a[href*='faucet']");
  check("offers the faucet link", (await link.count()) > 0, (await link.first().getAttribute("href").catch(() => "")) ?? "");
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await ctx.close();
}

/** Breaks things on purpose (servers down, busy, broken; wallet says no) and audits what the person sees. */
async function errorAudit(browser: Browser) {
  console.log("\n7. Every error: plain words + what to do");

  // Agent down: Home's log and the Evidence page.
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(`${BASE}/`);
    await page.waitForTimeout(6000);
    await audit(page, "agent down → Home", { expect: /agent/i });
    await page.goto(`${BASE}/evidence`);
    await page.waitForTimeout(6000);
    await audit(page, "agent down → Evidence", { expect: /agent/i });
    await ctx.close();
  }

  // Ask QAgent when the agent is down, busy, broken, or answers with a raw database error.
  const answers: [string, (r: import("playwright").Route) => Promise<void>, RegExp][] = [
    ["agent unreachable", (r) => r.abort("connectionrefused"), /Couldn't reach the agent/],
    ["agent busy (429)", (r) => r.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "rate limited" }) }), /busy/],
    ["agent crashed (500, HTML page)", (r) => r.fulfill({ status: 500, contentType: "text/html", body: "<html>Internal Server Error</html>" }), /having a problem/],
    ["agent database error (500, D1_ERROR)", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "D1_ERROR: no such table: invoices: SQLITE_ERROR" }) }), /having a problem/],
    ["agent out of date (404)", (r) => r.fulfill({ status: 404, contentType: "text/plain", body: "Not found" }), /out of date/],
  ];
  for (const [name, handler, want] of answers) {
    const { ctx, page, errors } = await newPage(browser);
    await ctx.route("http://agent.invalid/api/ask", handler);
    await page.goto(`${BASE}/`);
    await page.waitForTimeout(2000);
    const ask = page.locator("section[aria-label='Ask QAgent'] input.field");
    if ((await ask.count()) === 0) {
      check(`Ask: ${name}`, false, "Ask box not on Home");
      await ctx.close();
      continue;
    }
    await ask.fill("Pay Mama Nkechi 0.2 for the rice");
    await ask.press("Enter");
    await page.waitForTimeout(2500);
    await audit(page, `Ask, ${name}`, { expect: want });
    check(`Ask, ${name}: no page errors`, errors.length === 0, errors.slice(0, 2).join(" | "));
    await ctx.close();
  }

  // Plain-words rules when the agent answers garbage.
  {
    const { ctx, page } = await newPage(browser, { wallet: { chain: 31337, rejectFirstSwitch: false } });
    await ctx.route("http://agent.invalid/api/plan", (r) => r.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad gateway</html>" }));
    await page.goto(`${BASE}/rules`);
    await page.waitForTimeout(1500);
    await connect(page);
    const box = page.locator("textarea.field").first();
    if (await box.count()) {
      await box.fill("Pause the agent");
      await page.getByRole("button", { name: "Show me the changes" }).click();
      await page.waitForTimeout(2500);
      await audit(page, "Rules in plain words, agent broken", { expect: /agent/i });
    } else check("Rules in plain words box present", false);
    await ctx.close();
  }

  // The wallet says no.
  {
    const { ctx, page } = await newPage(browser, { wallet: { chain: 31337, rejectFirstSwitch: false, rejectTx: true } });
    await page.goto(`${BASE}/rules`);
    await page.waitForTimeout(1500);
    await connect(page);
    await page.waitForTimeout(1500);
    await page.getByLabel("Merchant or rider key address").fill(privateKeyToAccount(`0x${randomId().slice(2)}` as Hex).address);
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Approve rider key" }).click();
    await page.waitForTimeout(2500);
    await audit(page, "wallet declined", { expect: /cancelled.*Nothing was sent/ });
    await ctx.close();
  }

  // The chain's RPC is down: pages that read the vault.
  for (const path of ["/activity", "/merchant", "/rider", "/rules"]) {
    const { ctx, page } = await newPage(browser, { wallet: { chain: 31337, rejectFirstSwitch: false } });
    await ctx.route(`${RPC}/**`, (r) => r.abort("connectionrefused"));
    await ctx.route(RPC, (r) => r.abort("connectionrefused"));
    await page.goto(`${BASE}${path}`);
    await page.waitForTimeout(9000);
    // Pages that read the chain as soon as they open must say so; the rider's page only reads once a merchant is entered.
    await audit(page, `network down → ${path}`, path === "/rider" ? {} : { expect: /Couldn't reach/ });
    await ctx.close();
  }

  // A merchant pastes something that isn't a voucher.
  {
    const { ctx, page } = await newPage(browser);
    await page.goto(`${BASE}/merchant`);
    await page.waitForTimeout(1500);
    await page.locator("input.field").first().fill(MERCHANT);
    await page.waitForTimeout(2500);
    const code = page.locator("input[placeholder='qav1.…'], textarea[placeholder='qav1.…']").first();
    if (await code.count()) {
      await page.getByText("Got the code by message? Paste it").click();
      await code.fill("hello this is not a voucher");
      await code.press("Enter").catch(() => {});
      await page.getByRole("button", { name: /check|accept|read/i }).first().click().catch(() => {});
      await page.waitForTimeout(1500);
      await audit(page, "not a voucher", { expect: /voucher|code/i });
    } else check("voucher paste box present", false);
    await ctx.close();
  }
}

/** The lost-phone switch: what's at risk, one tap to shut the key off, and merchants get warned. */
async function riderPhones(browser: Browser) {
  console.log("\n8. Riders' phones: the lost-phone switch");
  const rider = privateKeyToAccount(generatePrivateKey());
  const shop = privateKeyToAccount(generatePrivateKey()).address;
  const block = await pub.getBlock();
  const hash = await owner.writeContract({ address: VAULT, abi: qagentVaultAbi, functionName: "openLine", args: [shop, rider.address, 1_500_000n, block.timestamp + 2n * 86400n] });
  await pub.waitForTransactionReceipt({ hash });

  const { ctx, page, errors } = await newPage(browser, { wallet: { chain: 31337, rejectFirstSwitch: false } });
  await page.goto(`${BASE}/rules`);
  await page.waitForTimeout(1500);
  await connect(page);
  const card = page.locator("#riders");
  const row = card.locator("li", { hasText: short(rider.address) });
  await row.waitFor({ timeout: 20_000 }).catch(() => {});
  let text = (await row.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("each rider key shows what it could still spend", /1\.50? tUSD8 spendable on 1 line/.test(text), text.slice(0, 160));
  await row.getByRole("button", { name: "This rider lost their phone" }).click();
  text = (await row.innerText()).replace(/\s+/g, " ");
  check("before shutting it off, says exactly what's still at risk and until when", /could still spend up to 1\.50? tUSD8/.test(text) && /until/.test(text), text.slice(0, 200));
  await row.getByRole("button", { name: "Yes, shut this key off" }).click();
  await page.waitForTimeout(4000);
  const revoked = await pub.readContract({ address: VAULT, abi: qagentVaultAbi, functionName: "issuerRevoked", args: [rider.address] });
  check("one tap revokes the key on-chain", revoked === true);
  text = (await row.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("afterwards: reported lost, with what's still spendable", /Reported lost\. Still spendable: 1\.50? tUSD8 on 1 line/.test(text), text.slice(0, 200));
  check("no new line can be opened for it", await pub
    .simulateContract({ account: OWNER, address: VAULT, abi: qagentVaultAbi, functionName: "openLine", args: [privateKeyToAccount(generatePrivateKey()).address, rider.address, 1n, block.timestamp + 86400n] })
    .then(() => false, () => true));
  check("no page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.screenshot({ path: "e2e/out-riders.png", fullPage: true });
  await ctx.close();

  // The merchant on that line is warned the next time its phone is online.
  const m = await newPage(browser);
  await m.page.goto(`${BASE}/merchant`);
  await m.page.waitForTimeout(1500);
  await m.page.locator("input[placeholder='0x…']").first().fill(shop);
  await m.page.getByRole("button", { name: /Save line|Refresh line/ }).click();
  await m.page.waitForTimeout(3000);
  check("the merchant's phone warns that the rider's phone was reported lost", /reported this line.s rider phone lost/.test(await m.page.locator("main").innerText()));
  await m.ctx.close();
}

/** Approval alerts: owner-only, and a browser that can't do push gets told plainly. */
async function ownerAlerts(browser: Browser) {
  console.log("\n9. Owner alerts on the phone");
  const key = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
  for (const asOwner of [false, true]) {
    const { ctx, page, errors } = await newPage(browser, asOwner ? { wallet: { chain: 31337, rejectFirstSwitch: false } } : {});
    await ctx.grantPermissions(["notifications"], { origin: BASE });
    await ctx.route("http://agent.invalid/api/push/key", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ publicKey: key }) }));
    await page.goto(`${BASE}/`);
    await page.waitForTimeout(1500);
    if (asOwner) await connect(page);
    await page.waitForTimeout(1500);
    const btn = page.getByRole("button", { name: "Notify me on this phone when something needs me" });
    const visible = await btn.isVisible().catch(() => false);
    if (!asOwner) {
      check("alerts: visitors see why they can't turn them on", visible && (await btn.isDisabled()) && (await page.getByText("Connect the owner wallet to turn alerts on.").isVisible()));
    } else {
      check("alerts: the owner can turn them on", visible && (await btn.isEnabled()));
      // Headless Chromium has no push service, so subscribing fails: the error must still be plain.
      await btn.click();
      await page.waitForTimeout(4000);
      await audit(page, "alerts: browser without push", { expect: /notifications|Home Screen|Android/i });
    }
    check(`alerts (${asOwner ? "owner" : "visitor"}): no page errors`, errors.length === 0, errors.slice(0, 2).join(" | "));
    await ctx.close();
  }
}

/* ------------------------------------------------------------------ */

const only = process.argv[2];
const browser = await chromium.launch(CHROME ? { executablePath: CHROME, args: ["--no-sandbox"] } : {});
try {
  if (!only || only === "try") await trySample(browser);
  if (!only || only === "network") await networkSwitch(browser);
  if (!only || only === "rules") await rulesRevoke(browser);
  if (!only || only === "merchant") await merchantBatch(browser);
  if (!only || only === "recovery") await merchantRecovery(browser);
  if (!only || only === "faucet") await faucetLink(browser);
  if (!only || only === "errors") await errorAudit(browser);
  if (!only || only === "riders") await riderPhones(browser);
  if (!only || only === "alerts") await ownerAlerts(browser);
} catch (e) {
  failures++;
  console.error("\n✗ crashed:", (e as Error).message);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) failed. Screenshots: web/e2e/out-*.png` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
