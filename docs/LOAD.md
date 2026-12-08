# Load test: 50 invoices at once

`agent/scripts/load-test.ts` pushes a burst of invoices at the agent's real HTTP API and engine,
against the real vault contract on a local chain that mines a block every 2 seconds, and times how
long it takes until every one has settled on-chain.

```
cd agent && pnpm load                     # 50 invoices, 2-second blocks
N=100 BLOCK_TIME=3 pnpm load              # any size, any block time
```

## Results (Dec 8, 2026)

| | Before | After |
|---|---|---|
| 50 invoices settled | 201 s of agent time, over 10 ticks (≈ 10 min with a one-minute cron) | **8.7 s, in 1 tick** |
| Throughput | 15 payments a minute | **345 payments a minute** |
| Outcome | 50 paid | 50 paid, 0 failed |
| API: accepting an invoice | p50 20 ms, p95 32 ms | p50 30 ms, p95 44 ms |
| Gas per payment | 92,190 | 92,190 |

**What changed.** The agent used to take 5 invoices per tick and wait for each payment to land
before sending the next: one payment per block at best, and a burst queued for minutes. Now each
tick sends a batch back to back with consecutive nonces, waits for all the receipts together, and
keeps taking batches (25 at a time) for up to 20 seconds. All 50 landed in 2 blocks.

**Safety is unchanged.** Every payment still goes through the vault's `check()` dry run, the
fingerprint, and the separate signer. Because a batch is sent before any of it lands, the vault can't
yet see the earlier payments, so the agent keeps running totals of the same caps the vault enforces
(daily cap, each payee's daily cap, free balance). Anything that would go over stays queued, and the
next tick the vault's own `check()` decides. Tested in `agent/test/batch.test.ts`: 3 × 99 tUSD8
against a 300 daily cap with 30 already spent sends two, holds the third, and the vault then
refuses it (no failed transactions, no wasted gas).

## Against the live agent

Same script, against the deployed agent on Aevum testnet. It spends N × 0.001 tUSD8 plus gas:

```
AGENT_URL=https://qagent.sollid.workers.dev ADMIN_TOKEN=… \
PAYEE=0xbcf438F0b8b6158A4F5eAc90D47edFf086E879c5 PAYEE_NAME="Mama Nkechi Provisions" \
pnpm load --live
```
