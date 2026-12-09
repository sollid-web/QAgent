#!/usr/bin/env bash
# Move QAgent to a new vault version on Aevum testnet, in one go.
#
#   ./scripts/upgrade-vault.sh
#
# Reads ~/.qagent.env (or $QAGENT_ENV): V (old vault), RPC, ACCOUNT (owner keystore).
# Asks once for the keystore password, then:
#   1. deploys the new QAgentVault (owner = you, the agent allowed),
#   2. moves the old vault's free tUSD8 into it (money still on open lines stays until they end),
#   3. registers the demo supplier (Confirmation of Payee),
#   4. points the agent and signer Workers at it and clears the old line targets,
#   5. saves V in your env file.
# Then it prints the two Vercel values to change.
#
# Overrides: AGENT (agent address), PAYEE, PAYEE_NAME, PAYEE_DAILY_CAP (6-decimal units).
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${QAGENT_ENV:-$HOME/.qagent.env}"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE."; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
for v in V RPC ACCOUNT; do
  [ -n "${!v:-}" ] || { echo "$v is not set in $ENV_FILE"; exit 1; }
done
OLD="$V"
AGENT="${AGENT:-0x66560802fb497dab6e007191fa00705724a2a475}"
PAYEE="${PAYEE:-0xbcf438F0b8b6158A4F5eAc90D47edFf086E879c5}"
PAYEE_NAME="${PAYEE_NAME:-Mama Nkechi Provisions}"
PAYEE_DAILY_CAP="${PAYEE_DAILY_CAP:-3000000}"

KEYSTORE="${FOUNDRY_KEYSTORES:-$HOME/.foundry/keystores}/$ACCOUNT"
[ -f "$KEYSTORE" ] || { echo "No keystore '$ACCOUNT'."; exit 1; }
umask 077
PWFILE="$(mktemp "${XDG_RUNTIME_DIR:-/tmp}/qagent-pw.XXXXXX")"
trap 'shred -u "$PWFILE" 2>/dev/null || rm -f "$PWFILE"' EXIT
read -rsp "Keystore password for $ACCOUNT: " PW; echo
printf '%s' "$PW" > "$PWFILE"; unset PW
TOKEN="$(cast call "$OLD" "token()(address)" --rpc-url "$RPC")"
ME="$(cast wallet address --keystore "$KEYSTORE" --password-file "$PWFILE")"

# tUSD8 has 6 decimals (TUSD8_DECIMALS in packages/aevum/src/contracts.ts).
DEC=6
units() { awk -v u="$1" -v d="$DEC" 'BEGIN{printf "%.2f", u / (10 ^ d)}'; }

call() { cast call "$@" --rpc-url "$RPC"; }
send() {
  local label="$1"; shift
  if cast send "$@" --keystore "$KEYSTORE" --password-file "$PWFILE" --rpc-url "$RPC" --legacy >/dev/null; then
    echo "  ✓ $label"
  else
    echo "  ✗ $label failed"; exit 1
  fi
}

echo "Owner $ME · old vault $OLD"
echo
echo "1. Deploying the new vault"
out="$(cd contracts && AGENT="$AGENT" forge script script/DeployVault.s.sol --rpc-url "$RPC" --broadcast --legacy \
  --keystore "$KEYSTORE" --password-file "$PWFILE" --sender "$ME" 2>&1)" || { echo "$out" | tail -20; exit 1; }
NEW="$(grep -E '^\s*QAgentVault ' <<<"$out" | awk '{print $2}' | tail -1)"
BLOCK="$(grep -E 'deploy block' <<<"$out" | awk '{print $NF}' | tail -1)"
[[ "$NEW" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "$out" | tail -20; echo "Couldn't read the new address."; exit 1; }
echo "  ✓ QAgentVault $NEW (block $BLOCK)"
[ "$(call "$NEW" "isAgent(address)(bool)" "$AGENT")" = "true" ] && echo "  ✓ agent $AGENT allowed"

echo
echo "2. Moving free tUSD8 from the old vault"
free="$(call "$OLD" "free()(uint256)" | awk '{print $1}')"
if [ "$free" != "0" ]; then
  send "withdrew $(units "$free") tUSD8 from the old vault" "$OLD" "withdraw(address,uint256)" "$ME" "$free"
fi
mine="$(call "$TOKEN" "balanceOf(address)(uint256)" "$ME" | awk '{print $1}')"
if [ "$mine" != "0" ]; then
  send "deposited $(units "$mine") tUSD8 into the new vault" "$TOKEN" "transfer(address,uint256)" "$NEW" "$mine"
fi
echo "  · still on old lines: $(units "$(call "$OLD" "reserved()(uint256)" | awk '{print $1}')") tUSD8 (comes back when they end)"

echo
echo "3. Registering the supplier"
HASH="$(cast keccak "$(tr '[:lower:]' '[:upper:]' <<<"$PAYEE_NAME" | xargs)")"
send "$PAYEE_NAME ($PAYEE)" "$NEW" "setPayee(address,bytes32,uint128,bool)" "$PAYEE" "$HASH" "$PAYEE_DAILY_CAP" true

echo
echo "4. Pointing the Workers at the new vault"
if [ -n "${SKIP_WORKERS:-}" ]; then echo "  · skipped (SKIP_WORKERS)"; else (
  pnpm install --silent >/dev/null 2>&1 || true   # new dependencies since your last pull
  cd agent
  # Every statement is CREATE … IF NOT EXISTS: adds tables new since the last deploy, keeps data.
  npx wrangler d1 execute qagent --remote --file schema.sql >/dev/null && echo "  ✓ database schema up to date"
  npx wrangler d1 execute qagent --remote --command "DELETE FROM line_targets" >/dev/null && echo "  ✓ old line targets cleared"
  npx wrangler deploy -c wrangler.signer.toml --var "VAULT_ADDRESS:$NEW" >/dev/null && echo "  ✓ signer deployed"
  npx wrangler deploy --var "VAULT_ADDRESS:$NEW" >/dev/null && echo "  ✓ agent deployed"
); fi

# Keep the config files in step, so a plain `wrangler deploy` later doesn't point back at the old vault.
sed -i -E "s|^VAULT_ADDRESS = \".*\"|VAULT_ADDRESS = \"$NEW\"|" agent/wrangler.toml agent/wrangler.signer.toml && echo "  ✓ wrangler config updated (commit it)"
sed -i "s|^export V=.*|export V=$NEW|" "$ENV_FILE"
grep -q "^export V_OLD=" "$ENV_FILE" && sed -i "s|^export V_OLD=.*|export V_OLD=$OLD|" "$ENV_FILE" || echo "export V_OLD=$OLD" >> "$ENV_FILE"
echo "  ✓ V saved in $ENV_FILE (old vault kept as V_OLD)"

echo
echo "5. On Vercel (Settings → Environment Variables), then Redeploy:"
echo "     NEXT_PUBLIC_VAULT_AEVUM        = $NEW"
echo "     NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM = $BLOCK"
