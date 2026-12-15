#!/usr/bin/env bash
# Sepolia deployment of DcaRegistry + mocks (TestToken mUSDC/mstrkBTC, MockOracle, MockRouter).
# v2 (2026-12-15): wallet-listable TestTokens and a registry on them; v1 (MockERC20) is in sepolia-v1.json.
#
# Sepolia only: the script refuses any RPC whose chain id is not SN_SEPOLIA. Mainnet is Phase 6b
# and needs explicit approval.
#
# Deterministic: every contract is deployed through the UDC with a fixed salt and `unique = false`,
# so addresses depend only on class hash, salt and constructor calldata (not on the deployer).
#
#   ACCOUNT=dca-sepolia-deployer ./scripts/deploy-sepolia.sh
#
# Writes deployments/sepolia.json. Re-running skips declared classes and deployed addresses.
set -euo pipefail
shopt -s inherit_errexit
cd "$(dirname "$0")/.."

ACCOUNT="${ACCOUNT:?set ACCOUNT to an sncast account name}"
# publicnode Sepolia cannot compile Sierra 1.10 classes (2026-12-09); ZAN is sncast's own default.
RPC="${RPC:-https://api.zan.top/public/starknet-sepolia/rpc/v0_10}"
OUT=deployments/sepolia.json
SN_SEPOLIA=0x534e5f5345504f4c4941
BTC_PAIR=0x4254432f555344   # 'BTC/USD'
USDC_PAIR=0x555344432f555344 # 'USDC/USD'
MAX_ORACLE_AGE=900
MIN_SOURCES=3

rpc() { # method params-json
  curl -sf -X POST "$RPC" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}"
}
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
# ByteArray constructor argument (short strings only): pending-word encoding [0, word, len].
bytearray() { python3 -c "import sys; b=sys.argv[1].encode(); assert len(b) < 31; print(0, hex(int.from_bytes(b, 'big')), len(b))" "$1"; }

chain=$(rpc starknet_chainId '[]' | json 'd["result"]')
[ "$chain" = "$SN_SEPOLIA" ] || { echo "refusing: chain id $chain is not SN_SEPOLIA" >&2; exit 1; }

# Slow polling and a pause per transaction: free public RPCs rate-limit bursts.
SN=(sncast --account "$ACCOUNT" --wait --wait-retry-interval 10)
PAUSE="${PAUSE:-4}"
deployed() { # address -> 0/1
  rpc starknet_getClassHashAt "[\"latest\",\"$1\"]" | python3 -c \
    'import json,sys; d=json.load(sys.stdin); sys.exit(0 if "result" in d else 1)'
}

declare_class() { # name -> class hash
  local name=$1 hash
  hash=$(sncast utils class-hash --contract-name "$name" 2>/dev/null | sed -n 's/^Class Hash: *//p')
  if rpc starknet_getClass "[\"latest\",\"$hash\"]" | grep -q '"result"'; then
    echo "  $name already declared: $hash" >&2
  else
    echo "  declaring $name ($hash)" >&2
    sleep "$PAUSE"
    "${SN[@]}" declare --url "$RPC" --contract-name "$name" >&2 || { echo "declare $name failed" >&2; exit 1; }
  fi
  echo "$hash"
}

