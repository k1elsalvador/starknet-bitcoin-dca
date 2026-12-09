//! Mainnet-fork tests (M10, C1): the real AVNU exchange, Pragma oracle, Circle USDC and strkBTC at
//! block 19 217 837 (`[[tool.snforge.fork]] MAINNET` in Scarb.toml). Nothing is sent to mainnet:
//! snforge reads state from the RPC and executes locally.
//!
//! The route is the one AVNU's `/swap/v3/build` returned for that block with
//! `takerAddress = REGISTRY` and `sellAmount = 19.95 USDC` (tests/fixtures/avnu_build_v3.json;
//! `/swap/v2/build` returned identical calldata): USDC -> ETH -> strkBTC through Ekubo.
//! The registry is deployed at REGISTRY with `deploy_at` so the taker address matches.
//!
//! Offline: `snforge test --skip fork_`.
use dca_contracts::interfaces::{
    IDcaRegistryDispatcher, IDcaRegistryDispatcherTrait, IDcaRegistrySafeDispatcher,
    IDcaRegistrySafeDispatcherTrait, IERC20Dispatcher, IERC20DispatcherTrait, Route,
};
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, EventSpyAssertionsTrait, declare, spy_events,
    start_cheat_block_timestamp_global, start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::syscalls::call_contract_syscall;
use starknet::{ContractAddress, get_block_timestamp};
use crate::common::{addr, last_executed, reason, ser_routes};

const USDC: felt252 = 0x033068F6539f8e6e6b131e6B2B814e6c34A5224bC66947c47DaB9dFeE93b35fb;
const STRKBTC: felt252 = 0x0787150e306e6eae6e3f79dea881770e8bbff2c1b8eb490f969669ee945b3135;
const ETH: felt252 = 0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7;
const AVNU: felt252 = 0x04270219d365d6b017231b52e92b3fb5d7c8378b05e9abc97724537a80e93b0f;
const PRAGMA: felt252 = 0x2a85bd616f912537c50a49a4076db02c00b29b2cdc8a197ce92ed1837fa875b;
const EKUBO_CORE: felt252 = 0x5dd3d2f4429af886cd1a3b08289dbcea99a294197e9eb43b0e0325b4b;
const BTC_PAIR: felt252 = 0x4254432f555344;
const USDC_PAIR: felt252 = 0x555344432f555344;
/// The taker address the AVNU route was built for.
const REGISTRY: felt252 = 0x05dca000000000000000000000000000000000000000000000000000000d0ca1;
const OWNER: felt252 = 0x0123456789abcdef;
const EXECUTOR: felt252 = 0x0e8ec;

const AMOUNT_IN: u128 = 20_000_000;
const WORKER_FEE: u128 = 50_000;
const SWAP_IN: u128 = 19_950_000; // = the quoted sellAmount 0x13069b0
const QUOTED_OUT: u256 = 0xa444; // 42 052 sats, the quote's buyAmount

// Ekubo pool parameters of the two hops, verbatim from the build calldata.
const EKUBO_FEE: felt252 = 0x20c49ba5e353f80000000000000000;
const EKUBO_TICK_SPACING: felt252 = 0x3e8;
const SQRT_LIMIT_USDC_ETH: felt252 = 0x671e4f98159b00000000000000000000;
const SQRT_LIMIT_ETH_BTC: felt252 = 0xbc1517daa4fca8000000000;
const PERCENT_100: u128 = 0xe8d4a51000; // 10^12

fn a(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}

fn usdc() -> IERC20Dispatcher {
    IERC20Dispatcher { contract_address: a(USDC) }
}
fn btc() -> IERC20Dispatcher {
    IERC20Dispatcher { contract_address: a(STRKBTC) }
}

fn hop(sell: felt252, buy: felt252, sqrt_limit: felt252) -> Route {
    Route {
        sell_token: a(sell),
        buy_token: a(buy),
        exchange_address: a(EKUBO_CORE),
        percent: PERCENT_100,
        additional_swap_params: array![sell, buy, EKUBO_FEE, EKUBO_TICK_SPACING, 0, sqrt_limit],
    }
}

/// The real route from AVNU's build endpoint.
fn avnu_routes() -> Array<Route> {
    array![hop(USDC, ETH, SQRT_LIMIT_USDC_ETH), hop(ETH, STRKBTC, SQRT_LIMIT_ETH_BTC)]
}

