#!/usr/bin/env bash
# Publish the source of the live vault and smart account on the Aevum explorer. No keys, no transactions.
# Safe to run again. Use the same commit that was deployed.
#
#   ./scripts/verify-live.sh vault | account
#
# If you deployed with other limits or another site, set the same MAX_PER_PAYMENT, DAILY_CAP,
# APPROVAL_ABOVE, WEBAUTHN_ORIGIN and WEBAUTHN_RP_ID here.
set -euo pipefail
cd "$(dirname "$0")/.."
RPC="${RPC:-https://rpc-test.qday.info}"
LIVE=packages/aevum/src/live.ts
read_live() { sed -nE "s/^export const $1: Address = \"(0x[0-9a-fA-F]{40})\";/\1/p" "$LIVE"; }
get() { cast call "$1" "$2" --rpc-url "$RPC" | awk '{print $1}'; }
verify() {
  (cd contracts && forge verify-contract "$1" "$2" --chain 44005 --rpc-url "$RPC" --verifier blockscout \
    --verifier-url https://explorer-test.qday.info/api/ --constructor-args "$3" --watch)
}
case "${1:-}" in
  vault)
    A="$(read_live LIVE_VAULT)"
    # owner(): right after a deploy this is still the owner the constructor was given.
    args="$(cast abi-encode "constructor(address,address,(uint128,uint128,uint128),string,string)" \
      "$(get "$A" "token()(address)")" "$(get "$A" "owner()(address)")" \
      "(${MAX_PER_PAYMENT:-2000000},${DAILY_CAP:-3000000},${APPROVAL_ABOVE:-1000000})" \
      "${WEBAUTHN_ORIGIN:-https://qagent-testnet.vercel.app}" "${WEBAUTHN_RP_ID:-qagent-testnet.vercel.app}")"
    verify "$A" src/QAgentVault.sol:QAgentVault "$args" ;;
  account)
    A="$(read_live LIVE_SESSION_ACCOUNT)"
    args="$(cast abi-encode "constructor(address,address,address,address,uint48,uint128)" \
      "$(get "$A" "entryPoint()(address)")" "$(get "$A" "vault()(address)")" "$(get "$A" "owner()(address)")" \
      "$(get "$A" "sessionKey()(address)")" "$(get "$A" "validUntil()(uint48)")" "$(get "$A" "maxPerPayment()(uint128)")")"
    verify "$A" src/QAgentSessionAccount.sol:QAgentSessionAccount "$args" ;;
  *) echo "usage: ./scripts/verify-live.sh vault|account"; exit 1 ;;
esac
