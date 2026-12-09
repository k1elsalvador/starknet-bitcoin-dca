# `contracts/`: DcaRegistry (Phase 3)

`DcaRegistry` implements ARCHITECTURE.md §5.4: an immutable contract with no admin that lets a Starknet wallet authorize scheduled USDC → strkBTC buys. The plan owner chooses who may run them. It has no owner, no guardian, no pause and no upgrade path. It holds no funds between transactions. All control sits with each plan owner: `pause_plan`/`resume_plan`, `cancel_plan`, `revoke_all`, and the USDC allowance.

**Deployed on Sepolia only**, with mocks (see below and `deployments/sepolia.json`). Mainnet deployment is Phase 6b and needs explicit approval.

| Path | Content |
|---|---|
| `src/dca_registry.cairo` | the contract (OZ `ReentrancyGuardComponent`, implements `job_interface::IScheduledJob`, emits `JobExecuted` next to `Executed`) |
| `src/interfaces.cairo` | `IDcaRegistry`, `Plan`, `OracleQuote`, ERC-20, AVNU `multi_route_swap` + the flat `Route` it accepts today, Pragma `DataType`/`PragmaPricesResponse` |
| `src/mocks/` | `MockERC20` (from refill-contracts, plus `transfer`, `decimals` and a "`transfer_from` returns false" switch), `MockOracle` (Pragma ABI; settable price/decimals/timestamp/sources/expiration; a pair can be made to revert; live mode reports the block time as the update time), `MockRouter` (live AVNU calldata, asserts `beneficiary == caller`, configurable rate, misbehaviour switches for tests) |
| `tests/` | 149 unit tests against the mocks, plus 9 mainnet-fork tests (`test_fork.cairo`) |
| `tests/fixtures/avnu_*.json` | the AVNU quote and build responses (v2 and v3) used for the fork route |
| `scripts/deploy-sepolia.sh` | Sepolia-only deployment (refuses any other chain id), deterministic UDC salts, idempotent re-runs, writes `deployments/sepolia.json` |
| `scripts/smoke-sepolia.sh` | one end-to-end buy against the deployment: mint, approve, `create_plan`, `execute`, balance checks |
| `deployments/sepolia.json` | addresses, class hashes, constructor values, mock settings |
| `gas-snapshot.txt` | per-call and per-test L2 gas |

## Build and test

Toolchain: **scarb 2.22.0 (Cairo 2.22, Sierra 1.10.0), snforge/sncast 0.65.0**, universal-sierra-compiler 2.12.0. Starknet now accepts only Sierra 1.10.0 declarations; Cairo 2.20 (what `refill-contracts` uses) emits 1.9.3 and is refused. On this machine the tools are installed in WSL (Ubuntu) under `~/.local/bin`. Windows itself has no scarb.

```sh
scarb build
snforge test --skip fork_          # 149 unit tests, offline
snforge test fork_ --max-threads 1 # 9 mainnet-fork tests (publicnode RPC; it rate-limits parallel runs)
snforge test --max-threads 1       # everything: 158 tests
snforge test --exact dca_contracts_tests::test_fork::fork_execute_with_real_avnu_route --gas-report
```

`job_interface` (the `IScheduledJob` trait and `JobExecuted` event) comes from `github.com/k1elsalvador/starknet-worker-protocol` at tag `v0.1.0` (locked to commit `87e52dc` in `Scarb.lock`).

## Sepolia deployment (2026-12-09)

| Contract | Address | Class hash |
|---|---|---|
| DcaRegistry | `0x05eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f` | `0x074077e0bbe532987ee3c9844f77fb895de0991700e836b81c3eda51133d4da3` |
| mUSDC (MockERC20, 6 dp) | `0x068b083117163e154d73e7af8dace9c2eff5d907c21fdbb7992ac9a459162531` | `0x034deada82d2a276a313721712ed366e18f939121f1dd46054acb06d4404ab4f` |
| mstrkBTC (MockERC20, 8 dp) | `0x02886985275c747d14be23248310d7bf23207c3017255cd1e170e4deb900b1da` | same |
| MockOracle | `0x0243a0b057662489f0c0b3b02a13208edd78fe7252992c1edb027bdbaabc4cff` | `0x062da7e0538a7ed73da4ff257b6ae84971faf2707b41b326de82c961282f6e3d` |
| MockRouter | `0x0598983a5516818274b0991bedc070b20f2359d78cb324d3326a7ef78a595d0a` | `0x01ac5322161a0251315834ba0f54e8ee3a9f6a895a1711d67771eaf097239a10` |

Registry constructor: `(mUSDC, mstrkBTC, MockRouter, MockOracle, 'BTC/USD', 'USDC/USD', 900, 3)`, the same oracle limits as mainnet. The oracle is in live mode at BTC/USD 90 000 (8 dp, 10 sources) and USDC/USD 1.0 (6 dp, 9 sources). The router pays 1 sat per 900 µUSDC (the oracle price) from 1 000 mstrkBTC of liquidity. **The mocks are permissionless**: anyone can mint the tokens and change the oracle and router settings. They are test fixtures, never a price source. Deployer: sncast account `dca-sepolia-deployer` (`0x014df0c0…99ea6f8`, key in WSL `~/.starknet_accounts`, testnet only).

