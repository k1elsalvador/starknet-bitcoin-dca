#!/usr/bin/env bash
# Creates an hourly demo plan on the Sepolia deployment (mock tokens): mints mUSDC, raises the
# allowance cumulatively (current + amount × count), then create_plan. Prints the plan id.
#
#   ACCOUNT=dca-sepolia-deployer [COUNT=16] [AMOUNT=20000000] [EXECUTOR=<addr>|0] ./scripts/demo-plan-sepolia.sh
#
# EXECUTOR defaults to the account itself (pair with scripts/executor-loop-sepolia.sh); 0 = anyone.
set -euo pipefail
shopt -s inherit_errexit
cd "$(dirname "$0")/.."

ACCOUNT="${ACCOUNT:?set ACCOUNT to an sncast account name}"
DEP=deployments/sepolia.json
RPC="${RPC:-https://starknet-sepolia-rpc.publicnode.com}"
get() { python3 -c "import json; print(json.load(open('$DEP'))['contracts']['$1'])"; }
REG=$(get registry); USDC=$(get usdc)
ME=$(python3 -c "import json; print(json.load(open('$DEP'))['deployer'])")
COUNT="${COUNT:-16}"; AMOUNT="${AMOUNT:-20000000}"; EXECUTOR="${EXECUTOR:-$ME}"
WINDOW="${WINDOW:-1800}"; LEAD="${LEAD:-300}"
SN=(sncast --account "$ACCOUNT" --wait --wait-retry-interval 10)

raw() { sed -n 's/^Response Raw: *\[\(.*\)\]/\1/p' | tr -d ','; }
call() { local a=$1 f=$2; shift 2; sleep 2; sncast call --url "$RPC" --contract-address "$a" --function "$f" ${1:+--calldata "$@"} | raw; }
invoke() { local a=$1 f=$2; shift 2; echo "> $f $*" >&2; sleep 2; "${SN[@]}" invoke --url "$RPC" --contract-address "$a" --function "$f" --calldata "$@" | grep -E 'Transaction Hash|transaction:' >&2; }

TOTAL=$((AMOUNT * COUNT))
CUR=$(python3 -c "import sys; print(int('$(call "$USDC" allowance "$ME" "$REG" | awk '{print $1}')',16))")
BAL=$(python3 -c "print(int('$(call "$USDC" balance_of "$ME" | awk '{print $1}')',16))")
[ "$BAL" -lt "$TOTAL" ] && invoke "$USDC" mint "$ME" "$TOTAL" 0
invoke "$USDC" approve "$REG" "$((CUR + TOTAL))" 0
NOW=$(curl -sf -X POST "$RPC" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"starknet_getBlockWithTxHashes","params":["latest"]}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["timestamp"])')
FIRST=$((NOW + LEAD))
invoke "$REG" create_plan "$AMOUNT" 3600 "$FIRST" "$COUNT" "$WINDOW" 30 50000 "$EXECUTOR"
PLAN=$(python3 -c "print(int('$(call "$REG" plan_count | awk '{print $1}')',16))")
echo "plan_id $PLAN: $COUNT × $AMOUNT µUSDC hourly from $(date -u -d @"$FIRST" +%FT%TZ), window ${WINDOW}s, executor $EXECUTOR"