deploy() { # label class salt calldata... -> address
  local label=$1 class=$2 salt=$3; shift 3
  local addr args=() out
  [ $# -gt 0 ] && args=(--constructor-calldata "$@")
  # Deterministic UDC address: a dry run reports it if the contract already exists.
  out=$(sncast --account "$ACCOUNT" --json deploy --url "$RPC" --class-hash "$class"     --salt "$salt" "${args[@]}" --dry-run 2>&1 || true)
  addr=$(grep -oE 'already deployed at address 0x[0-9a-fA-F]+' <<<"$out" | head -1 | awk '{print $NF}' || true)
  if [ -n "$addr" ]; then
    echo "  $label already deployed at $addr" >&2
    echo "$addr"
    return
  fi
  sleep "$PAUSE"
  # --json --wait prints progress lines too; keep the one carrying the address.
  out=$("${SN[@]}" --json deploy --url "$RPC" --class-hash "$class" --salt "$salt" "${args[@]}")     || { echo "deploy of $label failed: $out" >&2; exit 1; }
  addr=$(grep '"contract_address"' <<<"$out" | tail -1 | json 'd["contract_address"]' || true)
  [ -n "$addr" ] || { echo "deploy of $label returned no address: $out" >&2; exit 1; }
  echo "  $label deployed at $addr" >&2
  echo "$addr"
}

existing() { # key -> address from $OUT if it is deployed on chain
  [ -f "$OUT" ] || return 1
  local a
  a=$(json "d['contracts'].get('$1','')" < "$OUT") || return 1
  [ -n "$a" ] && deployed "$a" && echo "$a"
}

deploy_once() { # key label class salt calldata...
  local key=$1; shift
  existing "$key" || deploy "$@"
}

invoke() { # address function calldata...
  local addr=$1 fn=$2; shift 2
  echo "  invoke $fn on $addr" >&2
  sleep "$PAUSE"
  "${SN[@]}" invoke --url "$RPC" --contract-address "$addr" --function "$fn" --calldata "$@" >&2
}

scarb --release build >/dev/null

echo "Declaring" >&2
H_TOKEN=$(declare_class TestToken)
H_ORACLE=$(declare_class MockOracle)
H_ROUTER=$(declare_class MockRouter)
H_REGISTRY=$(declare_class DcaRegistry)

echo "Deploying" >&2
USDC=$(deploy_once usdc mUSDC "$H_TOKEN" 0xdca101 $(bytearray "Mock USDC (testnet)") $(bytearray mUSDC) 6)
BTC=$(deploy_once strkbtc mstrkBTC "$H_TOKEN" 0xdca102 $(bytearray "Mock strkBTC (testnet)") $(bytearray mstrkBTC) 8)
ORACLE=$(deploy_once oracle MockOracle "$H_ORACLE" 0xdca003)
# Router pays 1 sat per 900 µUSDC (= BTC at 90 000 USD, the oracle price below).
ROUTER=$(deploy_once router MockRouter "$H_ROUTER" 0xdca004 1 0 900 0)
REGISTRY=$(deploy_once registry DcaRegistry "$H_REGISTRY" 0xdca105 \
  "$USDC" "$BTC" "$ROUTER" "$ORACLE" "$BTC_PAIR" "$USDC_PAIR" "$MAX_ORACLE_AGE" "$MIN_SOURCES")

echo "Configuring mocks" >&2
# BTC/USD 90 000 (8 dp, 10 sources), USDC/USD 1.0 (6 dp, 9 sources), both Some(0) expiration
# like mainnet, both in live mode (timestamp = block time) so unattended runs never go stale.
invoke "$ORACLE" set_price "$BTC_PAIR" 9000000000000 8 0 10 0 0
invoke "$ORACLE" set_live "$BTC_PAIR" 1
invoke "$ORACLE" set_price "$USDC_PAIR" 1000000 6 0 9 0 0
invoke "$ORACLE" set_live "$USDC_PAIR" 1
# Router liquidity: 1 000 mstrkBTC.
invoke "$BTC" mint "$ROUTER" 100000000000 0

mkdir -p deployments
cat > "$OUT" <<EOF
{
  "chain": "SN_SEPOLIA",
  "chainIdHex": "$SN_SEPOLIA",
  "rpc": "$RPC",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "deployer": "$(python3 -c "import json,os; d=json.load(open(os.path.expanduser('~/.starknet_accounts/starknet_open_zeppelin_accounts.json'))); print(next(n[\"$ACCOUNT\"][\"address\"] for n in d.values() if \"$ACCOUNT\" in n))")",
  "udc": { "unique": false, "salts": { "usdc": "0xdca101", "strkbtc": "0xdca102", "oracle": "0xdca003", "router": "0xdca004", "registry": "0xdca105" } },
  "classHashes": {
    "DcaRegistry": "$H_REGISTRY",
    "TestToken": "$H_TOKEN",
    "MockOracle": "$H_ORACLE",
    "MockRouter": "$H_ROUTER"
  },
  "contracts": {
    "registry": "$REGISTRY",
    "usdc": "$USDC",
    "strkbtc": "$BTC",
    "oracle": "$ORACLE",
    "router": "$ROUTER"
  },
  "registryConstructor": {
    "token_in": "$USDC", "token_out": "$BTC", "router": "$ROUTER", "oracle": "$ORACLE",
    "btc_pair_id": "$BTC_PAIR", "usdc_pair_id": "$USDC_PAIR",
    "max_oracle_age": $MAX_ORACLE_AGE, "min_sources": $MIN_SOURCES
  },
  "mocks": {
    "oracle": "BTC/USD 90000 (8 dp, 10 sources), USDC/USD 1.0 (6 dp, 9 sources), live timestamps; anyone can change them",
    "router": "pays 1 sat per 900 µUSDC from its own mstrkBTC balance; asserts beneficiary == caller; anyone can change its settings",
    "tokens": "TestToken (name, symbol, Transfer events; wallets can list it): anyone can mint"
  }
}
EOF
echo "Wrote $OUT" >&2
cat "$OUT"
