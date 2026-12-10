#!/usr/bin/env bash
# Owner steps for the on-chain proofs and the ERC-4337 path, with one keystore password.
#
#   ./scripts/proofs-owner.sh
#
# Reads ~/.qagent.env (or $QAGENT_ENV): V, RPC, ACCOUNT (owner keystore), RIDER (passkey from /rider),
# MERCHANT, AGENT_URL. Then, on the vault:
#   1. line limits for the agent (setLinePolicy), your passkey rider and merchant approved on this vault,
#   2. the throwaway proof rider and merchant approved (keys in ~/.qagent-proof-keys.json),
#   3. the agent's smart account allowed as an agent (setAgent),
#   4. the agent opens a voucher line for the proof merchant (agent/scripts/onchain-proofs.ts open-line),
#   5. the proof rider's key revoked, as if the phone were lost (revokeIssuer),
#   6. optionally, the agent asked to keep your real merchant's line open (needs ADMIN_TOKEN).
# Safe to run again: it only sends what differs.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${QAGENT_ENV:-$HOME/.qagent.env}"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE."; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
for v in V RPC ACCOUNT RIDER MERCHANT AGENT_URL; do
  [ -n "${!v:-}" ] || { echo "$v is not set in $ENV_FILE"; exit 1; }
done
LIVE=packages/aevum/src/live.ts
read_live() { sed -nE "s/^export const $1: Address = \"(0x[0-9a-fA-F]{40})\";/\1/p" "$LIVE"; }
SMART_ACCOUNT="$(read_live LIVE_SESSION_ACCOUNT)"
export SMART_ACCOUNT
# The proof script below must use this same vault.
export VAULT_ADDRESS="$V"
live_vault="$(read_live LIVE_VAULT)"
[ "${live_vault,,}" = "${V,,}" ] || { echo "$ENV_FILE has vault $V but $LIVE has $live_vault. Finish scripts/upgrade-vault.sh first."; exit 1; }
tied="$(cast call "$SMART_ACCOUNT" "vault()(address)" --rpc-url "$RPC")"
[ "${tied,,}" = "${V,,}" ] || { echo "Smart account $SMART_ACCOUNT belongs to vault $tied. Run ./scripts/deploy-session-account.sh first."; exit 1; }
MAX_PER_LINE="${MAX_PER_LINE:-1000000}"; MAX_AGENT_RESERVED="${MAX_AGENT_RESERVED:-1500000}"; MAX_DURATION="${MAX_DURATION:-259200}"

KEYSTORE="${FOUNDRY_KEYSTORES:-$HOME/.foundry/keystores}/$ACCOUNT"
[ -f "$KEYSTORE" ] || { echo "No keystore '$ACCOUNT'."; exit 1; }
umask 077
PWFILE="$(mktemp "${XDG_RUNTIME_DIR:-/tmp}/qagent-pw.XXXXXX")"
trap 'shred -u "$PWFILE" 2>/dev/null || rm -f "$PWFILE"' EXIT
read -rsp "Keystore password for $ACCOUNT: " PW; echo
printf '%s' "$PW" > "$PWFILE"; unset PW
read -rsp "Agent ADMIN_TOKEN (Enter to skip the real merchant's line): " ADMIN_TOKEN; echo
echo

call() { cast call "$V" "$@" --rpc-url "$RPC"; }
send() {
  local label="$1"; shift
  if cast send "$V" "$@" --keystore "$KEYSTORE" --password-file "$PWFILE" --rpc-url "$RPC" --legacy >/dev/null; then
    echo "  ✓ $label"
  else
    echo "  ✗ $label failed"; exit 1
  fi
}
approve() { # kind (Merchant|Issuer) address label
  if [ "$(call "is$1(address)(bool)" "$2")" = "true" ]; then echo "  · $3 already approved"; else send "$3 approved ($2)" "set$1(address,bool)" "$2" true; fi
}

