#!/usr/bin/env bash
# Minimal executor for Sepolia demo plans (mock router): every minute, for each plan id given,
# asks is_ready and calls execute when a slot is open. Stops when no listed plan has buys left.
# A stand-in for the starknet-job-worker `dca` adapter; it holds no keys itself (sncast account).
#
#   ACCOUNT=dca-sepolia-deployer ./scripts/executor-loop-sepolia.sh <plan_id> [<plan_id>...]
set -uo pipefail
cd "$(dirname "$0")/.."

ACCOUNT="${ACCOUNT:?set ACCOUNT to an sncast account name}"
DEP=deployments/sepolia.json
RPC="${RPC:-https://starknet-sepolia-rpc.publicnode.com}"
get() { python3 -c "import json; print(json.load(open('$DEP'))['contracts']['$1'])"; }
REG=$(get registry); USDC=$(get usdc); BTC=$(get strkbtc); ROUTER=$(get router)
FEE="${FEE:-50000}"   # worker fee per buy, µUSDC (≤ the plan's max_worker_fee)
[ $# -gt 0 ] || { echo "usage: $0 <plan_id>..."; exit 2; }

raw() { sed -n 's/^Response Raw: *\[\(.*\)\]/\1/p' | tr -d ','; }
log() { echo "$(date -u +%FT%TZ) $*"; }

while :; do
  live=0
  for PLAN in "$@"; do
    # get_plan: owner, allowed_executor, generation, amount_in, interval, next_at, window, remaining, slippage, max_fee, epoch, paused, exists
    P=$(sncast call --url "$RPC" --contract-address "$REG" --function get_plan --calldata "$PLAN" 2>/dev/null | raw) || { live=1; log "plan $PLAN: read failed, retrying"; continue; }
    read -r -a F <<<"$P"
    [ "${#F[@]}" -ge 13 ] || { live=1; log "plan $PLAN: short read, retrying"; continue; }
    REMAINING=$((F[7])); EPOCH=$((F[10]))
    [ "$REMAINING" -gt 0 ] && live=1 || continue
    R=$(sncast call --url "$RPC" --contract-address "$REG" --function is_ready --calldata "$PLAN" 2>/dev/null | raw)
    read -r READY NEXT <<<"$R"
    if [ "$((READY))" -eq 1 ]; then
      log "plan $PLAN: ready (remaining $REMAINING, epoch $EPOCH) -> execute"
      OUT=$(sncast --account "$ACCOUNT" --wait --wait-retry-interval 10 invoke --url "$RPC" --contract-address "$REG" --function execute \
        --calldata "$PLAN" "$EPOCH" 6 1 "$USDC" "$BTC" "$ROUTER" 1000000000000 0 "$FEE" 2>&1)
      log "plan $PLAN: $(echo "$OUT" | grep -E 'Transaction Hash|transaction:|Error|error' | head -2 | tr '\n' ' ')"
    fi
    sleep 3
  done
  [ "$live" -eq 1 ] || { log "no listed plan has buys left; exiting"; exit 0; }
  sleep 60
done