/// Moves `amount` USDC from Ekubo core (a large holder) to `to`.
fn fund_usdc(to: ContractAddress, amount: u128) {
    start_cheat_caller_address(a(USDC), a(EKUBO_CORE));
    assert(usdc().transfer(to, amount.into()), 'fund failed');
    stop_cheat_caller_address(a(USDC));
}

fn approve(token: felt252, from: ContractAddress, spender: ContractAddress, amount: u256) {
    start_cheat_caller_address(a(token), from);
    IERC20Dispatcher { contract_address: a(token) }.approve(spender, amount);
    stop_cheat_caller_address(a(token));
}

#[derive(Drop, Copy)]
struct Fork {
    registry: IDcaRegistryDispatcher,
    safe: IDcaRegistrySafeDispatcher,
    plan_id: felt252,
    now: u64,
}

/// Registry at REGISTRY with the mainnet constructor values, owner funded with 100 USDC and an
/// allowance of 100 USDC, one plan of 20 USDC (30 bps, 0.05 USDC fee cap, named executor).
fn setup_fork() -> Fork {
    let class = declare("DcaRegistry").unwrap().contract_class();
    let (reg, _) = class
        .deploy_at(
            @array![USDC, STRKBTC, AVNU, PRAGMA, BTC_PAIR, USDC_PAIR, 900, 3], a(REGISTRY),
        )
        .unwrap();
    assert(reg == a(REGISTRY), 'deploy_at');
    let registry = IDcaRegistryDispatcher { contract_address: reg };
    fund_usdc(a(OWNER), 100_000_000);
    approve(USDC, a(OWNER), reg, 100_000_000);

    let now = get_block_timestamp();
    start_cheat_caller_address(reg, a(OWNER));
    let plan_id = registry
        .create_plan(AMOUNT_IN, 86400, now, 3, 86400, 30, WORKER_FEE, a(EXECUTOR));
    stop_cheat_caller_address(reg);
    Fork { registry, safe: IDcaRegistrySafeDispatcher { contract_address: reg }, plan_id, now }
}

#[test]
#[fork("MAINNET")]
fn fork_pragma_reads_at_pinned_block() {
    let f = setup_fork();
    let q = f.registry.quote(SWAP_IN);
    println!(
        "block ts {} | BTC/USD {} ({} dp, updated {}, age {} s) | USDC/USD {} ({} dp) fallback={} | fair_out {} sats for 19.95 USDC",
        f.now, q.btc_price, q.btc_decimals, q.btc_updated_at, f.now - q.btc_updated_at,
        q.usdc_price, q.usdc_decimals, q.usdc_fallback, q.fair_out,
    );
    assert(q.btc_decimals == 8, 'btc decimals');
    assert(q.usdc_decimals == 6, 'usdc decimals');
    assert(!q.usdc_fallback, 'usdc feed live');
    assert(f.now - q.btc_updated_at <= 900, 'fresh at pinned block');
}

