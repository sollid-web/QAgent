#!/usr/bin/env bash
# Read-only checks to run before sharing the live judge demo.
# Optional environment: RPC_URL, VAULT_ADDRESS, AGENT_URL, EXPLORER_API_BASE,
# STALE_AFTER_SECONDS, STALE_INVOICE_REF. No wallet or admin credentials are used.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

RPC_URL="${RPC_URL:-https://rpc-test.qday.info}"
VAULT_ADDRESS="${VAULT_ADDRESS:-$(sed -nE 's/^export const LIVE_VAULT: Address = "(0x[0-9a-fA-F]{40})";/\1/p' packages/aevum/src/live.ts)}"
AGENT_URL="${AGENT_URL:-https://qagent.sollid.workers.dev}"
EXPLORER_API_BASE="${EXPLORER_API_BASE:-https://explorer-test.qday.info/api/v2/transactions}"
STALE_AFTER_SECONDS="${STALE_AFTER_SECONDS:-3600}"
STALE_INVOICE_REF="${STALE_INVOICE_REF:-APR-1796825928}"
failures=0

pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; failures=$((failures + 1)); }

for command in cast curl python3; do
  if ! command -v "$command" >/dev/null 2>&1; then
    fail "Required command not found: $command"
  fi
done
if [ "$failures" -gt 0 ]; then exit 1; fi
if ! [[ "$STALE_AFTER_SECONDS" =~ ^[0-9]+$ ]]; then
  fail "STALE_AFTER_SECONDS must be a non-negative integer"
  exit 1
fi

printf 'QAgent judge preflight · %s\n\n' "$(date -u '+%Y-%m-%d %H:%M:%S UTC')"

printf '1. Live vault on chain 44005\n'
if chain_id="$(cast chain-id --rpc-url "$RPC_URL" 2>/dev/null)" && [ "$chain_id" = "44005" ]; then
  pass "RPC chain ID is 44005"
else
  fail "RPC unavailable or returned chain ID ${chain_id:-unknown} (expected 44005)"
fi

if code="$(cast code "$VAULT_ADDRESS" --rpc-url "$RPC_URL" 2>/dev/null)" && [ -n "$code" ] && [ "$code" != "0x" ]; then
  pass "live vault has deployed bytecode at $VAULT_ADDRESS (${#code} hex characters)"
  if token="$(cast call "$VAULT_ADDRESS" 'token()(address)' --rpc-url "$RPC_URL" 2>/dev/null)"; then
    token="${token%% *}"
    if balance="$(cast call "$token" 'balanceOf(address)(uint256)' "$VAULT_ADDRESS" --rpc-url "$RPC_URL" 2>/dev/null)" &&
      free="$(cast call "$VAULT_ADDRESS" 'free()(uint256)' --rpc-url "$RPC_URL" 2>/dev/null)" &&
      reserved="$(cast call "$VAULT_ADDRESS" 'reserved()(uint256)' --rpc-url "$RPC_URL" 2>/dev/null)"; then
      balance="${balance%% *}"
      free="${free%% *}"
      reserved="${reserved%% *}"
      if python3 - "$balance" "$free" "$reserved" <<'PY'
import sys
balance, free, reserved = map(int, sys.argv[1:])
def fmt(value):
    return f"{value // 1_000_000}.{value % 1_000_000:06d}"
print(f"      tUSD8 balance {fmt(balance)} · free {fmt(free)} · reserved {fmt(reserved)}")
raise SystemExit(0 if balance == free + reserved else 1)
PY
      then
        pass "vault token balance matches free + reserved"
      else
        fail "could not format balances or vault balance differs from free + reserved"
      fi
    else
      fail "could not read token balance, free balance, and reserved balance"
    fi
  else
    fail "could not read the vault's token address"
  fi
else
  fail "live vault bytecode is missing or RPC read failed at $VAULT_ADDRESS"
fi

printf '\n2. Agent heartbeat and invoice queue\n'
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/qagent-judge-preflight.XXXXXX")" || {
  fail "could not create temporary directory"
  exit 1
}
trap 'rm -f "$tmp_dir/status.json" "$tmp_dir/invoices.json"; rmdir "$tmp_dir" 2>/dev/null || true' EXIT

if curl -fsS --max-time 10 "$AGENT_URL/api/status" -o "$tmp_dir/status.json"; then
  if python3 - "$tmp_dir/status.json" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    counts = data.get("invoices", {})
    age = data.get("lastTickSecondsAgo")
    print(f"      heartbeat age: {age if age is not None else 'unknown'}s · invoice counts: {counts}")
    if not data.get("running"):
        print("      daemon heartbeat is stale or missing")
        raise SystemExit(1)
except (OSError, ValueError, TypeError) as error:
    print(f"      invalid /api/status response: {error}")
    raise SystemExit(1)
PY
  then
    pass "agent heartbeat is running"
  else
    fail "agent heartbeat is stale, missing, or malformed"
  fi
else
  fail "GET $AGENT_URL/api/status failed"
fi

if curl -fsS --max-time 10 "$AGENT_URL/api/invoices" -o "$tmp_dir/invoices.json"; then
  if python3 - "$tmp_dir/invoices.json" "$STALE_INVOICE_REF" "$STALE_AFTER_SECONDS" <<'PY'
