# Developing QAgent

How the parts fit, how to run and test them on your own computer, how to deploy, and what to do when something breaks. For using the app, see [HOW-TO-USE.md](HOW-TO-USE.md).

## The parts

| Part | Folder | Runs on | What it does |
|---|---|---|---|
| Vault | `contracts/` | Aevum testnet (chain 44005) | Holds tUSD8 and enforces every rule: payees, names, caps, approvals, credit lines, vouchers. |
| Agent | `agent/` | Cloudflare Worker `qagent` + D1 database `qagent` | Every minute: reads invoices with AI, pays within the rules, manages credit lines, sends phone alerts. |
| Signer | `agent/` (`wrangler.signer.toml`) | Cloudflare Worker `qagent-signer` | Holds the agent's key; the agent reaches it through a service binding. |
| Web app | `web/` | Vercel | The site: Try it, Dashboard, Rules, Pay, Get paid, Activity, Docs. Also relays vouchers (`app/api/redeem`). |
| Shared code | `packages/aevum/` | everywhere | Contract ABI, voucher and passkey code, error text, and `live.ts` (the live addresses). |

The live vault and smart account addresses are in `packages/aevum/src/live.ts`. Scripts update it after a deploy.

## What you need

- Node 22+, pnpm 10 (`npm i -g pnpm`)
- Foundry (`curl -L https://foundry.paradigm.xyz | bash && foundryup`), then `export PATH="$HOME/.foundry/bin:$PATH"`
- For deploys: a Foundry keystore for the owner, a Cloudflare login (`npx wrangler login`), and a Vercel project

## Run everything locally

```bash
make install                                # dependencies and contract libraries
make anvil                                  # terminal 1: a local chain
make deploy-vault-local AGENT=0x70997970C51812dc3A010C7d01b50e0d17dc79C8   # prints the vault address
cp web/.env.example web/.env.local          # set NEXT_PUBLIC_NETWORKS=local and NEXT_PUBLIC_VAULT_LOCAL=<vault>
make dev                                    # http://localhost:3000
```

`make fork` runs a local copy of the real Aevum testnet instead (`make deploy-vault-fork`, `NEXT_PUBLIC_NETWORKS=fork`).

## Tests

| What | Command | Expect |
|---|---|---|
| Contracts | `cd contracts && forge test` | 132 pass. The 3 `AevumFork` tests need a fork: use `make test-fork` from the repo root |
| Contract size | `cd contracts && forge build --sizes` | `QAgentVault` under 24,576 bytes (it's close: add no Solidity without checking) |
| Agent | `cd agent && pnpm test` | 78 pass. Needs `anvil` on your PATH |
| Error wording | `cd web && pnpm test:errors` | 61 pass. Every error must be plain words |
| Types | `pnpm typecheck` | no errors |
| Full app (browser) | `./scripts/smoke.sh [section]` | Playwright run against a local chain |
| Live deployment, read-only | `./scripts/judge-preflight.sh` | no wallet needed |

## Deploy

Settings live in `~/.qagent.env` (outside the repo): `V` (vault), `RPC`, `ACCOUNT` (owner keystore), `AGENT_URL`, `RIDER`, `MERCHANT`. Secrets live in `~/qagent-secrets.txt`. Never commit either.

| Job | Command |
|---|---|
| New vault (moves funds, updates the Workers and `live.ts`) | `./scripts/upgrade-vault.sh` |
| Publish the vault's source on the explorer | `./scripts/verify-live.sh vault` |
| Smart account for the new vault | `./scripts/deploy-session-account.sh` |
| Credit line for a rider (or use Rules → Lines the agent manages) | `./scripts/voucher-line.sh` |
| On-chain proofs | `./scripts/proofs-owner.sh` |
| Agent only | `cd agent && npx wrangler deploy` |
| Web app | push to GitHub (Vercel builds it). After a new vault, set `NEXT_PUBLIC_VAULT_AEVUM` and `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM` in Vercel and redeploy |

After changing dependencies, run `pnpm install --lockfile-only`: Vercel installs from a frozen lockfile.

## When something breaks

| Problem | Cause and fix |
|---|---|
| Agent log: "Aevum network was slow" | The QDay RPC is down or slow. Check the newest block on the [explorer](https://explorer-test.qday.info). The agent retries every minute by itself. |
| `unauthorised` from the agent | Your `ADMIN_TOKEN` doesn't match the Worker's secret. Set a new one: `printf '%s' "$NEW" \| npx wrangler secret put ADMIN_TOKEN` (or Cloudflare dashboard → qagent → Settings → Variables and Secrets), and save it in `~/qagent-secrets.txt`. |
| `wrangler` can't reach the Cloudflare auth server | Network problem. Try another network, or use the Cloudflare dashboard. |
| Agent tests: only some suites run, "Cannot find package" | Dependencies are missing: `pnpm install --frozen-lockfile`. |
| `database_id = ""` in `agent/wrangler.toml` | Copy the id from `npx wrangler d1 list`. `upgrade-vault.sh` refuses to run without it. |
| The site still shows an old vault | Update both Vercel variables and redeploy; old values stay in old deployments. |
| A deploy script stopped halfway | `upgrade-vault.sh` prints a `NEW_VAULT=… NEW_BLOCK=…` command to continue without deploying again. |
| Passkey vouchers refused by the vault | The vault only accepts passkeys made on the site it was deployed for (qagent-testnet.vercel.app). Make the passkey there. |
| Out of tUSD8 | Closed or ended lines return money to the vault; the owner can `withdraw`. The faucet is limited (once per Discord account; the web faucet has a daily limit). |
| Google Fonts blocked when building | Only in some sandboxes: remove `next/font` from `web/src/app/layout.tsx` for the build, then restore it. |

More: [JUDGING.md](JUDGING.md) (evidence), [SECURITY.md](SECURITY.md), [docs/REDTEAM.md](docs/REDTEAM.md), [docs/LOAD.md](docs/LOAD.md).
