# QAgent — submission status (10 Dec 2026)

**Target:** QDay Aevum testnet, chain `44005`  
**Deadline:** 11 Dec 2026, 08:00 UTC  
**Live app:** https://qagent-testnet.vercel.app/try  
**Vault v4 (source verified):** `0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61`

This file used to be a build checklist. The product work on it is done. What is left is submission hygiene. Do not treat the unchecked boxes below as missing product features.

## Done

- [x] tUSD8 amounts use 6 decimals. Gas stays 18.
- [x] Offline vouchers: EIP-712 / EIP-3009 window, one-time id, reserved merchant credit, passkey (WebAuthn P-256) and PIN fallback.
- [x] On-chain policy: registered payee, name hash, per-payment cap, daily cap, approval threshold, pause. Voucher redemption is not paused.
- [x] `payBySig`, `payBySigBatch`, `redeemBatch`, `revokeIssuer`. Lost-phone key cannot open or top up a line; an already accepted voucher still pays.
- [x] Separate daemon and signer Workers. Signer allows only `pay`, `openLine`, `extendLine`, `closeLine`.
- [x] ERC-4337 session account through QDay's bundler. Scope is `vault.pay` only.
- [x] Relayer routes (`/api/redeem`, `/api/relay`, `/api/pay-by-sig`) simulate before sending and refuse Anvil keys off local chains. Daily gas cap counts the relayer's own Aevum transactions, so a new Vercel instance cannot reset it. Per-minute limits are still per instance; the relayer key should hold only a little tQDAY.
- [x] Wallet-free judge demo at `/try`, plain-English errors, explorer links, `SECURITY.md`, `JUDGING.md`.
- [x] 16 mined refusals, 18 poisoned invoices with 0 paid, 87 QAgentVault tests, 6 invariants, 78 agent tests.
- [x] ML-DSA-65 audit seals are implemented and opt-in. The public Worker has no signing seed, and that is stated in the README. QDay ML-DSA-87 precompiles are not claimed as live.

## Still on you (not a code gap)

- [x] **GitHub Actions removed.** Every run failed in about 3 seconds with "your account is locked due to a billing issue." The jobs never started, so the red X was not a test failure. The workflow is deleted so new pushes do not add another red check. Old runs stay in the Actions history until the billing lock is cleared.
- [ ] **Demo video.** `JUDGING.md` still says the video is added at submission. Record the 60-second `/try` path: dead-zone voucher first, then the three attack presets.
- [ ] **DoraHacks BUIDL link.** Put the build URL in the README once the BUIDL exists. Edit the BUIDL up to the deadline.
- [ ] **Vault bytecode.** Runtime was about 23,566 bytes, roughly 1 KB under the 24 KB limit. Do not add Solidity features without `forge build --sizes`.

## How to beat the field

About 100 builds. The crowded pitch is "give the AI a capped key" or "an invoice link for an exact amount." Confirmation of Payee is now table stakes. QAgent's open lane is the one to lead with:

1. A rider pays with a fingerprint when there is no signal.
2. The merchant can accept it because that tUSD8 is **reserved** — the agent cannot spend it and the owner cannot withdraw it until the line ends.
3. The same vault pays supplier bills, and a fooled model still cannot redirect the money. Sixteen of those refusals are mined transactions, not simulations.

Open the demo on that story. Caps, approvals and name checks are the hygiene underneath, not the headline.
