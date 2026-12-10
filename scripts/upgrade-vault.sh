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
#   5. saves the new address in your env file, the Worker config and packages/aevum/src/live.ts.
# Then it prints the two Vercel values to change.
#
# If a step after the deploy fails, fix it and continue with the command it prints (NEW_VAULT, NEW_BLOCK).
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

LIVE=packages/aevum/src/live.ts
NEW_VAULT="${NEW_VAULT:-}"; NEW_BLOCK="${NEW_BLOCK:-}"
if [ -n "$NEW_VAULT" ]; then
  [[ "$NEW_VAULT" =~ ^0x[0-9a-fA-F]{40}$ && "$NEW_BLOCK" =~ ^[0-9]+$ ]] || { echo "Set both NEW_VAULT (an address) and NEW_BLOCK (a number)."; exit 1; }
  [ "${NEW_VAULT,,}" != "${OLD,,}" ] || { echo "$NEW_VAULT is already the current vault."; exit 1; }
fi
# Check what would stop us halfway before spending anything.
if [ -z "${SKIP_WORKERS:-}" ]; then
  grep -qE '^database_id = "[0-9a-f-]{36}"' agent/wrangler.toml || { echo "database_id is empty in agent/wrangler.toml. Copy the id from: npx wrangler d1 list"; exit 1; }
  pnpm install --frozen-lockfile >/dev/null 2>&1 || { echo "pnpm install --frozen-lockfile failed. Run it to see why."; exit 1; }
  (cd agent && npx wrangler d1 execute qagent --remote --command "SELECT 1" >/dev/null 2>&1) || { echo "Can't reach the agent's database. Run: cd agent && npx wrangler login"; exit 1; }
fi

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
if [ -n "$NEW_VAULT" ]; then NEW="$NEW_VAULT"; BLOCK="$NEW_BLOCK"; echo "  · continuing with $NEW"; else
out="$(cd contracts && AGENT="$AGENT" forge script script/DeployVault.s.sol --rpc-url "$RPC" --broadcast --legacy \
  --keystore "$KEYSTORE" --password-file "$PWFILE" --sender "$ME" 2>&1)" || { echo "$out" | tail -20; exit 1; }
NEW="$(grep -E '^\s*QAgentVault ' <<<"$out" | awk '{print $2}' | tail -1)"
BLOCK="$(grep -E 'deploy block' <<<"$out" | awk '{print $NF}' | tail -1)"
[[ "$NEW" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "$out" | tail -20; echo "Couldn't read the new address."; exit 1; }
echo "  ✓ QAgentVault $NEW (block $BLOCK)"
fi
NEW="$(cast to-check-sum-address "$NEW")"
trap 'rc=$?; shred -u "$PWFILE" 2>/dev/null || rm -f "$PWFILE"; [ "$rc" = 0 ] || printf "\nStopped. The new vault is deployed. To continue without deploying again:\n  NEW_VAULT=%s NEW_BLOCK=%s ./scripts/upgrade-vault.sh\n" "$NEW" "$BLOCK"' EXIT
[ "$(call "$NEW" "owner()(address)" | tr '[:upper:]' '[:lower:]')" = "${ME,,}" ] || { echo "  ✗ $ME is not the owner of $NEW"; exit 1; }
[ "$(call "$NEW" "isAgent(address)(bool)" "$AGENT")" = "true" ] || send "agent allowed" "$NEW" "setAgent(address,bool)" "$AGENT" true
echo "  ✓ agent $AGENT allowed"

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
worker() { # label, then the wrangler arguments
  local label="$1" log; shift
  if log="$(cd agent && npx wrangler "$@" 2>&1)"; then echo "  ✓ $label"; else tail -15 <<<"$log"; echo "  ✗ $label: failed"; exit 1; fi
}
if [ -n "${SKIP_WORKERS:-}" ]; then echo "  · skipped (SKIP_WORKERS)"; else
  # Every statement is CREATE … IF NOT EXISTS: adds tables new since the last deploy, keeps data.
  worker "database schema up to date" d1 execute qagent --remote --yes --file schema.sql
  worker "old line targets cleared" d1 execute qagent --remote --yes --command "DELETE FROM line_targets"
  worker "signer deployed" deploy -c wrangler.signer.toml --var "VAULT_ADDRESS:$NEW"
  worker "agent deployed" deploy --var "VAULT_ADDRESS:$NEW"
fi

# Keep the config files in step, so a plain `wrangler deploy` later doesn't point back at the old vault.
sed -i -E "s|^VAULT_ADDRESS = \".*\"|VAULT_ADDRESS = \"$NEW\"|" agent/wrangler.toml agent/wrangler.signer.toml && echo "  ✓ wrangler config updated (commit it)"
sed -i "s|^export V=.*|export V=$NEW|" "$ENV_FILE"
grep -q "^export V_OLD=" "$ENV_FILE" && sed -i "s|^export V_OLD=.*|export V_OLD=$OLD|" "$ENV_FILE" || echo "export V_OLD=$OLD" >> "$ENV_FILE"
echo "  ✓ V saved in $ENV_FILE (old vault kept as V_OLD)"
version="$(sed -nE 's/^export const LIVE_VAULT_VERSION = ([0-9]+);/\1/p' "$LIVE")"
sed -i -E -e "s|^(export const LIVE_VAULT: Address = )\".*\";|\1\"$NEW\";|" \
  -e "s|^(export const LIVE_VAULT_BLOCK = ).*;|\1$BLOCK;|" \
  -e "s|^(export const LIVE_VAULT_VERSION = ).*;|\1$((version + 1));|" "$LIVE"
echo "  ✓ site and proof scripts use it too ($LIVE, commit it)"

echo
echo "5. On Vercel (Settings → Environment Variables), then Redeploy:"
echo "     NEXT_PUBLIC_VAULT_AEVUM        = $NEW"
echo "     NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM = $BLOCK"
echo
echo "6. Next"
echo "     ./scripts/verify-live.sh vault          publish the source on the explorer"
echo "     ./scripts/voucher-line.sh               open the rider's line, then try one fingerprint payment"
echo "     ./scripts/deploy-session-account.sh     the old smart account only works with the old vault"
echo "     ./scripts/proofs-owner.sh               then the on-chain proofs"