import json, sys, time
path, target, threshold = sys.argv[1], sys.argv[2], int(sys.argv[3])
pending = {"queued", "submitting", "awaiting_approval"}
try:
    rows = json.load(open(path, encoding="utf-8"))
    if not isinstance(rows, list):
        raise ValueError("invoice response is not a list")
    now = int(time.time())
    counts = {}
    stale = []
    for row in rows:
        status = row.get("status", "unknown")
        counts[status] = counts.get(status, 0) + 1
        updated = int(row.get("updated_at") or row.get("created_at") or now)
        age = max(0, now - updated)
        if status in pending and age >= threshold and row.get("ref") != target:
            stale.append((row.get("ref", "(no ref)"), status, age))
    print(f"      queue: {counts or 'empty'}")
    target_rows = [r for r in rows if r.get("ref") == target and r.get("status") in pending]
    for row in target_rows:
        updated = int(row.get("updated_at") or row.get("created_at") or now)
        age = max(0, now - updated)
        print(f"      held on purpose: {target} · {row.get('status')} · {age}s old · request #0, no money moved, lapses after 7 days")
    for ref, status, age in stale:
        print(f"      STALE pending invoice: {ref} · {status} · {age}s old")
    if stale:
        print("      Clear or resolve these in the owner dashboard before judging.")
        raise SystemExit(1)
    if not target_rows:
        print(f"      {target} is not waiting on the owner")
    print("      no unexpected pending invoices")
except (OSError, ValueError, TypeError) as error:
    print(f"      invalid /api/invoices response: {error}")
    raise SystemExit(1)
PY
  then
    pass "invoice queue has no stale unapproved items"
  else
    fail "stale or malformed invoice queue; review the owner dashboard"
  fi
else
  fail "GET $AGENT_URL/api/invoices failed"
fi

printf '\n3. Explorer proof transactions\n'
if python3 - "$ROOT/docs/onchain-proofs.json" "$EXPLORER_API_BASE" "$VAULT_ADDRESS" <<'PY'
import concurrent.futures
import json
import sys
import urllib.error
import urllib.request

proof_file, base = sys.argv[1], sys.argv[2].rstrip("/")
try:
    with open(proof_file, encoding="utf-8") as source:
        attempts = json.load(source)["attempts"]
except (OSError, KeyError, ValueError, TypeError) as error:
    print(f"      could not load proof list: {error}")
    raise SystemExit(1)

vault = json.load(open(proof_file, encoding="utf-8")).get("vault", "")
if vault.lower() != sys.argv[3].lower():
    print(f"      the proofs are for {vault}, but the live vault is {sys.argv[3]}: run them again")
    raise SystemExit(1)
if len(attempts) != 16 or len({a.get("tx_hash", "").lower() for a in attempts}) != 16:
    print(f"      expected 16 unique revert proofs, found {len(attempts)}")
    raise SystemExit(1)

def fetch_json(url):
    request = urllib.request.Request(url, headers={"accept": "application/json", "user-agent": "QAgent-judge-preflight/1"})
    with urllib.request.urlopen(request, timeout=12) as response:
        return json.load(response)

def verify(attempt):
    tx_hash = attempt["tx_hash"]
    expected = attempt["refusedWith"]
    try:
        tx = fetch_json(f"{base}/{tx_hash}")
        if tx.get("hash", "").lower() != tx_hash.lower():
            return False, tx_hash, "explorer returned a different transaction"
        if attempt.get("group") == "userop":
            if tx.get("status") != "ok" or tx.get("method") != "handleOps":
                return False, tx_hash, f"expected successful handleOps wrapper, got {tx.get('status')}/{tx.get('method')}"
            events = fetch_json(f"{base}/{tx_hash}/logs").get("items", [])
            event = next(
                (e.get("decoded") for e in events
                 if "UserOperationEvent(" in ((e.get("decoded") or {}).get("method_call") or "")),
                None,
            )
            reason = next(
                (e.get("decoded") for e in events
                 if "UserOperationRevertReason(" in ((e.get("decoded") or {}).get("method_call") or "")),
                None,
            )
            params = {p.get("name"): p.get("value") for p in (event or {}).get("parameters", [])}
            reason_params = {p.get("name"): p.get("value") for p in (reason or {}).get("parameters", [])}
            revert_data = str(reason_params.get("arg3", "")).lower()
            # UnknownPayee(address)'s selector is embedded in the account-abstraction revert payload.
            if params.get("success") not in (False, "false") or "e751362a" not in revert_data:
                return False, tx_hash, "failed UserOperationEvent / UnknownPayee revert proof missing"
            return True, tx_hash, f"UserOperationEvent success=false · {expected}"
        if tx.get("status") != "error":
            return False, tx_hash, f"expected reverted tx, got status {tx.get('status')}"
        method = (tx.get("revert_reason") or {}).get("method_call", "")
        if not method.startswith(expected + "("):
            return False, tx_hash, f"expected {expected}, explorer reports {method or 'no decoded revert'}"
        return True, tx_hash, f"reverted · {expected}"
    except (OSError, ValueError, KeyError, TypeError, urllib.error.URLError) as error:
        return False, tx_hash, f"explorer lookup failed: {error}"

failures = 0
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    results = list(pool.map(verify, attempts))
for ok, tx_hash, detail in results:
    print(f"      {'PASS' if ok else 'FAIL'} {tx_hash[:14]}… · {detail}")
    failures += not ok
print(f"      explorer verified {len(results) - failures}/{len(attempts)} proofs")
raise SystemExit(1 if failures else 0)
PY
then
  pass "all 16 revert proofs are present on the explorer"
else
  fail "one or more revert proofs could not be verified"
fi

printf '\n'
if [ "$failures" -eq 0 ]; then
  printf 'READY  All judge preflight checks passed.\n'
  exit 0
fi
printf 'NOT READY  %s preflight check(s) failed.\n' "$failures"
exit 1
