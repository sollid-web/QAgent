# QAgent

**Offline merchant payments backed by reserved on-chain credit lines + WebAuthn passkeys, managed by an AI agent that cannot be tricked into mispaying.**

- **Offline, guaranteed.** A rider signs a voucher with a fingerprint and no signal; the merchant checks it on its own phone, offline, against money the vault has already **reserved for that merchant**. It cannot bounce.
- **The AI only proposes.** The agent reads invoices with an LLM, but the vault confirms the payee's name on-chain and enforces caps, approvals and a pause switch. In our red team the AI was fooled 9 times out of 18; the attacker was paid **0** times.
- **Live on QDay Aevum testnet** (chain 44005, tUSD8): vault v4 [`0xE4880562…2F0B3f61`](https://explorer-test.qday.info/address/0xe4880562f4955afb9fb963fb85a517ae2f0b3f61#code), source verified on the explorer.

**Try it, no wallet needed:** https://qagent-testnet.vercel.app/try · **Judges:** [JUDGING.md](JUDGING.md) maps each criterion to its evidence · **Security:** [SECURITY.md](SECURITY.md)

Built for Aevum Builder Challenge #1 · Tracks: Native AI Assistants · Confirmation of Payee · Decentralized Payments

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

The rider signs EIP-712 vouchers with no internet connection, using a **passkey**: a key made inside the phone's secure chip that never leaves it, and that signs only after the rider's fingerprint, face or screen lock. The vault verifies the passkey's WebAuthn signature on-chain (P-256), and phones without passkeys can fall back to a PIN-encrypted key. The merchant checks the signature and the line's remaining balance locally. Because a line pays only its own merchant, the merchant sees every voucher that can draw on it, so it can refuse one that would overdraw the line. Later, anyone (the merchant, a relayer or the rider) submits the voucher with `redeem()`, and the money always goes to the merchant.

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
pnpm test        # 51 tests, including full runs against a local chain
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

The merchant's offline check: the signature is from the line's rider key, the voucher is for this merchant and vault, it hasn't been accepted before, the line doesn't end within 6 hours, and the amount fits in *limit − already paid − accepted but not yet redeemed*. If the rider also redeems vouchers the merchant never saw, those pay the merchant too, so the merchant always receives at least what it accepted.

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

58 unit tests with **100% branch coverage** of `QAgentVault`, plus 6 invariants checked over 128,000 random calls each (reserved money is always backed and never spent or withdrawn, vouchers never overpay a line, the agent stays within its daily cap and reserve budget, an attacker never gains funds or a role). Compiled for Aevum's Shanghai EVM (`node tools/check-shanghai.mjs`).

| Contract | Address on Aevum testnet |
|---|---|
| QAgentVault v4 (live) | [`0xE4880562F4955Afb9Fb963fB85A517Ae2F0B3f61`](https://explorer-test.qday.info/address/0xe4880562f4955afb9fb963fb85a517ae2f0b3f61#code), source verified (deploy tx [`0x2c89…51d8`](https://explorer-test.qday.info/tx/0x2c89f08fb1d0bed2d8784c421245694779ba17a4b4a263d53d55aeaa50a751d8), block 5204049): passkey riders, EIP-3009 voucher windows, `payBySig`, batch settlement, `revokeIssuer` |
| QAgentVault v3 (earlier) | [`0xd3938c885348759723e5a8fa032c1ce4800c4562`](https://explorer-test.qday.info/address/0xd3938c885348759723e5a8fa032c1ce4800c4562#code) (block 4817433, passkey riders) |
| QAgentVault v2 (earlier) | [`0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62`](https://explorer-test.qday.info/address/0xf2Ba26171f3B98Eb17bc540f7CE6DE508491aB62) (deploy tx [`0xd12e…f09d`](https://explorer-test.qday.info/tx/0xd12e73a2d06b0c9b3d80541493899762724146316de872c4b16a24acbb60f09d), block 4641232) |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` |

## Credits

Built on the official [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, © PQA Labs), which provides the chain config, the tUSD8 helpers, the local fork tooling and the web app scaffold. See [NOTICE.md](NOTICE.md).
