#!/usr/bin/env bash
# Deploy the agent's ERC-4337 smart account (QAgentSessionAccount) for the current vault.
# Run it after scripts/upgrade-vault.sh: an account's vault is fixed when it is deployed.
#
#   ./scripts/deploy-session-account.sh
#
# Reads ~/.qagent.env (or $QAGENT_ENV): V (vault), RPC, ACCOUNT (owner keystore). Asks once for the password.
# Then it deploys the account (you own it, the agent holds the session key), gives it a little tQDAY for
# gas, and saves its address in packages/aevum/src/live.ts. scripts/proofs-owner.sh allows it on the vault.
#
# Overrides: AGENT, SESSION_DAYS (30), SESSION_MAX (1000000 = 1 tUSD8), PREFUND (0.02ether).
# If only the funding failed: SMART_ACCOUNT=0x… ./scripts/deploy-session-account.sh
set -euo pipefail
cd "$(dirname "$0")/.."
RESUME="${SMART_ACCOUNT:-}"

ENV_FILE="${QAGENT_ENV:-$HOME/.qagent.env}"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE."; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
for v in V RPC ACCOUNT; do
  [ -n "${!v:-}" ] || { echo "$v is not set in $ENV_FILE"; exit 1; }
done
AGENT="${AGENT:-0x66560802fb497dab6e007191fa00705724a2a475}"
ENTRY_POINT=0x0000000071727De22E5E9d8BAf0edAc6f37da032
SESSION_MAX="${SESSION_MAX:-1000000}"
UNTIL=$(( $(date +%s) + ${SESSION_DAYS:-30} * 86400 ))
PREFUND="${PREFUND:-0.02ether}"
LIVE=packages/aevum/src/live.ts
low() { tr '[:upper:]' '[:lower:]' <<<"$1"; }

live_vault="$(sed -nE 's/^export const LIVE_VAULT: Address = "(0x[0-9a-fA-F]{40})";/\1/p' "$LIVE")"
[ "$(low "$live_vault")" = "$(low "$V")" ] || { echo "$ENV_FILE has vault $V but $LIVE has $live_vault. Finish scripts/upgrade-vault.sh first."; exit 1; }

KEYSTORE="${FOUNDRY_KEYSTORES:-$HOME/.foundry/keystores}/$ACCOUNT"
[ -f "$KEYSTORE" ] || { echo "No keystore '$ACCOUNT'."; exit 1; }
umask 077
PWFILE="$(mktemp "${XDG_RUNTIME_DIR:-/tmp}/qagent-pw.XXXXXX")"
trap 'shred -u "$PWFILE" 2>/dev/null || rm -f "$PWFILE"' EXIT
read -rsp "Keystore password for $ACCOUNT: " PW; echo
printf '%s' "$PW" > "$PWFILE"; unset PW
ME="$(cast wallet address --keystore "$KEYSTORE" --password-file "$PWFILE")"
[ "$(low "$(cast call "$V" "owner()(address)" --rpc-url "$RPC")")" = "$(low "$ME")" ] || { echo "$ME is not the owner of $V"; exit 1; }
[ "$(cast code "$ENTRY_POINT" --rpc-url "$RPC")" != "0x" ] || { echo "No EntryPoint at $ENTRY_POINT on this chain."; exit 1; }

if [ -n "$RESUME" ]; then
  NEW="$RESUME"
else
  code="$(cd contracts && forge inspect src/QAgentSessionAccount.sol:QAgentSessionAccount bytecode)"
  [[ "$code" =~ ^0x[0-9a-fA-F]+$ ]] || { echo "Couldn't compile QAgentSessionAccount. Run: cd contracts && forge build"; exit 1; }
  out="$(cast send --json --legacy --rpc-url "$RPC" --keystore "$KEYSTORE" --password-file "$PWFILE" \
    --create "$code" "constructor(address,address,address,address,uint48,uint128)" \
    "$ENTRY_POINT" "$V" "$ME" "$AGENT" "$UNTIL" "$SESSION_MAX")" || { echo "  ✗ deploy failed"; exit 1; }
  NEW="$(grep -oE '"contractAddress": *"0x[0-9a-fA-F]{40}"' <<<"$out" | grep -oE '0x[0-9a-fA-F]{40}' | head -1)" || true
  [ -n "$NEW" ] || { echo "$out" | tail -5; echo "Couldn't read the new address."; exit 1; }
fi
NEW="$(cast to-check-sum-address "$NEW")"
[ "$(low "$(cast call "$NEW" "vault()(address)" --rpc-url "$RPC")")" = "$(low "$V")" ] || { echo "  ✗ $NEW is not tied to vault $V"; exit 1; }
echo "  ✓ smart account $NEW, tied to vault $V"
sed -i -E "s|^(export const LIVE_SESSION_ACCOUNT: Address = )\".*\";|\1\"$NEW\";|" "$LIVE"
echo "  ✓ saved in $LIVE"

if [ "$(cast balance "$NEW" --rpc-url "$RPC")" != "0" ]; then
  echo "  · already has tQDAY for gas"
elif cast send "$NEW" --value "$PREFUND" --legacy --rpc-url "$RPC" --keystore "$KEYSTORE" --password-file "$PWFILE" >/dev/null; then
  echo "  ✓ sent it $PREFUND of tQDAY for gas"
else
  echo "  ✗ funding failed. Run again with: SMART_ACCOUNT=$NEW ./scripts/deploy-session-account.sh"; exit 1
fi
echo
echo "Next: ./scripts/proofs-owner.sh"
