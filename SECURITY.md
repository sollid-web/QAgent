# QAgent security

QAgent moves money on behalf of a business, through an AI agent and through vouchers signed on phones with no connection. This document says what it protects, from whom, how, and where the limits are.

**Status:** testnet only (QDay Aevum, chain 44005). Not audited. Don't use it with real funds.

## What's at stake

| Asset | Where it lives |
|---|---|
| The business's tUSD8 | `QAgentVault`, split into **free** money (the agent can spend it within the rules; the owner can withdraw it) and **reserved** money (held for voucher lines; nobody can spend or withdraw it until the line ends) |
| Owner key | The owner's wallet. Controls the rules. |
| Agent key | The signer Worker only (`agent/src/signer-worker.ts`). The daemon never sees it. |
| Rider keys | A **passkey** in each rider's phone: a P-256 key made in the phone's secure hardware that never leaves it, used only after a fingerprint, face or screen lock (`packages/aevum/src/passkey.ts`). Phones without passkeys can use a PIN-encrypted key instead (`packages/aevum/src/keystore.ts`). |
| `ADMIN_TOKEN` | Cloudflare secret. Lets the owner add invoices and line targets through the API. |
| Relayer key | Vercel secret. Pays gas for voucher redemption. Holds only a little tQDAY. |

## Who can do what