#[test]
#[fork("MAINNET")]
fn fork_execute_with_real_avnu_route() {
    let f = setup_fork();
    let reg = f.registry.contract_address;
    let owner_usdc = usdc().balance_of(a(OWNER));
    let reg_usdc = usdc().balance_of(reg);
    let reg_btc = btc().balance_of(reg);
    let mut spy = spy_events();

    start_cheat_caller_address(reg, a(EXECUTOR));
    f.registry.execute(f.plan_id, 0, ser_routes(avnu_routes()), WORKER_FEE);
    stop_cheat_caller_address(reg);

    let received = btc().balance_of(a(OWNER));
    let d = last_executed(ref spy, reg);
    let min_out = u256 { low: (*d.at(6)).try_into().unwrap(), high: (*d.at(7)).try_into().unwrap() };
    println!(
        "real AVNU execute: received {} sats (quote said {}), min_out {}, usdc_fallback {}",
        received, QUOTED_OUT, min_out, *d.at(11),
    );
    assert(received >= min_out, 'below min_out');
    assert(received == QUOTED_OUT, 'matches the quote at its block');
    assert(usdc().balance_of(a(OWNER)) == owner_usdc - AMOUNT_IN.into(), 'owner paid amount_in');
    assert(usdc().balance_of(a(EXECUTOR)) == WORKER_FEE.into(), 'fee paid');
    // Holds no funds between transactions (I3).
    assert(usdc().balance_of(reg) == reg_usdc, 'registry usdc');
    assert(btc().balance_of(reg) == reg_btc, 'registry btc');
    assert(usdc().allowance(reg, a(AVNU)) == 0, 'router allowance reset');
    assert(f.registry.get_plan(f.plan_id).remaining == 2, 'remaining');
    spy
        .assert_emitted(
            @array![
                (
                    reg,
                    dca_contracts::dca_registry::DcaRegistry::Event::JobExecuted(
                        job_interface::JobExecuted { job_id: f.plan_id, executor: a(EXECUTOR) },
                    ),
                ),
            ],
        );
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn fork_route_to_wrong_token_reverts() {
    // Only the first hop: the route ends in ETH, not strkBTC.
    let f = setup_fork();
    let owner_usdc = usdc().balance_of(a(OWNER));
    start_cheat_caller_address(f.registry.contract_address, a(EXECUTOR));
    let r = f.safe.execute(
        f.plan_id, 0, ser_routes(array![hop(USDC, ETH, SQRT_LIMIT_USDC_ETH)]), WORKER_FEE,
    );
    stop_cheat_caller_address(f.registry.contract_address);
    match r {
        Result::Ok(_) => panic!("wrong-token route executed"),
        // AVNU itself refuses; the registry's own delta check is covered with the mock router.
        Result::Err(e) => assert(reason(e) == 'Invalid token to', 'reason'),
    }
    assert(usdc().balance_of(a(OWNER)) == owner_usdc, 'nothing pulled');
    assert(f.registry.get_plan(f.plan_id).remaining == 3, 'state unchanged');
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn fork_route_paying_another_token_to_registry_reverts() {
    // Route declares strkBTC as buy token but its last hop really sells into ETH: whatever AVNU
    // does, the registry must not accept it.
    let f = setup_fork();
    let owner_usdc = usdc().balance_of(a(OWNER));
    let mut bad = hop(USDC, ETH, SQRT_LIMIT_USDC_ETH);
    bad.buy_token = a(STRKBTC);
    start_cheat_caller_address(f.registry.contract_address, a(EXECUTOR));
    let r = f.safe.execute(f.plan_id, 0, ser_routes(array![bad]), WORKER_FEE);
    stop_cheat_caller_address(f.registry.contract_address);
    match r {
        Result::Ok(_) => panic!("mislabelled route executed"),
        Result::Err(e) => assert(reason(e) == 'Insufficient tokens received', 'reason'),
    }
    assert(usdc().balance_of(a(OWNER)) == owner_usdc, 'nothing pulled');
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn fork_stale_oracle_reverts() {
    // The pinned block's Pragma BTC/USD read, 901 s after its last update.
    let f = setup_fork();
    let (_, _, _, updated_at) = f.registry.quote_min_out(SWAP_IN);
    start_cheat_block_timestamp_global(updated_at + 901);
    start_cheat_caller_address(f.registry.contract_address, a(EXECUTOR));
    let r = f.safe.execute(f.plan_id, 0, ser_routes(avnu_routes()), WORKER_FEE);
    stop_cheat_caller_address(f.registry.contract_address);
    match r {
        Result::Ok(_) => panic!("stale oracle executed"),
        Result::Err(e) => assert(reason(e) == 'oracle stale', 'reason'),
    }
    assert(f.registry.get_plan(f.plan_id).remaining == 3, 'state unchanged');
}

#[test]
#[fork("MAINNET")]
fn fork_oracle_at_max_age_still_executes() {
    let f = setup_fork();
    let (_, _, _, updated_at) = f.registry.quote_min_out(SWAP_IN);
    start_cheat_block_timestamp_global(updated_at + 900);
    start_cheat_caller_address(f.registry.contract_address, a(EXECUTOR));
    f.registry.execute(f.plan_id, 0, ser_routes(avnu_routes()), WORKER_FEE);
    stop_cheat_caller_address(f.registry.contract_address);
    assert(btc().balance_of(a(OWNER)) == QUOTED_OUT, 'executed');
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn fork_real_usdc_allowance_revoked_reverts_state_unchanged() {
    let f = setup_fork();
    approve(USDC, a(OWNER), f.registry.contract_address, 0);
    start_cheat_caller_address(f.registry.contract_address, a(EXECUTOR));
    let r = f.safe.execute(f.plan_id, 0, ser_routes(avnu_routes()), WORKER_FEE);
    stop_cheat_caller_address(f.registry.contract_address);
    match r {
        Result::Ok(_) => panic!("executed without allowance"),
        // Circle USDC panics rather than returning false.
        Result::Err(e) => assert(reason(e) == 'Transfer allowance exceeded', 'reason'),
    }
    assert(f.registry.get_plan(f.plan_id).remaining == 3, 'state unchanged');
    assert(usdc().balance_of(a(EXECUTOR)) == 0, 'no fee');
}

/// Raw `multi_route_swap` calldata head for a direct call by `who` (beneficiary = who).
fn raw_head(who: felt252) -> Array<felt252> {
    array![USDC, SWAP_IN.into(), 0, STRKBTC, 0xa444, 0, 0xa371, 0, who, 0, 0, 2]
}

#[test]
#[fork("MAINNET")]
fn fork_avnu_rejects_routeswap_layout() {
    // Evidence for the Route-layout deviation from ARCHITECTURE.md §5.4 / SPIKES.md §3: the live
    // router does not accept `Route { sell, buy, swap: RouteSwap::Direct(..) }` (one variant felt
    // per route) and does accept the flat layout the registry uses.
    let who = addr('direct_caller');
    let w: felt252 = who.into();
    fund_usdc(who, 2 * SWAP_IN);
    approve(USDC, who, a(AVNU), (2 * SWAP_IN).into());
    start_cheat_caller_address(a(AVNU), who);

    let mut routeswap = raw_head(w);
    routeswap
        .append_span(
            array![
                USDC, ETH, 0, EKUBO_CORE, PERCENT_100.into(), 6, USDC, ETH, EKUBO_FEE,
                EKUBO_TICK_SPACING, 0, SQRT_LIMIT_USDC_ETH,
            ]
                .span(),
        );
    routeswap
        .append_span(
            array![
                ETH, STRKBTC, 0, EKUBO_CORE, PERCENT_100.into(), 6, ETH, STRKBTC, EKUBO_FEE,
                EKUBO_TICK_SPACING, 0, SQRT_LIMIT_ETH_BTC,
            ]
                .span(),
        );
    let r = call_contract_syscall(a(AVNU), selector!("multi_route_swap"), routeswap.span());
    match r {
        Result::Ok(_) => panic!("RouteSwap layout accepted"),
        Result::Err(e) => assert(*e.at(0) == 'Failed to deserialize param #9', 'reason'),
    }

    let mut flat = raw_head(w);
    let mut ser = array![];
    core::serde::Serde::serialize(@avnu_routes(), ref ser);
    // `ser` starts with the array length (2), which raw_head already carries.
    flat.append_span(ser.span().slice(1, ser.len() - 1));
    call_contract_syscall(a(AVNU), selector!("multi_route_swap"), flat.span()).unwrap();
    stop_cheat_caller_address(a(AVNU));
    assert(btc().balance_of(who) == QUOTED_OUT, 'flat layout filled');
}

#[test]
#[fork("MAINNET")]
fn fork_execute_with_build_calldata_tail_verbatim() {
    // What the worker does: take AVNU's build calldata from index 11 (the routes argument,
    // length prefix included) and pass it unchanged. tests/fixtures/avnu_build_v3.json.
    let build: Array<felt252> = array![
        USDC, 0x13069b0, 0x0, STRKBTC, 0xa444, 0x0, 0xa371, 0x0, REGISTRY, 0x0, 0x0, 0x2, USDC,
        ETH, EKUBO_CORE, 0xe8d4a51000, 0x6, USDC, ETH, EKUBO_FEE, EKUBO_TICK_SPACING, 0x0,
        SQRT_LIMIT_USDC_ETH, ETH, STRKBTC, EKUBO_CORE, 0xe8d4a51000, 0x6, ETH, STRKBTC, EKUBO_FEE,
        EKUBO_TICK_SPACING, 0x0, SQRT_LIMIT_ETH_BTC,
    ];
    let tail: Array<felt252> = build.span().slice(11, build.len() - 11).into();
    assert(tail == ser_routes(avnu_routes()), 'tail == typed routes');
    let f = setup_fork();
    start_cheat_caller_address(f.registry.contract_address, a(EXECUTOR));
    f.registry.execute(f.plan_id, 0, tail, WORKER_FEE);
    stop_cheat_caller_address(f.registry.contract_address);
    assert(btc().balance_of(a(OWNER)) == QUOTED_OUT, 'executed');
}
