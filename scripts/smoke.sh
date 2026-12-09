#!/usr/bin/env bash
# Browser smoke pass on a throwaway local chain. Nothing touches Aevum or your keys.
#
#   ./scripts/smoke.sh              all four checks
#   ./scripts/smoke.sh try          one of: try | network | rules | merchant | recovery | faucet
#
# Starts anvil on :8545, deploys MockUSD8 + QAgentVault, builds the web app for the local chain
# with an anvil relayer key, serves it on :3100, runs web/e2e/smoke.ts in a headless browser,
# and stops everything. Screenshots land in web/e2e/out-*.png.
#
# First time only: cd web && npx playwright install chromium
# (or set CHROME_PATH=/usr/bin/google-chrome to use an installed Chrome).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"

busy() { (exec 3<>/dev/tcp/127.0.0.1/"$1") 2>/dev/null; }
free_port() { # stop a leftover from an earlier smoke run (anvil or next on our ports)
  local pids
  pids="$( (command -v lsof >/dev/null && lsof -ti tcp:"$1") || (command -v fuser >/dev/null && fuser "$1"/tcp 2>/dev/null) || true)"
  for pid in $pids; do
    if ps -o args= -p "$pid" 2>/dev/null | grep -qE "anvil|next-server|next start|node"; then kill "$pid" 2>/dev/null || true; fi
  done
  sleep 1
}
for p in 8545 3100; do
  if busy "$p"; then free_port "$p"; fi
  if busy "$p"; then echo "Port $p is busy with something other than a smoke run. Stop it first (lsof -i :$p shows what)."; exit 1; fi
done

PIDS=()
cleanup() {
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  # next start spawns next-server as a child: free the ports too.
  free_port 3100 >/dev/null 2>&1 || true
  free_port 8545 >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "• anvil"
anvil --port 8545 --silent > /tmp/qagent-smoke-anvil.log 2>&1 &
PIDS+=($!)
for _ in $(seq 30); do cast block-number --rpc-url http://127.0.0.1:8545 >/dev/null 2>&1 && break; sleep 0.5; done

echo "• deploying the vault"
make deploy-vault-local > /tmp/qagent-smoke-deploy.log 2>&1 || { tail -20 /tmp/qagent-smoke-deploy.log; exit 1; }

echo "• building the web app for the local chain (a minute or two)"
cd "$ROOT/web"
export NEXT_PUBLIC_NETWORKS=local
export NEXT_PUBLIC_VAULT_LOCAL=0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512
export NEXT_PUBLIC_AGENT_URL=http://agent.invalid # nothing there: pages must explain that plainly; the errors section fakes its answers
# anvil account 5: a throwaway relayer key that only exists on this local chain
export RELAYER_PRIVATE_KEY=0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba
npx next build > /tmp/qagent-smoke-build.log 2>&1 || { tail -30 /tmp/qagent-smoke-build.log; exit 1; }
npx next start -p 3100 > /tmp/qagent-smoke-web.log 2>&1 &
PIDS+=($!)
for _ in $(seq 60); do curl -sf -o /dev/null http://localhost:3100/ && break; sleep 0.5; done

echo "• running the browser checks"
npx tsx e2e/smoke.ts "${1:-}"
