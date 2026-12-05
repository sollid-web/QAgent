#!/usr/bin/env bash
# Set up a real offline-voucher line on the vault, managed by the agent, in one go.
#
#   ./scripts/voucher-line.sh
#
# Reads addresses from ~/.qagent.env (or $QAGENT_ENV): V, RPC, ACCOUNT, AGENT_URL, RIDER, MERCHANT.
# RIDER can be a rider address (PIN key) or a passkey public key as shown on /rider (0x + 128 hex);
# a passkey is registered on the vault first.
# Asks once for your keystore password and the agent's ADMIN_TOKEN, then:
#   1. lets the agent manage lines (setLinePolicy) within small limits,
#   2. approves MERCHANT and RIDER for agent lines,
#   3. asks the agent to keep a line open for MERCHANT,
#   4. waits until the agent has opened it on-chain.
# Safe to run again: it only re-sends settings that differ.
#
# Override the defaults with env vars: MAX_PER_LINE, MAX_AGENT_RESERVED (6-decimal units),
# MAX_DURATION (seconds), LINE_TARGET, LINE_REFILL_BELOW (tUSD8), LINE_HOURS, LINE_LABEL.
set -euo pipefail

ENV_FILE="${QAGENT_ENV:-$HOME/.qagent.env}"
[ -f "$ENV_FILE" ] || { echo "No $ENV_FILE. Create it first (see the README)."; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
for v in V RPC ACCOUNT AGENT_URL RIDER MERCHANT; do
  [ -n "${!v:-}" ] || { echo "$v is not set in $ENV_FILE"; exit 1; }
done
MAX_PER_LINE="${MAX_PER_LINE:-1000000}"            # 1 tUSD8 per line
MAX_AGENT_RESERVED="${MAX_AGENT_RESERVED:-1500000}" # 1.5 tUSD8 across all agent lines
MAX_DURATION="${MAX_DURATION:-259200}"              # 3 days
LINE_TARGET="${LINE_TARGET:-1}"
LINE_REFILL_BELOW="${LINE_REFILL_BELOW:-0.3}"
LINE_HOURS="${LINE_HOURS:-48}"
LINE_LABEL="${LINE_LABEL:-Fuel station, Ikeja}"

echo "Vault    $V"
echo "Merchant $MERCHANT"
echo "Rider    $RIDER"
echo

# The keystore password goes in a private temp file that Foundry reads (--password-file), and is
# deleted on exit. It's never on the command line or in your shell history.
KEYSTORE="${FOUNDRY_KEYSTORES:-$HOME/.foundry/keystores}/$ACCOUNT"
[ -f "$KEYSTORE" ] || { echo "No keystore '$ACCOUNT' in $(dirname "$KEYSTORE"). Check ACCOUNT in $ENV_FILE."; exit 1; }
umask 077
PWFILE="$(mktemp "${XDG_RUNTIME_DIR:-/tmp}/qagent-pw.XXXXXX")"
trap 'shred -u "$PWFILE" 2>/dev/null || rm -f "$PWFILE"' EXIT
read -rsp "Keystore password for $ACCOUNT: " PW; echo
printf '%s' "$PW" > "$PWFILE"; unset PW
read -rsp "Agent ADMIN_TOKEN: " ADMIN_TOKEN; echo
echo

# tUSD8 has 6 decimals (TUSD8_DECIMALS in packages/aevum/src/contracts.ts).
DEC=6
units() { awk -v u="$1" -v d="$DEC" 'BEGIN{printf "%.2f", u / (10 ^ d)}'; }

call() { cast call "$V" "$@" --rpc-url "$RPC"; }
send() {
  local label="$1"; shift
  if cast send "$V" "$@" --keystore "$KEYSTORE" --password-file "$PWFILE" --rpc-url "$RPC" --legacy >/dev/null; then
    echo "  ✓ $label"
  else
    echo "  ✗ $label failed"; exit 1
  fi
}

echo "1. Owner settings on the vault"
# RIDER is either an address (PIN key) or a passkey's public key (0x + 128 hex, from /rider).
if [[ "$RIDER" =~ ^0x[0-9a-fA-F]{128}$ ]]; then
  R="${RIDER,,}"; PK_X="0x${R:2:64}"; PK_Y="0x${R:66:64}"
  RIDER="$(call "passkeyAddress(bytes32,bytes32)(address)" "$PK_X" "$PK_Y")"
  if [ "$(call "passkeys(address)(bytes32,bytes32)" "$RIDER" | head -1)" = "$PK_X" ]; then
    echo "  · passkey already registered ($RIDER)"
  else
    send "passkey registered: $RIDER" "registerPasskey(bytes32,bytes32)" "$PK_X" "$PK_Y"
  fi
fi
policy="$(call "linePolicy()(uint128,uint128,uint64)" | awk '{print $1}' | paste -sd, -)"
if [ "$policy" = "$MAX_PER_LINE,$MAX_AGENT_RESERVED,$MAX_DURATION" ]; then
  echo "  · line limits already set"
else
  send "line limits: $MAX_PER_LINE per line, $MAX_AGENT_RESERVED in total, ${MAX_DURATION}s" \
    "setLinePolicy((uint128,uint128,uint64))" "($MAX_PER_LINE,$MAX_AGENT_RESERVED,$MAX_DURATION)"
fi
if [ "$(call "isMerchant(address)(bool)" "$MERCHANT")" = "true" ]; then
  echo "  · merchant already approved"
else
  send "merchant approved" "setMerchant(address,bool)" "$MERCHANT" true
fi
if [ "$(call "issuerRevoked(address)(bool)" "$RIDER")" = "true" ]; then
  echo "  ✗ rider key $RIDER was revoked on this vault (lost or compromised phone) and can't be approved again."
  echo "    Make a new key or passkey on /rider and use that as RIDER."
  exit 1
fi
if [ "$(call "isIssuer(address)(bool)" "$RIDER")" = "true" ]; then
  echo "  · rider already approved"
else
  send "rider approved" "setIssuer(address,bool)" "$RIDER" true
fi

echo
echo "2. Asking the agent to keep a line open"
body=$(printf '{"merchant":"%s","issuer":"%s","label":"%s","target":"%s","refillBelow":"%s","durationHours":%s}' \
  "$MERCHANT" "$RIDER" "$LINE_LABEL" "$LINE_TARGET" "$LINE_REFILL_BELOW" "$LINE_HOURS")
resp="$(curl -sS -X POST "$AGENT_URL/api/lines" -H "authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' -d "$body")"
unset ADMIN_TOKEN
if grep -qE '"ok": *true' <<<"$resp"; then
  echo "  ✓ the agent will manage the line for $LINE_LABEL"
else
  echo "  ✗ agent said: $(tr -d '\n' <<<"$resp")"; exit 1
fi

echo
echo "3. Waiting for the agent to open the line (it runs every minute)…"
for _ in $(seq 1 36); do
  line="$(call "lines(address)(address,uint64,uint128,uint128,uint64,bool)" "$MERCHANT")"
  limit="$(sed -n 3p <<<"$line" | awk '{print $1}')"
  if [ "$limit" != "0" ]; then
    id="$(sed -n 5p <<<"$line" | awk '{print $1}')"
    echo "  ✓ line #$id is open: $(units "$limit") tUSD8 reserved for this merchant"
    echo
    echo "Next, on the phones:"
    echo "  merchant: /merchant → enter $MERCHANT → Save line to this phone"
    echo "  rider:    /rider → enter the merchant → wait a second"
    echo "  then airplane mode on both, sign with your fingerprint, scan, accept; back online, Redeem."
    exit 0
  fi
  sleep 5
done
echo "  The line isn't open after 3 minutes. Check the agent's log: curl -s $AGENT_URL/api/log?limit=5"
exit 1
