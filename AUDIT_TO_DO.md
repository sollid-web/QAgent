# QAgent — Aevum Builder Challenge #1 Audit & Upgrade Checklist

**Target Network:** QDay Aevum Testnet (Chain ID: `44005`)  
**RPC URL:** `https://rpc-test.qday.info`  
**Explorer:** `https://explorer-test.qday.info`  
**Stablecoin (`tUSD8`, 6 decimals):** `0x456569838f1d43009A91ebA4263147Afd7233483`  
**Native Gas Token (`tQDAY`, 18 decimals):** Native EVM gas  
**Submission Deadline:** Dec 11, 2026 (08:00 UTC)

---

## Phase 1: Smart Contract Audit & Offline Store-and-Forward Core
- [x] **Decimal Precision Audit:** Verify all `tUSD8` amounts strictly use 6 decimals (`1_000_000` = `1 tUSD8`) and never assume 18 decimals. Keep `tQDAY` gas calculations strictly at 18 decimals.
- [x] **EIP-3009 / Store-and-Forward Settlement:** Implement or harden `receiveWithAuthorization` (and/or signed EIP-712 payment voucher batching) so payers/agents can sign payment authorizations offline without gas, queue/store them, and let a relayer or merchant settle them on-chain within `validAfter`..`validBefore`.
- [x] **Replay & Expiry Protection:** Enforce unique 32-byte `nonce` tracking (`authorizationState`) and strict `block.timestamp` bounds (`validAfter` / `validBefore`) on-chain.
- [x] **On-Chain Policy Guardrails:** Enforce per-payment cap, rolling daily spend cap, payee allowlist (or verified payee registry check), and an owner emergency freeze/revoke switch.
- [x] **Auditable Events:** Emit explicit events for signed voucher settlements, queued/relayed executions, policy rejections (cap exceeded, unapproved payee, expired), and agent revocations.
- [x] **Tests:** Write unit and edge-case tests (Foundry/Hardhat) covering 6-decimal math, valid offline settlement, expired window revert, duplicate nonce replay revert, cap breach revert, and owner freeze.

## Phase 2: Relayer & Backend Security (If Applicable)

> **Do first after `/clear` — off-chain code still speaks the pre-Phase-1 vault ABI.** Phase 1 (contracts/ only) changed:
> - `Voucher` gained `uint64 validAfter, uint64 validBefore` (strict EIP-3009 window: `validAfter < now < validBefore`), so `VOUCHER_TYPEHASH` is now
>   `Voucher(address merchant,uint256 amount,bytes32 voucherId,uint64 issuedAt,uint64 lineId,uint64 validAfter,uint64 validBefore)`. Every old voucher is invalid.
> - New: `AgentPayment(address payee,bytes32 nameHash,uint256 amount,bytes32 ref,uint64 validAfter,uint64 validBefore)` + `agentPaymentDigest`, `payBySig`, `payBySigBatch`, `redeemBatch`, `revokeIssuer`, `issuerRevoked`, `settleVoucher`/`settlePayment` (self-only).
> - New events `PaymentRelayed`, `SettlementRejected(bytes32 key, bytes4 errorSelector)`, `IssuerRevoked`; new errors `NotYetValid`, `Expired`, `RevokedIssuer`, `LengthMismatch`, `OnlySelf`.
>
> Update, in order: `packages/aevum/src/voucher.ts` (typehash, encode/decode, sign) and `packages/aevum/src/qagent.ts` (`qagentVaultAbi`, `redeemArgs`), `packages/aevum/src/passkey.ts`; then `agent/src` + `agent/test`, `web/src/app/api/redeem/route.ts`, `web/src/lib/{qagent,vaultEvents,errors}.ts`, rider/merchant/try pages, `scripts/voucher-line.sh`. Redeploy `QAgentVault` (`DeployVault.s.sol` / `scripts/upgrade-vault.sh`) and update addresses.
> Vault runtime is 23,566 B (1,010 B under EIP-170): further contract features need a size check.

- [ ] **Dedicated Relayer Key:** Ensure the relayer uses an isolated funded `tQDAY` key stored via environment variables (never hardcoded or exposed to client bundles).
- [ ] **Payload Validation & Rate Limiting:** Validate EIP-712 signature recovery, expiry window, and non-zero `tUSD8` balance *before* broadcasting a transaction to avoid burning `tQDAY` on guaranteed reverts. Add basic API rate limiting.

## Phase 3: Frontend UX & Zero-Friction Judge Onboarding
- [ ] **One-Click Network Switcher:** Auto-prompt `wallet_addEthereumChain` / `wallet_switchEthereumChain` for Chain ID `44005` (`https://rpc-test.qday.info`) and add a prominent **"Switch to Aevum Testnet"** button.
- [ ] **Offline Store-and-Forward State Machine:** Display clear lifecycle states in the UI: `1. Signed Offline` -> `2. Stored / Queued Payload` -> `3. Relayed` -> `4. Settled On-Chain` (or `Expired / Rejected`), with an inspectable JSON/encoded payload view.
- [ ] **Judge Demo / Simulation Mode:** Add a one-click **"Load Sample Offline Authorization"** or simulation path so judges blocked by the 24-hour faucet cooldown can still inspect and test the full workflow immediately.
- [ ] **On-Chain Proof Links:** Display the deployed contract address, `tUSD8` token address, and clickable `explorer-test.qday.info` transaction links after every settlement or policy action.
- [ ] **Plain-English Error Handling:** Map raw EVM reverts (insufficient `tUSD8`, missing `tQDAY`, expired `validBefore`, reused nonce, blocked payee) to clear, actionable UI messages with a link to `https://faucet.qday.info`.

## Phase 4: Verification, Security Docs & Submission Readiness
- [ ] **Contract Verification:** Verify deployed contracts on `explorer-test.qday.info` (or Sourcify fallback).
- [ ] **Honest Technical Claims:** Ensure copy accurately describes EIP-3009/EIP-712 offline signing and on-chain controls without overclaiming native PQC chain precompiles.
- [ ] **Documentation:** Create `SECURITY.md` (threat model, replay/cap/payee mitigations, relayer trust assumptions) and update `README.md` with architecture overview, local setup, and live testnet contract addresses.
- [ ] **Final Build Check:** Confirm clean contract test run (`forge test` / `npx hardhat test`) and production frontend build (`npm run build`).
