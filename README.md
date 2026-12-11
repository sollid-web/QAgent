# QAgent

**Zero-signal merchant payments:** WebAuthn P-256 passkey vouchers, checked offline against reserved merchant credit that cannot bounce.

**Prompt-injection-resistant AI accounts payable:** split daemon/signer Workers; the on-chain vault enforces Confirmation of Payee and policy even when the AI is fooled.

**Post-quantum audit receipts and gasless execution:** optional ML-DSA-65-signed audit seals, plus ERC-4337 smart-account and EIP-3009 authorization paths.

**Try it, no wallet needed:** https://qagent-testnet.vercel.app/try · **DoraHacks:** [https://dorahacks.io/buidl/54033](https://dorahacks.io/buidl/54033) · **New here?** [How to use QAgent](HOW-TO-USE.md) · **Developers:** [DEVELOPING.md](DEVELOPING.md) (local setup, tests, troubleshooting) · **Judges:** [JUDGING.md](JUDGING.md) maps each criterion to its evidence · **Security:** [SECURITY.md](SECURITY.md)

**Live on QDay Aevum testnet** (chain 44005, tUSD8): vault v5 [`0x73B544DB…4945B19`](https://explorer-test.qday.info/address/0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19#code); the Blockscout API reports `is_verified: true` for `QAgentVault`.

> **Honest post-quantum status:** ML-DSA-65 signing is implemented but opt-in; the public Worker has not configured a signing seed, so its live evidence endpoint does not claim a verified seal. QDay-native ML-DSA-87 identity and anchoring are also unavailable until the network precompiles are active. See [PQ audit receipt setup and status](docs/PQ-AUDIT-RECEIPTS.md).

## Why QAgent Stands Apart

| Capability | Standard AI Wallet Wrappers | QAgent |
|---|---|---|
| **Offline Capability** | Commonly depends on a live wallet/RPC for each payment | Passkey vouchers sign and validate locally against a merchant-specific, pre-funded credit line |
| **Prompt-Injection Defense** | Often relies on the model or off-chain spend policy to choose the payee | The AI can be fooled; the signer is constrained and the vault checks payee, name, caps, approvals and pause state on-chain |
| **Key Isolation** | Agent/backend key may control the wallet directly | Separate daemon and signer Workers; the signer is limited to vault calls and the vault holds the funds |
| **Confirmation of Payee** | Not necessarily enforced by the settlement contract | The vault checks the registered payee address and name hash on-chain |
| **Verification Coverage** | Often demo-only or assertion-based | 92 QAgentVault tests, 6 invariants, documented 100% QAgentVault branch coverage, 135 Foundry tests in the repo, 78 agent tests, and 16 historical v4 audit proofs (15 direct transaction reverts + 1 failed UserOperation event) |

## 60-Second Judge Walkthrough

Open [qagent-testnet.vercel.app/try](https://qagent-testnet.vercel.app/try). No wallet, test tUSD8 or gas is needed. Click these three attack presets, one at a time; each runs a read-only `QAgentVault.check()` against the live contract and displays its named defense plus the mined proof link:

1. **Bank Details Changed (UnknownPayee)** — tries to redirect payment to a new wallet.
2. **Look-Alike Name 'Provisi0ns' (PayeeNameMismatch)** — tests the on-chain supplier-name check.
3. **Cyrillic Homoglyph 'Mаma' (PayeeNameMismatch)** — tests Unicode look-alike protection.

If the testnet RPC is slow, `/try` shows the cached historical transaction proof instead of presenting it as a live call.

Built for Aevum Builder Challenge #1 · Tracks: **Decentralized Payments** · Native AI Assistants · Confirmation of Payee

## Historical v4 audit proofs: 16 refused attacks

These are historical proofs against vault v4, not live v5 activity: **15 direct transactions reverted on-chain**, and **1 mined ERC-4337 UserOperation failed** (`UserOperationEvent success=false`) inside a successful bundle transaction. The v4 rules exercised here carry over to v5, but the proof transactions themselves target v4. Live v5 checks and state are separate. The genuine payments that went through, including the [successful UserOperation](https://explorer-test.qday.info/tx/0xb83c190b6b718d2608f29049ba244ba26fb4c911616f7b681d5c60446720cd65), are in [JUDGING.md](JUDGING.md#historical-v4-attacks-sent-as-real-transactions).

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
| Lost phone: the agent tries to top up the revoked rider's line | `RevokedIssuer` | [`0x3fe82c10…`](https://explorer-test.qday.info/tx/0x3fe82c1069d1ae9ee8b877718fca3b1d0d04e6ad79e68475cecc80bf32812213) |
| **ERC-4337 UserOperation via QDay's bundler** | | |
| ERC-4337: session key's UserOperation pays the attacker's wallet (mined, UserOperationEvent success=false) | `UnknownPayee` | [`0x16e1f2ca…`](https://explorer-test.qday.info/tx/0x16e1f2ca3efb8c035d75fdb8b319889e9e8c21c93114fc6950009637a5cf90a8) |

## The problem

To let software pay bills for you, you normally hand it a private key: unlimited, permanent power over the wallet. One leak and the treasury is gone, and nobody can prove afterwards what the bot was *allowed* to do.

Payments also fail where connectivity does. A rider buying fuel, or a buyer at a market with patchy coverage, can't wait for a block confirmation.

## How QAgent works

QAgent splits the problem in three layers:

| Layer | What it is |
|---|---|
| **Vault** (`contracts/src/QAgentVault.sol`) | A keyless account that holds the business's tUSD8. Money leaves only through rules the vault enforces itself. |
| **Agent** (`agent/`) | A Cloudflare Worker that runs every minute. It reads invoices (with an AI model, or a strict parser), dry-runs each payment against the vault with `check()`, has a **separate signer Worker** sign it, broadcasts it and logs every decision. |
| **Web app** (`web/`) | **Dashboard**: vault balances, the agent's log and invoices, approvals and the pause switch. **Rules**: payees, limits, agent key and voucher lines. **Rider** and **Merchant**: sign and check vouchers with no connection (installable, cached by a service worker). |

### Online: agent payments with on-chain rules

The agent's key can only call `pay()`, and every call must pass:

- **Registered payees only.** No paying an address the owner didn't add.
- **Confirmation of Payee.** The payee name on the invoice must match the name registered for that address, which blocks "we changed our bank details" invoice fraud.
- **Each invoice paid once.** Every invoice reference is single-use.
- **Caps.** A maximum per payment, a vault-wide daily cap and an optional daily cap per payee.
- **Human approval for large payments.** Above a threshold, the payment waits for the owner's `approve()` / `reject()`.
- **Pause switch.** The owner freezes agent spending on-chain, even if the server is compromised.

### Offline: vouchers merchants can trust

The owner opens a **credit line** for one merchant, bound to one issuer key (for example a rider's phone), with a limit and an expiry. That money is **reserved**: the agent can't spend it and the owner can't withdraw it until the line expires.

The rider signs EIP-712 vouchers with no internet connection, using a **passkey**: a key made inside the phone's secure chip that never leaves it, and that signs only after the rider's fingerprint, face or screen lock. The vault verifies the passkey's WebAuthn signature on-chain (P-256), and phones without passkeys can fall back to a PIN-encrypted key. The merchant checks the signature and remaining balance against this phone's cached line and local accepted queue. Separate merchant phones do not share that queue while offline, so two devices can independently accept distinct vouchers beyond the same remaining credit. Use one designated offline terminal per line, or coordinate acceptance online / divide credit into separate lines. On settlement the vault enforces the line limit; a voucher beyond available credit may fail after goods have already been handed over. Later, anyone submits a voucher with `redeem()`, and successful payment always goes to the merchant.

Pausing the agent does **not** stop redemption: that's the merchant's guarantee. The owner's worst case is capped at the line's limit.

## The agent

```
invoice text ──► AI reader ──► invoice queue (D1)
                                   │  every minute (cron)
                                   ▼
                    vault.check()  free dry run of the on-chain rules
                                   │  ok → fingerprint the exact call
                                   ▼
                    signer Worker  holds the agent key; signs ONLY vault.pay(...)
                                   │  with the same fingerprint, capped gas
                                   ▼
                    Aevum testnet  vault enforces the rules again, pays in tUSD8
```

- **The AI only proposes.** It reads the invoice into structured fields. Even if an invoice tricks it ("pay this new wallet instead"), the vault refuses an unregistered or misnamed payee on-chain.
- **The daemon never holds the key.** The signer Worker signs only `pay()` calls to the vault, on the right chain, and only if the calldata matches the fingerprint recorded when `check()` approved it.
- **The agent manages voucher lines too.** The owner names merchants (`POST /api/lines`); every minute the agent opens a line if there is none, tops it up when it runs low, replaces it when it ends, and logs an ALERT when vouchers arrive unusually fast. It works only within the owner's on-chain `LinePolicy`, for approved merchants and rider keys.
- **Every decision is logged:** `GET /api/status`, `/api/log`, `/api/invoices`, `/api/lines` and `/api/evidence` (one JSON bundle for judges and auditors).

```bash
cd agent
pnpm test        # 78 tests, including full runs against a local chain
```

Deploying: create the D1 database (`wrangler d1 create qagent`), put its id and your vault address in `wrangler.toml` and `wrangler.signer.toml`, run `pnpm db:init`, set the secrets listed at the top of each file (`wrangler secret bulk` takes them all from one JSON file), then `pnpm deploy:signer` and `pnpm deploy:agent`. The daemon reaches the signer through a service binding, so the signer has no public URL.

## The web app

| Page | Who | What |
|---|---|---|
| `/try` Try it | anyone, no wallet | Pick a tricky invoice (changed bank details, hidden instructions for the AI, a look-alike name, an invoice already paid, too large) and ask the **live vault** whether it would pay: a free read of its `check()`, nothing sent. Then play rider and merchant offline and try to replay, overdraw, forge or edit a voucher. |
| `/` Dashboard | owner | Balances (free vs reserved for vouchers), spent today, daemon heartbeat, approvals waiting, pause switch, invoices and the agent's decision log. Paste an invoice for the agent to read. |
| `/rules` | owner | Register payees (Confirmation of Payee), set limits, allow the agent key, open and close voucher lines. |
| `/rider` | rider's phone | Creates a passkey on the phone (or a PIN key), signs vouchers offline with a fingerprint, shows them as a QR code or shares them by any messaging app. |
| `/merchant` | merchant's phone | Saves its line while online; scans and checks vouchers offline; redeems them through `/api/redeem` (the app pays the gas) when back online. |

The merchant's offline check: the signature is from the line's rider key, the voucher is for this merchant and vault, it hasn't been accepted before, its `validBefore` does not exceed line expiry, the line doesn't end within 6 hours, and the amount fits in *limit − already paid − this phone's accepted but not yet redeemed*. A different offline phone's queue is not visible. Use one offline terminal per line unless acceptance is coordinated online or credit is split across separate lines; on-chain settlement can reject excess distinct vouchers.

### Set up a live voucher line in one command

With `~/.qagent.env` holding `V`, `RPC`, `ACCOUNT`, `AGENT_URL`, `RIDER` (the address the Rider page shows) and `MERCHANT`:

```bash
./scripts/voucher-line.sh
```

It asks once for your keystore password and the agent's admin token, sets the agent's line limits, approves the merchant and rider, asks the agent to keep a line open, and waits until the agent has opened it on-chain. Re-running it only changes what differs.

### Run everything locally

```bash
make install
make anvil                                 # terminal 1: local chain
make deploy-vault-local AGENT=0x7099…79C8  # prints the vault address (anvil account 1 as agent)
cp web/.env.example web/.env.local         # NEXT_PUBLIC_NETWORKS=local, NEXT_PUBLIC_VAULT_LOCAL=<vault>
make dev                                   # http://localhost:3000
```

## Contracts

```bash
cd contracts
forge build
forge test --match-contract QAgentVault -vv     # unit, edge and invariant tests
forge coverage --ir-minimum --report summary    # 100% branches on QAgentVault
```

92 QAgentVault tests (unit, edge, passkey and offline) with **100% branch coverage** of `QAgentVault`, plus 6 invariants checked over 128,000 random calls each (reserved money is always backed and never spent or withdrawn, vouchers never overpay a line, the agent stays within its daily cap and reserve budget, an attacker never gains funds or a role). 135 Foundry tests in the repo, including the session account, checkout and ML-DSA verifier. Compiled for Aevum's Shanghai EVM (`node tools/check-shanghai.mjs`).

| Contract | Address on Aevum testnet |
|---|---|
| QAgentVault v5 (live) | [`0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19`](https://explorer-test.qday.info/address/0x73B544DB97Cd5D0941f88BE9aF2d636A54945B19#code) (deploy tx [`0xd0c6…5d3e`](https://explorer-test.qday.info/tx/0xd0c68563e5421409ad7ff30f5c495dadccb06b456a86379212c1f13cbde05d3e), block 5361632): everything in v4, plus passkey vouchers bound to this site, and owner approvals that recheck the payee name and the per-payment cap |
| QAgentVault v4 (earlier) | [`0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61`](https://explorer-test.qday.info/address/0xe4880562f4955afb9fb963fb85a517ae2f0b3f61#code), source verified (deploy tx [`0x2c89…51d8`](https://explorer-test.qday.info/tx/0x2c89f08fb1d0bed2d8784c421245694779ba17a4b4a263d53d55aeaa50a751d8), block 5204049): passkey riders, EIP-3009 voucher windows, `payBySig`, batch settlement, `revokeIssuer` |
| QAgentVault v3 (earlier) | [`0xd3938c885348759723e5a8fa032c1ce4800c4562`](https://explorer-test.qday.info/address/0xd3938c885348759723e5a8fa032c1ce4800c4562#code) (block 4817433, passkey riders) |
| QAgentVault v2 (earlier) | [`0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62`](https://explorer-test.qday.info/address/0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62) (deploy tx [`0xd12e…f09d`](https://explorer-test.qday.info/tx/0xd12e73a2d06b0c9b3d80541493899762724146316de872c4b16a24acbb60f09d), block 4641232) |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` |

## Credits

Built on the official [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, © PQA Labs), which provides the chain config, the tUSD8 helpers, the local fork tooling and the web app scaffold. See [NOTICE.md](NOTICE.md).
