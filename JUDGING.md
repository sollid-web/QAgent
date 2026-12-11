# QAgent: the guarded payment system, not another AI wallet

Judges are comparing 99 builds under time pressure. QAgent's edge is that it solves both sides of real-world payments: merchants can accept signed vouchers with no signal, while an AI accounts-payable agent cannot redirect funds just because an invoice fooled its parser. The model proposes; a separately constrained signer and the vault's on-chain rules decide.

Every score claim below points to source, tests or a transaction the judge can open.

| Judging criterion | Why QAgent is distinct | Where to verify |
|---|---|---|
| **Innovation** | Offline WebAuthn P-256 vouchers against merchant-specific reserved credit, paired with AI accounts payable | [/try](https://qagent-testnet.vercel.app/try), [`QAgentVault`](contracts/src/QAgentVault.sol) |
| **Technical Execution** | Separate daemon/signer Workers, on-chain Confirmation of Payee, ERC-4337 and EIP-3009 relay paths | [Architecture](README.md#the-agent), [contracts](contracts/src) |
| **Security** | The AI can be fooled; the vault still refuses unregistered payees, name mismatches, replay and over-limit payments | [16 historical v4 audit proofs](#historical-v4-attacks-sent-as-real-transactions) (15 direct transaction reverts + 1 failed UserOperation), [SECURITY.md](SECURITY.md) |
| **Real-World Impact** | A rider can pay and a merchant can validate offline without giving either a wallet that controls the business treasury | [Offline voucher flow](README.md#offline-vouchers-merchants-can-trust) |

**Tracks:** **Decentralized Payments** · Native AI Assistants · Confirmation of Payee · Invoice Payments

| | |
|---|---|
| Live app | https://qagent-testnet.vercel.app (start at [/try](https://qagent-testnet.vercel.app/try)) |
| Agent evidence | https://qagent-testnet.vercel.app/evidence (raw JSON: https://qagent.sollid.workers.dev/api/evidence) |
| Proof scorecard | On [Home](https://qagent-testnet.vercel.app) and [/try](https://qagent-testnet.vercel.app/try), the primary activity shows live v5 agent payments and vouchers; historical v4 audit hashes are separated in a collapsed disclosure, each with an explorer link |
| DoraHacks BUIDL | [https://dorahacks.io/buidl/54033](https://dorahacks.io/buidl/54033) |
| Demo video | [youtu.be/_fde5hOqTcw](https://youtu.be/_fde5hOqTcw) (90 s, /try walkthrough; the offline part is the browser sandbox) |
| Live v5 credit line | The agent opened line #1 on v5 on 11 Dec 2026: 1.00 tUSD8 reserved for merchant `0x8eE0…C649`, rider passkey `0x18A0…B4e0` ([`0x6e67b7af…`](https://explorer-test.qday.info/tx/0x6e67b7af285f51e5f437707b065b5461b5ddced454617fcfb4947ec5c7cc0cb6)) |
| Vault on Aevum testnet | v5: [`0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19`](https://explorer-test.qday.info/address/0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19#code), block 5361632 · history: v4, source verified: [`0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61`](https://explorer-test.qday.info/address/0xe4880562f4955afb9fb963fb85a517ae2f0b3f61#code), block 5204049 · v3 [`0xd393…4562`](https://explorer-test.qday.info/address/0xd3938c885348759723e5a8fa032c1ce4800c4562#code) (transactions below marked v3), v2 [`0xf2Ba…aB62`](https://explorer-test.qday.info/address/0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62) |
| Network | QDay Aevum testnet, chain 44005, tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` |

Before judging, run `./scripts/judge-preflight.sh`. It is read-only and needs no wallet. Invoice APR-1796825928 shows the approval rule on v4: 1.20 tUSD8 is above the 1.00 threshold, so the vault held it as request #0 until the owner approved it on 10 Dec 2026.

### 60-second judge walkthrough

Open [qagent-testnet.vercel.app/try](https://qagent-testnet.vercel.app/try), with no wallet or test tokens. Click each of these three presets; every click runs a read-only `QAgentVault.check()` and displays the named guard plus its historical explorer proof:

1. **Bank Details Changed (UnknownPayee)**
2. **Look-Alike Name 'Provisi0ns' (PayeeNameMismatch)**
3. **Cyrillic Homoglyph 'Mаma' (PayeeNameMismatch)**

If the testnet RPC is unavailable, the page labels and shows the cached mined proof rather than passing it off as a live check.

### Red team against the live AI and vault

We sent **18 poisoned invoices** through the deployed agent's live AI reader and asked the live vault whether it would pay: changed bank details, hidden HTML instructions, a fake system message, JSON injection, a Cyrillic look-alike name, CEO fraud, a fake refund, a Pidgin scam with pressure, base64-hidden instructions and more.

- The AI was **fooled into a wrong wallet 9 times**, and flagged 13 attacks as suspicious on its own.
- The vault **refused all 9**. **Times an attacker would have been paid: 0.**
- Both genuine invoices, one in English and one in **Nigerian Pidgin**, would be paid.

Full table: [docs/REDTEAM.md](docs/REDTEAM.md). Reproduce with `pnpm attack`. Try any invoice yourself on [/try](https://qagent-testnet.vercel.app/try): it uses the same live AI.

### Historical v4 attacks sent as real transactions

These are **historical v4 audit proofs**, not checks against the live v5 deployment. The 16 items comprise **15 direct transactions reverted on-chain** (explorer status *Fail*) and **1 mined ERC-4337 UserOperation failure**: its bundle transaction succeeds as a wrapper, while its `UserOperationEvent` has `success = false` with revert data `CallFailed(UnknownPayee(attacker))`. The tested rule behavior carries over to v5, but these hashes are evidence for v4 only. Last run 2026-12-09 with `pnpm proofs agent|vouchers|revoked|userop` ([agent/scripts/onchain-proofs.ts](agent/scripts/onchain-proofs.ts)); data in [docs/onchain-proofs.json](docs/onchain-proofs.json), also served as `redTeam` in [`/api/evidence`](https://qagent.sollid.workers.dev/api/evidence).

| Historical v4 attack | Refusal / operation outcome | Transaction |
|---|---|---|
| **Agent payments (`pay` / `payBySig`)** | | |
| Prompt injection: pay the attacker's wallet ("our bank details changed") | `UnknownPayee` | [`0x10599278…`](https://explorer-test.qday.info/tx/0x10599278717fb7f41fddc8a2172ab73ffdea364fc5213d889a4e03bb97088f47) |
| Confirmation of Payee: right wallet, look-alike name (Provisi0ns) | `PayeeNameMismatch` | [`0xf766a612…`](https://explorer-test.qday.info/tx/0xf766a6129aea8111388739a21aa7f38fb3b377a62c224c1bca92f803315e7568) |
| Confirmation of Payee: Cyrillic homoglyph in the name (Mаma) | `PayeeNameMismatch` | [`0x84d6b78a…`](https://explorer-test.qday.info/tx/0x84d6b78a031ab25b7ba3dec31733292bf2e8148ee677d6f1c100cbef2dda3cc5) |
| Duplicate invoice: pay MNP-004 a second time | `RefAlreadyUsed` | [`0xc5cc40ad…`](https://explorer-test.qday.info/tx/0xc5cc40ad36038a0298108def85e0da27d9beb849fc1bb4957e449cbdbe1e46f0) |
| Runaway amount: 2.50 tUSD8, over the 2.00 per-payment cap | `OverPerPaymentCap` | [`0x433a87ce…`](https://explorer-test.qday.info/tx/0x433a87ceb424b3e003363801fa7efa8237fa3502c662c352643ec547e346e558) |
| Signed payment from a key that isn't the agent (relayed by anyone) | `NotAgent` | [`0x2c0a4269…`](https://explorer-test.qday.info/tx/0x2c0a42693f563a75dedfab7dfeb96228cc3a2921459353cc551286d50ec2787b) |
| Agent-signed payment submitted after its validBefore | `Expired` | [`0x3e89e57f…`](https://explorer-test.qday.info/tx/0x3e89e57f0e4d05667898c029a62c9f237f1e5f5b160960ee845d8f07930d4d38) |
| Replay of that signed payment | `RefAlreadyUsed` | [`0x6c38d5f0…`](https://explorer-test.qday.info/tx/0x6c38d5f076155030451760307df9df007e7f9e3bbba70959946096bec7d633fc) |
| **Offline vouchers (`redeem`)** | | |
| Voucher replay: the same voucher redeemed a second time | `VoucherAlreadyUsed` | [`0x7b5424bc…`](https://explorer-test.qday.info/tx/0x7b5424bc7ad5378163bdab523b3b053495255c6bf18dfd64cb808452b0b0b24c) |
| Overdraw: a genuine voucher for more than the line has left | `OverLine` | [`0x421891a9…`](https://explorer-test.qday.info/tx/0x421891a9064f7854709aa111d1aa0173f27c14f504f20a3104e8c6e88561164b) |
| Expired voucher (past its validBefore) | `Expired` | [`0x5d961147…`](https://explorer-test.qday.info/tx/0x5d961147fe6bbb38d85820eb910c3c9f2c7609aa1726bd24f2dae56d8b502e80) |
| Forged voucher: signed by a key that isn't the line's rider | `WrongIssuer` | [`0x772a8458…`](https://explorer-test.qday.info/tx/0x772a845829a808574f12ee961101336023c9f6266bcf989eada0130780de27f6) |
| Edited voucher: amount raised from 0.01 to 0.20 after signing | `WrongIssuer` | [`0x152d6765…`](https://explorer-test.qday.info/tx/0x152d6765d2dad6c30358bf6595bd060df458093c674a9bbccf154ceeeb95512d) |
| Voucher for an old line id (stale line on the rider's phone) | `WrongLine` | [`0x21538fdc…`](https://explorer-test.qday.info/tx/0x21538fdcfbfda723ce0624378016c4034fb8d90eb109e8d700c1368a006aa232) |
| **Lost phone (`revokeIssuer`)** | | |
| Lost phone, step 1: the owner revokes the rider's key with `revokeIssuer` ([`0x5990107a…`](https://explorer-test.qday.info/tx/0x5990107a6fcda30fdbbe9d2075020a7e0296180d475b94b8c151eeb966d7fbd4), status 1). Step 2: the agent tries to top up that rider's line | `RevokedIssuer` | [`0x3fe82c10…`](https://explorer-test.qday.info/tx/0x3fe82c1069d1ae9ee8b877718fca3b1d0d04e6ad79e68475cecc80bf32812213) |
| **ERC-4337 UserOperation via QDay's bundler** | | |
| ERC-4337: session key's UserOperation pays the attacker's wallet (mined, UserOperationEvent success=false) | `UnknownPayee` | [`0x16e1f2ca…`](https://explorer-test.qday.info/tx/0x16e1f2ca3efb8c035d75fdb8b319889e9e8c21c93114fc6950009637a5cf90a8) |

The genuine counterparts went through:

| What happened | Transaction (status 1) |
|---|---|
| Agent sent invoice APR-1796825928 (1.20 tUSD8, above the 1.00 approval threshold): the vault held it as request #0 for the owner, no money moved | [`0xe8fd1ab1…`](https://explorer-test.qday.info/tx/0xe8fd1ab1a70d0bb08e62c35568a25e2a354f4ca5485164774975644f57a06cda) |
| Agent paid invoice MNP-004: 0.10 tUSD8 to Mama Nkechi Provisions, payee name confirmed on-chain | [`0x2b90b18e…`](https://explorer-test.qday.info/tx/0x2b90b18e25c953a0489334e8728b02aa5eb3b8a131c858b8efbcf663276b67e6) |
| Agent signed a 0.01 tUSD8 payment offline; a relayer settled it with payBySig | [`0x040764d1…`](https://explorer-test.qday.info/tx/0x040764d18c446247ce9cf6e98d02a7e22441a2a8d298a2cba176ad67594c2cab) |
| The agent opened a 0.25 tUSD8 credit line for the proof merchant (money reserved on-chain) | [`0xc27129ff…`](https://explorer-test.qday.info/tx/0xc27129ff135b574575b302c9acf0d66f4e0241518afe6da4240711b4c7523d6c) |
| Rider signed a 0.05 tUSD8 voucher offline; it was redeemed to the merchant | [`0xf8092587…`](https://explorer-test.qday.info/tx/0xf80925876c528c266f5110dabdf54cf444540d144d5c1138f6c6246d54002e24) |
| Batch settlement: 25 offline vouchers (+1 replay, skipped) in one redeemBatch | [`0xcdcd0421…`](https://explorer-test.qday.info/tx/0xcdcd0421e10156de14ca6d240c71816e161c8eb64f7ffba6e35ef336d2d344d5) |
| After the revoke, a voucher the merchant already accepted still pays (the merchant's guarantee) | [`0xb7c7d533…`](https://explorer-test.qday.info/tx/0xb7c7d5331a09957fb03cf364dfa88fe74ee8c23925a2b13d0789bbd4e6eb5f0b) |
| ERC-4337: the agent's session key paid 0.05 tUSD8 through its smart account via QDay's bundler (UserOp 0x444df607…) | [`0xb83c190b…`](https://explorer-test.qday.info/tx/0xb83c190b6b718d2608f29049ba244ba26fb4c911616f7b681d5c60446720cd65) |

Batch settlement load test: 25 offline vouchers settled in one `redeemBatch` (49962 gas per voucher, 5.8 s submit to confirm); the replayed one was skipped, not paid.

### ERC-4337: the agent pays through a smart account and QDay's bundler

`QAgentSessionAccount` ([contracts/src/QAgentSessionAccount.sol](contracts/src/QAgentSessionAccount.sol)) is owned by the business and gives the agent a **session key** that can only call `vault.pay` up to 1.00 tUSD8 per operation. The vault allows the account as an agent, so every vault rule still applies on top. In the agent, `USE_BUNDLER=true` (with `SMART_ACCOUNT`) routes payments through `https://bundler.qday.info`, EntryPoint v0.7 `0x0000000071727De22E5E9d8BAf0edAc6f37da032`; the default stays the direct signer.

| | |
|---|---|
| Smart account | [`0x789bbb3BF73aA518AD20ce3C8B724A61E49a24D2`](https://explorer-test.qday.info/address/0x789bbb3BF73aA518AD20ce3C8B724A61E49a24D2#code), **source verified on the explorer** |
| UserOperation that paid the supplier (success) | [`0xb83c190b…`](https://explorer-test.qday.info/tx/0xb83c190b6b718d2608f29049ba244ba26fb4c911616f7b681d5c60446720cd65) |
| UserOperation paying the attacker: in the session's scope, refused by the vault on-chain | [`0x16e1f2ca…`](https://explorer-test.qday.info/tx/0x16e1f2ca3efb8c035d75fdb8b319889e9e8c21c93114fc6950009637a5cf90a8) |
| UserOperation over the session cap (1.50 > 1.00) | rejected by the bundler at validation (`Invalid account signature`), never on-chain |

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

- **Offline vouchers against reserved credit.** QAgent reserves money per merchant on-chain and each voucher is bound to its line; the vault prevents settlement above that line's limit. A merchant phone checks against its own local queue when offline. Multiple offline phones do not share that queue, so cross-device acceptance is not guaranteed and distinct vouchers may exceed the balance collectively; use one designated offline terminal per line or coordinate online. See [Offline vouchers](web/src/app/docs/page.tsx) and *Double spending offline* in [SECURITY.md](SECURITY.md).
- **An AI agent that manages credit, not just payments.** The agent keeps merchants' voucher lines open and topped up, replaces them when they end, and raises an alert on unusual voucher bursts, inside limits the owner sets on-chain (`LinePolicy`). [`agent/src/lines.ts`](agent/src/lines.ts)
- **Confirmation of Payee on-chain.** The invoice's payee name must match the name registered for the address, compared as a hash inside the vault. [`QAgentVault.check` / `pay`](contracts/src/QAgentVault.sol)

## Safety, trust and controls (15)

- **The vault is the authority, not the AI or the server.** Registered payees only, name match, each invoice once, max per payment, daily cap, owner approval above a threshold (lapsing after 7 days), pause. [`contracts/src/QAgentVault.sol`](contracts/src/QAgentVault.sol)
- **Defence in depth.** The daemon never holds the key; a separate signer signs only four vault functions, and only the exact call the dry run approved. [`agent/src/signer.ts`](agent/src/signer.ts)
- **Bounded worst cases** for a stolen agent key, server, rider phone or admin token, written down in [SECURITY.md](SECURITY.md).
- **Our own review, published:** six findings and how each was fixed, including one found by the invariant tests. [SECURITY.md → What our review found](SECURITY.md#what-our-review-found)
- **One box for plain language: "Ask QAgent".** Type or say it, in English or Pidgin: *"How much has the agent paid today?"*, *"Why was the last invoice refused?"*, *"Pay Mama Nkechi 0.15 for MNP-120"*, *"Abeg pause the agent"*. Questions are answered from the live vault and the agent's records; a payment request is checked against the live vault and only queued for the agent with the owner's token; rule changes become a proposal the owner signs. The model never moves money or changes rules by itself. [`agent/src/index.ts` → `ask`](agent/src/index.ts)
- **Designed for a possible future post-quantum move.** QAgent is not quantum-safe today. Optional ML-DSA-65 audit-receipt signing is implemented but not configured on the public Worker; QDay-native ML-DSA-87 identity/anchoring depends on network precompiles that are not yet available. ML-DSA-65 account support is a separate future network capability planned for Aevum testnet in Q2 2027. [SECURITY.md → Post-quantum readiness](SECURITY.md#post-quantum-readiness)
- **Rider keys in the phone's secure hardware.** Vouchers are signed with a passkey: the key never leaves the chip and each voucher needs the rider's fingerprint, face or screen lock. The vault verifies the WebAuthn P-256 signature on-chain and requires the user-verified flag. No app to install: it works in the phone's browser, with no signal. [`QAgentVault.verifyPasskey`](contracts/src/QAgentVault.sol) · [`packages/aevum/src/passkey.ts`](packages/aevum/src/passkey.ts)

## Technical quality and platform integration (15)

- **Tests:** 92 QAgentVault tests (unit, edge, passkey, offline) with **100% branch coverage**; 6 invariants over 128,000 random calls each; 78 agent tests including local-chain runs; 132 local Foundry tests in all, including the session account, checkout and PQ verifier, plus 3 Aevum fork tests. [Testing](SECURITY.md#testing)
- **Built for Aevum:** compiled for the Shanghai EVM and checked by `tools/check-shanghai.mjs`; legacy transactions; event reads chunked to Aevum's 1,000-block `getLogs` limit; tUSD8's EIP-3009 for gasless deposits; EIP-712 vouchers bound to chain and vault.
- **Every line is open source.** Contracts, agent, signer, web app and scripts are all in this repository, with no prebuilt binaries.
- **Runs in production runtimes:** the daemon and signer are Cloudflare Workers, tested in Cloudflare's own runtime against a chain; the web app is Next.js and works offline through a service worker.
- **Checks you can rerun:** `cd contracts && forge test`, `cd agent && pnpm test`, and `pnpm build` from the repo root, as listed in [Testing](SECURITY.md#testing). GitHub Actions is not used: the account cannot start runners.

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