ME="$(cast wallet address --keystore "$KEYSTORE" --password-file "$PWFILE")"
[ "$(call "owner()(address)" | tr '[:upper:]' '[:lower:]')" = "${ME,,}" ] || { echo "$ME is not the owner of $V"; exit 1; }
PROOF="$(cd agent && pnpm -s proofs keys | sed -n '/^{/,/^}/p')"
P_RIDER="$(grep -o '"rider": "[^"]*' <<<"$PROOF" | cut -d'"' -f4)"
P_MERCHANT="$(grep -o '"merchant": "[^"]*' <<<"$PROOF" | cut -d'"' -f4)"
echo "Owner $ME · vault $V"
echo

echo "1. Voucher lines"
policy="$(call "linePolicy()(uint128,uint128,uint64)" | awk '{print $1}' | paste -sd, -)"
if [ "$policy" = "$MAX_PER_LINE,$MAX_AGENT_RESERVED,$MAX_DURATION" ]; then echo "  · line limits already set"; else
  send "line limits: $MAX_PER_LINE per line, $MAX_AGENT_RESERVED in total, ${MAX_DURATION}s" "setLinePolicy((uint128,uint128,uint64))" "($MAX_PER_LINE,$MAX_AGENT_RESERVED,$MAX_DURATION)"
fi
if [[ "$RIDER" =~ ^0x[0-9a-fA-F]{128}$ ]]; then
  R="${RIDER,,}"; PK_X="0x${R:2:64}"; PK_Y="0x${R:66:64}"
  RIDER="$(call "passkeyAddress(bytes32,bytes32)(address)" "$PK_X" "$PK_Y")"
  if [ "$(call "passkeys(address)(bytes32,bytes32)" "$RIDER" | head -1)" = "$PK_X" ]; then echo "  · passkey already registered"; else
    send "your passkey registered on this vault ($RIDER)" "registerPasskey(bytes32,bytes32)" "$PK_X" "$PK_Y"
  fi
fi
approve Merchant "$MERCHANT" "your merchant"
approve Issuer "$RIDER" "your rider"

echo
echo "2. Proof rider and merchant (throwaway keys)"
approve Merchant "$P_MERCHANT" "proof merchant"
if [ "$(call "issuerRevoked(address)(bool)" "$P_RIDER")" = "true" ]; then echo "  · proof rider already revoked"; else approve Issuer "$P_RIDER" "proof rider"; fi

echo
echo "3. The agent's ERC-4337 smart account"
if [ "$(call "isAgent(address)(bool)" "$SMART_ACCOUNT")" = "true" ]; then echo "  · already an agent"; else
  send "smart account $SMART_ACCOUNT allowed as an agent" "setAgent(address,bool)" "$SMART_ACCOUNT" true
fi

echo
echo "4. The agent opens the proof merchant's line"
(cd agent && pnpm -s proofs open-line | sed 's/^/  /')

echo
echo "5. Lost phone: revoking the proof rider's key"
if [ "$(call "issuerRevoked(address)(bool)" "$P_RIDER")" = "true" ]; then echo "  · already revoked"; else
  send "proof rider $P_RIDER revoked" "revokeIssuer(address)" "$P_RIDER"
fi

echo
echo "6. Your real merchant's line"
if [ -z "$ADMIN_TOKEN" ]; then echo "  · skipped (no ADMIN_TOKEN); run scripts/voucher-line.sh later"; else
  body=$(printf '{"merchant":"%s","issuer":"%s","label":"Fuel station, Ikeja","target":"0.3","refillBelow":"0.1","durationHours":48}' "$MERCHANT" "$RIDER")
  resp="$(curl -sS -X POST "$AGENT_URL/api/lines" -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' -d "$body")"
  if grep -qE '"ok": *true' <<<"$resp"; then echo "  ✓ the agent will open and keep a 0.30 tUSD8 line for $MERCHANT"; else echo "  ✗ agent said: $(tr -d '\n' <<<"$resp")"; fi
fi
unset ADMIN_TOKEN
echo
echo "Done. Next (no password needed): cd agent && pnpm proofs agent && pnpm proofs vouchers && pnpm proofs revoked && pnpm proofs userop"