| Action | Owner | Agent key | Anyone |
|---|:-:|:-:|:-:|
| Withdraw free money, change rules, add payees, approve or reject, pause | ✓ | | |
| Pay a registered payee within the caps (`pay`) | | ✓ | |
| Open or top up a voucher line | ✓ any | ✓ within `LinePolicy`, approved merchants and riders only | |
| Redeem a voucher (money always goes to the voucher's merchant) | ✓ | ✓ | ✓ |
| Close an ended line (money goes back to the vault) | ✓ | ✓ | ✓ |

Pausing stops every agent action (payments and line management). It does **not** stop voucher redemption: merchants accepted those vouchers because the money was reserved for them, and that promise has to hold.

## Threats and what stops them

### A fake or manipulated invoice

*"We changed our bank details, please pay this new wallet."* Or hidden text telling the AI to pay someone else.

- The AI only reads the invoice into fields. It decides nothing.
- The vault pays **only registered payees**, and only when the payee name on the invoice matches the name the owner registered for that address (Confirmation of Payee; names are compared after trimming, collapsing spaces and upper-casing).
- **Each invoice reference can be paid once.**
- Tested end to end: `agent/test/agent.test.ts` ("blocks a fake invoice that swaps in another wallet", "blocks a misspelled payee name").

### The agent's server is compromised

The daemon (Cloudflare Worker) can be fully taken over and still can't do much:

- It doesn't hold the agent key. It can only *ask* the signer.
- The signer has **no public URL** (`workers_dev = false`). The only way to reach it is the daemon's Cloudflare service binding, and every request must carry `SIGNER_TOKEN`.
- The signer signs only `pay`, `openLine`, `extendLine` and `closeLine` on the configured vault and chain, with capped gas, and only if the calldata matches the fingerprint taken at the dry run (`agent/src/signer.ts`). Owner functions are refused.
- Every signed call is then checked again by the vault.

### The agent key itself is stolen

The worst case is bounded by rules on-chain, not by the server:

- **Payments:** at most the **daily cap** per UTC day, only to **registered payees**, at most **max per payment** each. Anything above the approval threshold waits for the owner.
- **Lines:** at most **maxAgentReserved** held in lines, each at most **maxPerLine**, lasting at most **maxDuration**, and only for **approved merchants and rider keys**. Line money can only ever be paid to those merchants, against vouchers from those riders. The thief can't redeem it to themselves.
- **Recovery:** the owner pauses (one transaction), then revokes the key with `setAgent(key, false)` and allows a new one.

### The owner key is stolen

This is the single point of failure: the owner can withdraw all **free** money and change every rule. Two things still hold:

- **Reserved money stays reserved** until each line ends, so merchants who accepted vouchers are still paid.
- Ownership moves only in **two steps** (`proposeOwner`, then `acceptOwner` from the new address), so a typo can't lose the vault.

On mainnet the owner should be a multisig or a smart account with a passkey.

### A rider's phone is lost or stolen

- With a **passkey** (the default), the private key is inside the phone's secure chip. It can't be copied out, not even by our app, and every voucher needs the rider's fingerprint, face or screen lock. The vault checks this on-chain: a WebAuthn signature is accepted only with the user-present **and** user-verified flags set, for the voucher's own digest as the challenge (`QAgentVault.verifyPasskey`).
- A passkey's issuer address is derived from its public key (`passkeyAddress`), so anyone may register a passkey (`registerPasskey`) without being able to claim someone else's address, and no ordinary ECDSA key can sign for it.
- With a PIN key, the voucher key is **encrypted with a PIN** (PBKDF2-SHA256 at 310,000 iterations, then AES-256-GCM, with the address bound as associated data). It locks after 10 minutes without signing, and repeated wrong PINs make the app wait longer and longer.
- Even unlocked, the key can only sign vouchers that **pay the merchants that have lines for it**. The thief gets goods from those merchants, never money to themselves, and at most what's left on those lines.
- **Lost phone.** The owner calls `revokeIssuer`. That key can never open or top up a line again, including through the agent. A line already open stays redeemable until it expires, because merchants accepted those vouchers in good faith. Keep lines small and short. A PIN stops someone who picks up the phone; it doesn't stop an attacker who copies the phone's storage and guesses a short PIN offline. That's why passkeys are the default.

### Double spending offline

Two merchants each accept vouchers while offline. Will both be paid?

- **Only within one device's local ledger.** Each line pays one merchant, but two offline phones serving the same merchant do not share accepted vouchers. Each phone subtracts only its own queued and relayed vouchers from the cached balance (`limit − already redeemed − this device's outstanding queue`).
- Therefore, two phones with independent empty local queues can each accept vouchers whose combined amount exceeds the remaining line credit. The contracts do not synchronize local acceptance or reserve a voucher when a merchant hands over goods.
- The vault enforces settlement limits on-chain: each voucher id is redeemed once (`voucherUsed`) and total settlement cannot exceed the line limit (`OverLine`). If independently accepted distinct vouchers together exceed the remaining limit, some may fail later; settlement protection does not guarantee goods already handed over will be paid.
- Conservative operating policy: use one designated merchant terminal per credit line for offline acceptance. Do not accept on multiple offline devices unless their acceptance is coordinated online or credit is divided into distinct on-chain lines. Device storage is not a shared or tamper-proof ledger.
- Tested on the client logic: `test_vouchersCannotOverdrawLine`, `testFuzz_lineNeverOverpays`, and `invariant_vouchersNeverOverpay` cover on-chain settlement; agent voucher tests document the separate-device limitation and local outstanding-amount check.

### Replayed vouchers

- **Across vaults and chains:** vouchers are EIP-712 signatures over a domain that includes the chain id and the vault's address.
- **Across lines:** each line has an id, and vouchers sign it. A voucher from an ended line can't be redeemed against a later line for the same merchant (`test_oldVoucherCannotDrainNewLine`). This was found by our own review and fixed.
- **Twice on the same line:** `voucherUsed[merchant][voucherId]`.

### The redeem relay is abused

`/api/redeem` submits vouchers so merchants need no gas. It only ever calls `redeem()`, which always pays the voucher's own merchant, so the worst a caller can do is submit a valid voucher early. It accepts only the configured vault and simulates every call first (bad vouchers cost nothing). The per-minute limit is per server instance. The daily cap is not: on Aevum it counts the relayer address's own transactions since 00:00 UTC, so a new Vercel instance cannot reset it. Per-minute bursts can still spend a little gas; the relayer key should hold only a little tQDAY.

### The admin token leaks

Whoever holds it can add invoices and line targets. Both still go through the vault's rules: only registered payees, within caps, and lines only within `LinePolicy` for approved merchants and riders. Rotate it with `wrangler secret put ADMIN_TOKEN`.

### Smaller things

- **Stale approvals:** a payment waiting for approval lapses after 7 days (`APPROVAL_TTL`).
- **Reentrancy:** tUSD8 is a plain ERC-20 with no transfer hooks. Every function updates its state before transferring, and transfers use OpenZeppelin `SafeERC20`.
- **Daily cap boundary:** the cap resets at 00:00 UTC, so up to twice the cap can go out across midnight. Set the cap with that in mind.
- **EVM version:** compiled for Shanghai (Aevum doesn't support Cancun opcodes); `tools/check-shanghai.mjs` checks the bytecode.

## What our review found

We reviewed `QAgentVault` adversarially before adding features, then let the invariant tests attack it.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | A voucher from an ended line could be redeemed against a later line for the same merchant, which the merchant's phone wouldn't count | Lines get ids; vouchers sign the line id (`WrongLine`) |
| 2 | Low | The owner could open a line whose "merchant" is the vault itself, quietly unreserving money | Refused (`BadMerchant`) |
| 3 | Low | One-step ownership transfer: a typo loses the vault | Two-step transfer |
| 4 | Low | Extending a line emitted `LineOpened`, confusing anything reading history | Separate `LineExtended` event |
| 5 | Design | Approvals never expired; only the owner could close ended lines | 7-day approval window; anyone can close an ended line (money only goes back to the vault) |
| 6 | Found by invariant tests | The owner topping up an agent's line pushed the agent over its reserve budget | An owner top-up takes the line over: it leaves the agent's budget |

We considered and dropped a delay on payee changes. Rivals use one because their suppliers register their own wallets. In QAgent only the owner registers payees, and anyone holding the owner key could simply withdraw, so a delay would only look like protection.

## Post-quantum readiness

QAgent is not quantum-safe today. Optional ML-DSA-65 audit-receipt signing is implemented in the agent but not configured on the public Worker; therefore the live evidence endpoint does not provide a verified ML-DSA-65 seal. QDay-native ML-DSA-87 identity verification and anchoring remain pending activation of network precompiles. These receipt and identity features are distinct from future ML-DSA-65 account support.

QDay is building toward post-quantum accounts: Aevum accounts use ECDSA today, and QDay's docs plan ML-DSA-65 accounts for Aevum testnet in Q2 2027 and mainnet in Q4 2027. QAgent doesn't claim to be quantum-safe now. It is built so the move is small:

- **Signature checks are one switch, per issuer.** A voucher line names its issuer, and the vault picks the check for that issuer: ECDSA for PIN keys, WebAuthn P-256 for passkeys (`QAgentVault.redeem`). An ML-DSA issuer becomes one more registered key type and one more branch, with no change to lines, limits or the agent.
- **Keys can be replaced without moving money.** The owner can swap the agent key (`setAgent`), retire rider keys (`setIssuer`) and hand the vault to a new owner account (`proposeOwner` / `acceptOwner`), so an ML-DSA account can take over as soon as Aevum supports one.
- **Nothing long-lived is exposed to "harvest now, forge later".** Voucher lines last at most three days and are bound to one vault, one chain and one merchant; agent payments carry a one-time invoice id. No secrets are stored on-chain, encrypted or otherwise.
- **The agent and signer are separate services,** so the signing scheme can change in the signer without touching the agent's logic.

## Testing

```bash
cd contracts
forge test                                       # all contract tests
forge coverage --ir-minimum --report summary     # 100% of branches in QAgentVault
cd ../agent && pnpm test                         # agent, signer, voucher, keystore, line manager
```

- **92 tests** for `QAgentVault` (`QAgentVault.t.sol`, `QAgentVault.edges.t.sol`, `QAgentVault.passkey.t.sol`, `QAgentVault.offline.t.sol`): every refusal path, with **100% branch coverage**. The passkey tests sign real P-256 WebAuthn assertions and check that a missing fingerprint, another passkey, a changed amount, a wrong challenge or assertion type, bad indexes and ECDSA signatures are all refused, and that high-s signatures are accepted. The offline file covers EIP-3009 windows, `payBySig`, `revokeIssuer` and batches.
- **6 invariants**, each checked over 128,000 random calls from owner, agent, rider, relayer and attacker (`QAgentVault.invariant.t.sol`):
  1. reserved money is always backed by the vault's balance,
  2. the reserve bookkeeping matches the open lines exactly, and so does the agent's share,
  3. the agent never keeps more reserved than its budget,
  4. a merchant never receives more through vouchers than the limits it was granted,
  5. without the owner's approval, the agent never sends more than the daily cap in a day,
  6. the attacker never receives anything and never gains a role.
- **78 agent tests**, including full runs against a local chain with the real contract: the daemon pays, holds and blocks invoices; the line manager opens, tops up, closes and refuses lines and raises alerts; offline vouchers signed the way the app signs them settle on-chain; the signer refuses owner functions; the PIN keystore refuses wrong PINs and tampering; passkey vouchers are checked and redeemed; ML-DSA audit receipts and QDay key derivation are verified.
- **Browser end-to-end** (Playwright with Chrome's virtual authenticator): create a passkey on /rider, the owner registers it and opens a line, both phones go offline, the rider signs with the "fingerprint", the merchant accepts it offline and refuses a tampered copy, then redeems through the relayer once online.

## Reporting a problem

Open an issue on this repository, or, for anything that could put funds at risk, contact the maintainer privately through the GitHub profile first.
