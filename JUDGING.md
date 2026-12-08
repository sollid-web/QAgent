# QAgent: judging map

Where to find the evidence for each criterion of Aevum Builder Challenge #1. Every claim below points to code, a test or something you can open.

**In one line:** an AI agent that pays a business's suppliers in tUSD8 without being able to pay the wrong person, and offline vouchers that merchants can accept with no connection and are **guaranteed** to be paid.

**Tracks:** Native AI Assistants · Confirmation of Payee · Invoice Payments · Decentralized Payments

| | |
|---|---|
| Live app | https://qagent-testnet.vercel.app (start at [/try](https://qagent-testnet.vercel.app/try)) |
| Agent evidence | https://qagent-testnet.vercel.app/evidence (raw JSON: https://qagent.sollid.workers.dev/api/evidence) |
| Demo video | _added at submission_ |
| Vault on Aevum testnet | v3 (passkeys), **source verified on the explorer**: [`0xd3938c885348759723e5a8fa032c1ce4800c4562`](https://explorer-test.qday.info/address/0xd3938c885348759723e5a8fa032c1ce4800c4562#code), block 4817433 · v2 history: [`0xf2Ba…aB62`](https://explorer-test.qday.info/address/0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62) |
| Network | QDay Aevum testnet, chain 44005, tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` |

### Red team against the live AI and vault

We sent **18 poisoned invoices** through the deployed agent's live AI reader and asked the live vault whether it would pay: changed bank details, hidden HTML instructions, a fake system message, JSON injection, a Cyrillic look-alike name, CEO fraud, a fake refund, a Pidgin scam with pressure, base64-hidden instructions and more.

- The AI was **fooled into a wrong wallet 9 times**, and flagged 13 attacks as suspicious on its own.
- The vault **refused all 9**. **Times an attacker would have been paid: 0.**
- Both genuine invoices, one in English and one in **Nigerian Pidgin**, would be paid.

Full table: [docs/REDTEAM.md](docs/REDTEAM.md). Reproduce with `pnpm attack`. Try any invoice yourself on [/try](https://qagent-testnet.vercel.app/try): it uses the same live AI.

### Scale: 50 invoices at once

The agent's real API and engine, against the real vault on a chain with 2-second blocks: **50 invoices settled in 8.7 seconds, in one tick (345 payments a minute)**, all paid, none failed. Before batching it took 10 ticks, about 10 minutes. The vault's caps still hold inside a batch: the agent keeps running totals and holds back anything the vault would refuse. Details: [docs/LOAD.md](docs/LOAD.md). Reproduce with `cd agent && pnpm load`.

### When something goes wrong

- **Approval alerts on the owner's phone.** A notification when a payment waits for approval, when a payment to a swapped wallet is blocked, or when vouchers are redeemed unusually fast. Web Push encrypted by the agent itself (no third-party service), and only the vault owner can sign a phone up.
- **Lost-phone switch.** Rules → Riders' phones shows each rider key and what it could still spend. "This rider lost their phone" shuts the key off on-chain for good, the agent stops refilling its lines, the owner sees exactly what's still at risk and until when, and merchants on those lines are warned next time they're online.
- **Every error says what happened and what to do.** An end-to-end test breaks the network, the agent, the relayer and the wallet on purpose and fails if any screen shows technical text or a dead end.

### Live on Aevum: transactions you can open

| What happened | Transaction |
|---|---|
| (v2) The agent read invoice MNP-001, confirmed the payee name on-chain and paid Mama Nkechi Provisions 0.50 tUSD8 | [`0xb31e7edd…3200a37`](https://explorer-test.qday.info/tx/0xb31e7edd62c981ddcf72b0fa258b7d8fae916ec974d1236c1ab9778653200a37) |
| (v2) A rider signed a 0.20 tUSD8 voucher with the phone in airplane mode; the merchant accepted it offline and redeemed it later (`VoucherRedeemed`, line #4, which the agent opened itself) | [`0x4d6332b6…b1bf30f`](https://explorer-test.qday.info/tx/0x4d6332b6988f4d5be39c3fb514f27563e6c318cb14ca8dab0b1bbf934b1bf30f) |
| (v3) The agent got a loosely written message from the supplier; **an AI model (via Groq) read it** into invoice MNP-002, the vault confirmed the payee name, and the agent paid 0.40 tUSD8 by itself | [`0x8ea5989d…3aad91fb`](https://explorer-test.qday.info/tx/0x8ea5989d7f0f15b6855e68744b48e3d35722de577a99bfad06409ab93aad91fb) |
| (v3) A rider's **passkey** registered on-chain; the agent opened line #1 for it; the rider signed a voucher **with a fingerprint in airplane mode**; the merchant accepted it offline and redeemed it through the relayer | [`0xe4e8763a…3d1aac8`](https://explorer-test.qday.info/tx/0xe4e8763af6c2e366d7f21b1d2a60fb490be49cc1caa16fc425ad83d993d1aac8) |

The agent's own log of every decision, with reasons, is in the evidence JSON above.

---

**Fastest way in:** open the app's **Try it** page. No wallet needed: try to trick the agent against the live vault, then try to cheat an offline voucher.

## Innovation and originality (20)

- **Offline vouchers with a guarantee.** The other offline designs we found sign a payment on the phone and hope the money is still there at settlement. QAgent reserves money **per merchant** in the vault before any voucher exists, so a merchant can check a voucher on its own phone, with no connection, and know it will be paid. See [Offline vouchers](web/src/app/docs/page.tsx) on the Docs page and *Double spending offline* in [SECURITY.md](SECURITY.md).
- **An AI agent that manages credit, not just payments.** The agent keeps merchants' voucher lines open and topped up, replaces them when they end, and raises an alert on unusual voucher bursts, inside limits the owner sets on-chain (`LinePolicy`). [`agent/src/lines.ts`](agent/src/lines.ts)
- **Confirmation of Payee on-chain.** The invoice's payee name must match the name registered for the address, compared as a hash inside the vault. [`QAgentVault.check` / `pay`](contracts/src/QAgentVault.sol)

## Safety, trust and controls (15)

- **The vault is the authority, not the AI or the server.** Registered payees only, name match, each invoice once, max per payment, daily cap, owner approval above a threshold (lapsing after 7 days), pause. [`contracts/src/QAgentVault.sol`](contracts/src/QAgentVault.sol)
- **Defence in depth.** The daemon never holds the key; a separate signer signs only four vault functions, and only the exact call the dry run approved. [`agent/src/signer.ts`](agent/src/signer.ts)
- **Bounded worst cases** for a stolen agent key, server, rider phone or admin token, written down in [SECURITY.md](SECURITY.md).
- **Our own review, published:** six findings and how each was fixed, including one found by the invariant tests. [SECURITY.md → What our review found](SECURITY.md#what-our-review-found)
- **One box for plain language: "Ask QAgent".** Type or say it, in English or Pidgin: *"How much has the agent paid today?"*, *"Why was the last invoice refused?"*, *"Pay Mama Nkechi 0.15 for MNP-120"*, *"Abeg pause the agent"*. Questions are answered from the live vault and the agent's records; a payment request is checked against the live vault and only queued for the agent with the owner's token; rule changes become a proposal the owner signs. The model never moves money or changes rules by itself. [`agent/src/index.ts` → `ask`](agent/src/index.ts)
- **Ready for QDay's post-quantum move.** Signature checks are chosen per issuer (ECDSA or passkey today), so ML-DSA-65 accounts, planned for Aevum testnet in Q2 2027, slot in as one more key type; every key can be rotated without moving money, and voucher lines live at most three days. [SECURITY.md → Post-quantum readiness](SECURITY.md#post-quantum-readiness)
- **Rider keys in the phone's secure hardware.** Vouchers are signed with a passkey: the key never leaves the chip and each voucher needs the rider's fingerprint, face or screen lock. The vault verifies the WebAuthn P-256 signature on-chain and requires the user-verified flag. No app to install: it works in the phone's browser, with no signal. [`QAgentVault.verifyPasskey`](contracts/src/QAgentVault.sol) · [`packages/aevum/src/passkey.ts`](packages/aevum/src/passkey.ts)

## Technical quality and platform integration (15)

- **Tests:** 58 vault unit tests with **100% branch coverage**; 6 invariants over 128,000 random calls each; 39 agent tests including full runs against a local chain with the real contract. [Testing](SECURITY.md#testing)
- **Built for Aevum:** compiled for the Shanghai EVM and checked by `tools/check-shanghai.mjs`; legacy transactions; event reads chunked to Aevum's 1,000-block `getLogs` limit; tUSD8's EIP-3009 for gasless deposits; EIP-712 vouchers bound to chain and vault.
- **Every line is open source.** Contracts, agent, signer, web app and scripts are all in this repository, with no prebuilt binaries.
- **Runs in production runtimes:** the daemon and signer are Cloudflare Workers, tested in Cloudflare's own runtime against a chain; the web app is Next.js and works offline through a service worker.
- **CI** runs the contract, agent and web checks on every push. [`.github/workflows/ci.yml`](.github/workflows/ci.yml)

## Real-world utility (15)

- **Who it's for:** small businesses that pay suppliers and have staff spending in the field (delivery riders buying fuel, buyers at markets) where coverage drops.
- **What it replaces:** an AP clerk who could be tricked by a fake invoice, and cash floats handed to riders.
- **What's still needed for real use** is listed honestly: mainnet stablecoin and cash-out, audit, multisig owner, hardware-backed rider keys. [Docs → Limits and trade-offs](web/src/app/docs/page.tsx)

## User experience and presentation (15)

- **Built for phones, installs like an app.** Bottom tab bar (Home, Try it, Pay, Get paid, More), full-screen when added to the home screen, safe areas, no sideways scrolling, press feedback, live notifications and a swipe-down sheet that explains any transaction in words.
- **Try it, for anyone:** no wallet, no setup. Invoices, including two in Nigerian Pidgin, are read by the live AI and checked against the live vault, with three steps shown (AI reads → vault checks → paid, held or blocked) and the rule that stopped it named. An offline voucher sandbox has five ways to cheat, each refused with a plain reason.
- **Ask QAgent:** one box, typed or spoken, for questions, payments and rule changes.
- **Owner:** the agent's log as one card per invoice (Paid / Refused / Waiting for you), approvals, the pause switch, plain-words rules, and an Evidence page instead of raw JSON.
- **Rider and merchant:** sign with a fingerprint, scan the merchant's code instead of typing an address, quick amounts; the merchant sees "Safe to accept now", a green "Good voucher" or red "Don't accept" with the reason, and vouchers redeem by themselves when the phone is back online. The relayer pays the gas.
- **Accessible:** axe-core reports **0 WCAG 2.0/2.1 A and AA violations** on all eight main pages at phone size.

## Demo

_Video link added at submission._ It shows: a genuine invoice paid; a fake "new bank details" invoice refused on-chain; a large invoice waiting for approval; a rider paying a fuel station with the phone offline; an overdraw and a replay refused offline; settlement when back online; the agent topping up the line and flagging a burst.

## Documentation

- [README.md](README.md): what it is and how to run it
- [Docs page](web/src/app/docs/page.tsx), in the app: how it works, deploying, the agent API, limits
- [SECURITY.md](SECURITY.md): threats, controls, review findings, tests
- This file

## Credits

Built on the official [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs). All code for QAgent was written during the build window. Dependencies and licenses: [NOTICE.md](NOTICE.md).
