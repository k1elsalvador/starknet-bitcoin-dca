#!/usr/bin/env bash
# One end-to-end buy against the Sepolia deployment in deployments/sepolia.json:
# mint mUSDC -> approve registry -> create_plan (anyone may execute) -> execute -> check balances.
#
#   ACCOUNT=dca-sepolia-deployer ./scripts/smoke-sepolia.sh
set -euo pipefail
shopt -s inherit_errexit
cd "$(dirname "$0")/.."

ACCOUNT="${ACCOUNT:?set ACCOUNT to an sncast account name}"
DEP=deployments/sepolia.json
RPC=$(python3 -c "import json; print(json.load(open('$DEP'))['rpc'])")
get() { python3 -c "import json; print(json.load(open('$DEP'))['contracts']['$1'])"; }
REG=$(get registry); USDC=$(get usdc); BTC=$(get strkbtc); ROUTER=$(get router)
ME=$(python3 -c "import json; print(json.load(open('$DEP'))['deployer'])")
SN=(sncast --account "$ACCOUNT" --wait --wait-retry-interval 10)
PAUSE="${PAUSE:-4}" # free public RPCs rate-limit bursts

call() { # address function calldata... -> raw felts, space separated
  local a=$1 f=$2 args=(); shift 2
  [ $# -gt 0 ] && args=(--calldata "$@")
  sleep "$PAUSE"
  sncast call --url "$RPC" --contract-address "$a" --function "$f" "${args[@]}" \
    | sed -n 's/^Response Raw: *\[\(.*\)\]/\1/p' | tr -d ','
}
invoke() {
  local a=$1 f=$2; shift 2
  echo "> $f" >&2
  sleep "$PAUSE"
  "${SN[@]}" invoke --url "$RPC" --contract-address "$a" --function "$f" --calldata "$@" \
    | grep -E 'Transaction Hash|transaction:' >&2
}
first() { awk '{print $1}'; }
hex2dec() { python3 -c "print(int('$1',16))"; }

NOW=$(curl -sf -X POST "$RPC" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"starknet_getBlockWithTxHashes","params":["latest"]}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["timestamp"])')

BTC_BEFORE=$(hex2dec "$(call "$BTC" balance_of "$ME" | first)")
invoke "$USDC" mint "$ME" 100000000 0                       # 100 mUSDC
invoke "$USDC" approve "$REG" 20000000 0                     # exactly one buy
# 20 mUSDC, hourly, first_at = latest block time, 1 buy, window 1 h, 30 bps, fee cap 0.05,
# allowed_executor 0 (anyone).
invoke "$REG" create_plan 20000000 3600 "$NOW" 1 3600 30 50000 0
PLAN=$(call "$REG" plan_count | first)
echo "plan_id $PLAN" >&2
echo "is_ready: $(call "$REG" is_ready "$PLAN")" >&2

# routes = Serde of one flat Route [sell, buy, exchange, percent, params_len]: 5 felts after
# the array length 1; wrapped as Array<felt252> (length 6).
invoke "$REG" execute "$PLAN" 0 6 1 "$USDC" "$BTC" "$ROUTER" 1000000000000 0 50000

BTC_AFTER=$(hex2dec "$(call "$BTC" balance_of "$ME" | first)")
REG_USDC=$(hex2dec "$(call "$USDC" balance_of "$REG" | first)")
REG_BTC=$(hex2dec "$(call "$BTC" balance_of "$REG" | first)")
READY=$(call "$REG" is_ready "$PLAN")
echo "received $((BTC_AFTER - BTC_BEFORE)) mstrkBTC sats (expected 22166); registry balances usdc=$REG_USDC btc=$REG_BTC; is_ready after: $READY"
[ $((BTC_AFTER - BTC_BEFORE)) -eq 22166 ] && [ "$REG_USDC" -eq 0 ] && [ "$REG_BTC" -eq 0 ] \
  && echo "SMOKE OK" || { echo "SMOKE FAILED"; exit 1; }