Smoke test (`scripts/smoke-sepolia.sh`): plan 1, 20 mUSDC, executed by anyone. tx `0x0573f58bd06973c255f89fc89f4acf7bb4c738ccfdced539336b048f9628a637` delivered 22 166 sats against a `min_out` of 22 099, paid the 0.05 fee, left the registry with zero balances, and emitted `Executed` + `JobExecuted`. `is_ready` went from `(true, slot)` to `(false, 0)`. Fee: 0.199 STRK.

```sh
ACCOUNT=dca-sepolia-deployer ./scripts/deploy-sepolia.sh   # RPC=… to override
ACCOUNT=dca-sepolia-deployer ./scripts/smoke-sepolia.sh
```

RPC notes: the publicnode Sepolia endpoint cannot compile Sierra 1.10 classes ("Cannot compile Sierra version 1.10.0"), so the scripts default to ZAN (`https://api.zan.top/public/starknet-sepolia/rpc/v0_10`, sncast's built-in provider). ZAN rate-limits, so the scripts pause between transactions (`PAUSE`, default 4 s). Declaring `DcaRegistry` costs about 20 STRK at 20 gwei-fri L2 gas. sncast's padded fee bound is about 44 STRK, so with a smaller balance declare it by hand with explicit `--l1-gas 0 --l1-gas-price … --l1-data-gas 400 --l1-data-gas-price … --l2-gas 1100000000 --l2-gas-price …` (all six bounds, otherwise sncast re-estimates). The script then skips it.

## Deviations from ARCHITECTURE.md §5.4 (to fold back into the spec)

1. **`execute(plan_id, epoch, routes: Array<felt252>, worker_fee)` takes the routes as opaque felts**, not as the spec's typed `Array<Route>`. The registry fixes every other argument of `multi_route_swap` itself (`sell = token_in`, `swap_in`, `buy = token_out`, `min_out` twice, `beneficiary = this`, integrator fee 0/0) and appends `routes` unchanged as the last argument. `routes` is the Serde encoding of the router's `routes` argument with its length prefix: exactly AVNU's `/swap/*/build` calldata from index 11 on, which the worker passes through untouched (`fork_execute_with_build_calldata_tail_verbatim`). This is just as safe as the typed form: the executor cannot reach any other argument, trailing or malformed felts fail deserialization in the router (`trailing_garbage_in_routes_reverts_state_unchanged`, `malformed_routes_revert_state_unchanged`), and every guarantee comes from the oracle minimum and the balance deltas. The registry also keeps working if the upgradeable router changes its route encoding.
   *Why:* the spec's `Route { sell_token, buy_token, swap: RouteSwap }` (§5.4, SPIKES.md §3, S1) is what the AVNU class ABI declares, but on a mainnet fork at block 19 217 837 the live router (class `0x210cb6…fb1b`) **rejects** it with `Failed to deserialize param #9`. It **fills** the flat encoding `{sell_token, buy_token, exchange_address, percent, additional_swap_params}`, which is also what AVNU's own `/swap/v2/build` and `/swap/v3/build` emit today (`fork_avnu_rejects_routeswap_layout`). A registry built to the spec's type would have reverted on every mainnet `execute`, and the mock router would have hidden it. `interfaces.cairo` keeps the flat `Route` struct to document today's layout; `MockRouter` uses it.
2. **`resume_plan(plan_id)` added.** §5.4 lists `pause_plan` only. DCA-UX's "Pause / Resume" row needs a way back. Slots that fall inside a pause are skipped, not saved up (test `resume_after_long_pause_skips_paused_slots`).
3. **`quote_min_out(amount_in)` returns the zero-slippage `fair_out`** together with `(btc_price, btc_decimals, btc_updated_at)`. Slippage is per plan, so `execute`'s minimum is `fair_out(swap_in) × (10000 − max_slippage_bps) / 10000`. The extra view `quote(amount_in) -> OracleQuote` also returns the USDC leg and `usdc_fallback`. Both views apply every oracle check and revert wherever `execute` would.
4. **Extra guards:** `create_plan` requires `remaining > 0`. `execute` asserts `min_out > 0`, so a rounding-to-zero quote can never swap without a floor. Owner functions other than `cancel_plan` refuse revoked plans (`plan revoked`), so the viewer cannot top up a dead plan. Oracle timestamps slightly in the future count as fresh instead of underflowing. Oracle `decimals` above 36 revert.
5. **Pragma `Option<u64>`:** `Some(0)` is treated as "no expiration". In the ABI, `Some` is variant 0, so mainnet spot reads decode as `Some(0)` (protocol README, fixture finding 1). The fork reads confirm it: BTC/USD passes the expiration check at the pinned block.
6. **USDC/USD is read through a safe dispatcher.** A reverting pair (retired) also falls back to 1.0, not only stale/zero/under-sourced/expired data, which is N5's intent. Side effect: an executor that forces that inner call to fail (for example by starving it of gas) also triggers the fallback. The fallback only matters if USDC trades above 1.0, where 1.0 lowers `min_out` by the premium (basis points). Below 1.0 it fails closed.

## Mainnet-fork results (block 19 217 837, 2026-12-08)

At the pinned block, Pragma BTC/USD read 47 405.79 USD (8 dp, age 145 s, live USDC/USD 0.999879 at 6 dp). That makes `fair_out` 42 078 sats for 19.95 USDC, and `min_out` at 30 bps is 41 951. The real AVNU route (USDC → ETH → strkBTC on Ekubo) paid **42 052 sats**, exactly the quote. The worker received 0.05 USDC, and the registry ended with zero balances and a zero router allowance. A route ending in ETH reverts in AVNU (`Invalid token to`), and so does a route that claims strkBTC but sells into ETH (`Insufficient tokens received`); the registry's own delta check against a misbehaving router is covered with the mock. With the clock at oracle update + 901 s, `execute` reverts `oracle stale`; at + 900 s it executes. Real Circle USDC panics (`Transfer allowance exceeded`) instead of returning false, and the plan state is unchanged.

**Gas:** `execute` with the real route costs 91.4M L2 gas. The two Pragma median reads take about 66M of that, and the best-effort USDC/USD read alone is 31–35M. With the mock it costs 7.4M. Details are in `gas-snapshot.txt`.

## Test plan coverage (§5.4, ≥ 70)

| §5.4 item | Tests |
|---|---|
| range checks (amount ≥ 1 USDC, interval, window ≥ 300, slippage 10–200, fee ≤ min(1 USDC, amount/10), `first_at` bounds) | `test_create.cairo` (both sides of every bound) |
| owner ∉ {0, this, router, token_in, token_out, oracle} (I3) | `owner_*_is_rejected` |
| slot arithmetic: missed 1/5/50, window edge, `skipped`, worker down 2 slots | `test_slots.cairo` |
| `epoch` mismatch, `allowed_executor` | `wrong_epoch_reverts`, `epoch_quoted_before_set_limits_reverts`, `stranger_cannot_execute_named_plan`, `old_executor_rejected_after_set_executor` |
| fee cap incl. `max_worker_fee = 0` with fee 0 ok / fee 1 reverts; cap > amount/10 rejected at create/set | `zero_cap_*`, `worker_fee_above_cap_reverts`, `max_worker_fee_above_*`, `set_limits_rejects_fee_*` |
| `leftover == 0` with non-zero fee (N1) | `leftover_is_zero_with_nonzero_fee`, `router_leftover_is_returned_to_owner` |
| USDC/USD stale/zero/absent/few/expired/reverting/pair 0 → fallback, higher `min_out` (N5) | `usdc_*_uses_fallback`, `usdc_fallback_raises_min_out_during_a_depeg` |
| u256 at 18 dp, `amount_in = 10^12` (N12) | `u256_intermediates_at_18dp_btc_and_10_pow_12_amount`, `execute_at_18dp_feeds_succeeds` |
| `is_ready` false after `revoke_all` (N13) | `is_ready_is_false_zero_after_revoke_all` |
| oracle stale/zero/few sources/expired; `min_out` at 8/6 dp and 18 dp | `test_oracle.cairo` |
| router below `min_out` → revert, nothing pulled | `router_paying_below_min_out_reverts_and_nothing_is_pulled` |
| `beneficiary != caller` assertion passes only with `this` | every execute test + `mock_router_rejects_beneficiary_other_than_caller` |
| reentrant router | `reentrant_router_reverts` |
| allowance revoked between simulate and execute, state unchanged | `allowance_revoked_between_simulate_and_execute_reverts_state_unchanged` (+ fork, real USDC) |
| pre-funded registry (H2) | `prefunded_registry_still_executes_and_dust_stays` |
| `transfer_from` returns false | `transfer_from_returning_false_reverts` |
| `revoke_all` kills only that owner's older plans; later plan executes | `revoke_all_kills_every_older_plan_of_that_owner_only`, `plan_created_after_revoke_all_executes`, `stranger_revoke_all_only_bumps_own_generation` |
| cancel then execute | `cancel_then_execute_reverts` |
| negative tests for every owner entry point | `stranger_cannot_*`, `allowed_executor_cannot_change_limits` |
| gas snapshot | `gas-snapshot.txt` |
| fork: real route (also passed verbatim from the build calldata), wrong token, stale oracle | `fork_execute_with_real_avnu_route`, `fork_execute_with_build_calldata_tail_verbatim`, `fork_route_to_wrong_token_reverts`, `fork_route_paying_another_token_to_registry_reverts`, `fork_stale_oracle_reverts` |

Still open in Phase 3: the acceptance run where the `dca` adapter executes 3 buys unattended on Sepolia, plus one after the worker is stopped for 2 slots. Note that the worker handoff specifies a 10-minute interval for that run, but the contract enforces `interval ≥ 3600` (§5.4), so it needs hourly slots.
