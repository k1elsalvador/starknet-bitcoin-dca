//! Shared fixture: mock USDC (6 dp), mock strkBTC (8 dp), mock Pragma oracle, mock AVNU router
//! (live mainnet calldata layout) and a DcaRegistry wired like the mainnet deployment (900 s, 3 sources).
use dca_contracts::interfaces::{
    IDcaRegistryDispatcher, IDcaRegistryDispatcherTrait, IDcaRegistrySafeDispatcher, Plan, Route,
};
use dca_contracts::mocks::mock_erc20::{IMockERC20Dispatcher, IMockERC20DispatcherTrait};
use dca_contracts::mocks::mock_oracle::{IMockOracleDispatcher, IMockOracleDispatcherTrait};
use dca_contracts::mocks::mock_router::IMockRouterDispatcher;
use job_interface::IScheduledJobDispatcher;
use snforge_std::{
    EventSpyTrait, EventsFilterTrait,
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_block_timestamp_global,
    start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::ContractAddress;

pub const USDC: u128 = 1_000_000;
pub const SATS_PER_BTC: u128 = 100_000_000;
pub const HOUR: u64 = 3600;
pub const DAY: u64 = 86400;
pub const T0: u64 = 1_800_000_000;
pub const BTC_PAIR: felt252 = 0x4254432f555344; // 'BTC/USD'
pub const USDC_PAIR: felt252 = 0x555344432f555344; // 'USDC/USD'
pub const MAX_AGE: u64 = 900;
pub const MIN_SOURCES: u32 = 3;
/// BTC at 90 000 USD, 8 dp (Pragma mainnet format).
pub const BTC_PRICE_8DP: u128 = 90_000 * 100_000_000;
/// Default plan: 20 USDC per buy, fee cap 0.05 USDC, 30 bps.
pub const AMOUNT_IN: u128 = 20 * USDC;
pub const MAX_FEE: u128 = 50_000;
pub const SLIPPAGE: u16 = 30;
pub const REMAINING: u32 = 5;

pub fn addr(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}
pub fn owner() -> ContractAddress {
    addr('owner')
}
pub fn owner_b() -> ContractAddress {
    addr('owner_b')
}
pub fn executor() -> ContractAddress {
    addr('executor')
}
pub fn stranger() -> ContractAddress {
    addr('stranger')
}
pub fn zero() -> ContractAddress {
    0.try_into().unwrap()
}

#[derive(Drop, Copy)]
pub struct Setup {
    pub registry: IDcaRegistryDispatcher,
    pub safe: IDcaRegistrySafeDispatcher,
    pub job: IScheduledJobDispatcher,
    pub usdc: IMockERC20Dispatcher,
    pub btc: IMockERC20Dispatcher,
    pub oracle: IMockOracleDispatcher,
    pub router: IMockRouterDispatcher,
}

pub fn deploy_token(decimals: u8) -> IMockERC20Dispatcher {
    let class = declare("MockERC20").unwrap().contract_class();
    let (a, _) = class.deploy(@array![decimals.into()]).unwrap();
    IMockERC20Dispatcher { contract_address: a }
}

pub fn deploy_registry_with(
    token_in: ContractAddress,
    token_out: ContractAddress,
    router: ContractAddress,
    oracle: ContractAddress,
    btc_pair: felt252,
    usdc_pair: felt252,
) -> ContractAddress {
    let class = declare("DcaRegistry").unwrap().contract_class();
    let (a, _) = class
        .deploy(
            @array![
                token_in.into(), token_out.into(), router.into(), oracle.into(), btc_pair,
                usdc_pair, MAX_AGE.into(), MIN_SOURCES.into(),
            ],
        )
        .unwrap();
    a
}

/// Sets BTC/USD = 90 000 (8 dp, 10 sources) and USDC/USD = 1.0 (6 dp, 9 sources), both updated
/// at `ts`, with the mainnet `Some(0)` expiration.
pub fn set_default_prices(oracle: IMockOracleDispatcher, ts: u64) {
    oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, ts, 10, Option::Some(0));
    oracle.set_price(USDC_PAIR, USDC, 6, ts, 9, Option::Some(0));
}

pub fn setup_with_usdc_pair(usdc_pair: felt252) -> Setup {
    start_cheat_block_timestamp_global(T0);
    setup_with_tokens(deploy_token(6), deploy_token(8), usdc_pair)
}

/// The Sepolia wiring: wallet-listable `TestToken`s (same selectors as `IMockERC20`, minus the test switch).
pub fn setup_test_tokens() -> Setup {
    start_cheat_block_timestamp_global(T0);
    let usdc = deploy_test_token("Mock USDC (testnet)", "mUSDC", 6);
    let btc = deploy_test_token("Mock strkBTC (testnet)", "mstrkBTC", 8);
    setup_with_tokens(usdc, btc, USDC_PAIR)
}

pub fn deploy_test_token(name: ByteArray, symbol: ByteArray, decimals: u8) -> IMockERC20Dispatcher {
    let class = declare("TestToken").unwrap().contract_class();
    let mut calldata = array![];
    name.serialize(ref calldata);
    symbol.serialize(ref calldata);
    calldata.append(decimals.into());
    let (a, _) = class.deploy(@calldata).unwrap();
    IMockERC20Dispatcher { contract_address: a }
}

pub fn setup_with_tokens(usdc: IMockERC20Dispatcher, btc: IMockERC20Dispatcher, usdc_pair: felt252) -> Setup {

    let oclass = declare("MockOracle").unwrap().contract_class();
    let (oa, _) = oclass.deploy(@array![]).unwrap();
    let oracle = IMockOracleDispatcher { contract_address: oa };
    set_default_prices(oracle, T0);

    // Router pays exactly the oracle price: 1 sat per 900 µUSDC at 90 000 USD.
    let rclass = declare("MockRouter").unwrap().contract_class();
    let (ra, _) = rclass.deploy(@array![1, 0, 900, 0]).unwrap();
    let router = IMockRouterDispatcher { contract_address: ra };

    let reg = deploy_registry_with(
        usdc.contract_address, btc.contract_address, ra, oa, BTC_PAIR, usdc_pair,
    );

    usdc.mint(owner(), (10_000 * USDC).into());
    usdc.mint(owner_b(), (10_000 * USDC).into());
    btc.mint(ra, (10 * SATS_PER_BTC).into());
    approve_usdc(usdc, owner(), reg, 1_000 * USDC);
    approve_usdc(usdc, owner_b(), reg, 1_000 * USDC);

    Setup {
        registry: IDcaRegistryDispatcher { contract_address: reg },
        safe: IDcaRegistrySafeDispatcher { contract_address: reg },
        job: IScheduledJobDispatcher { contract_address: reg },
        usdc,
        btc,
        oracle,
        router,
    }
}

pub fn setup() -> Setup {
    setup_with_usdc_pair(USDC_PAIR)
}

pub fn approve_usdc(
    usdc: IMockERC20Dispatcher, from: ContractAddress, spender: ContractAddress, amount: u128,
) {
    start_cheat_caller_address(usdc.contract_address, from);
    usdc.approve(spender, amount.into());
    stop_cheat_caller_address(usdc.contract_address);
}

pub fn warp(ts: u64) {
    start_cheat_block_timestamp_global(ts);
}

/// Impersonates `who` on the registry for the next calls (until `unprank`).
pub fn prank(s: @Setup, who: ContractAddress) {
    start_cheat_caller_address(*s.registry.contract_address, who);
}
pub fn unprank(s: @Setup) {
    stop_cheat_caller_address(*s.registry.contract_address);
}

pub fn create(
    s: @Setup,
    who: ContractAddress,
    amount_in: u128,
    interval: u64,
    first_at: u64,
    remaining: u32,
    window: u64,
    slippage: u16,
    max_fee: u128,
    allowed_executor: ContractAddress,
) -> felt252 {
    prank(s, who);
    let id = (*s.registry)
        .create_plan(
            amount_in, interval, first_at, remaining, window, slippage, max_fee, allowed_executor,
        );
    unprank(s);
    id
}

/// Default recurring plan: 20 USDC daily from T0, 5 buys, window = interval, named executor.
pub fn create_default(s: @Setup) -> felt252 {
    create(s, owner(), AMOUNT_IN, DAY, T0, REMAINING, DAY, SLIPPAGE, MAX_FEE, executor())
}

pub fn create_for(s: @Setup, who: ContractAddress, allowed: ContractAddress) -> felt252 {
    create(s, who, AMOUNT_IN, DAY, T0, REMAINING, DAY, SLIPPAGE, MAX_FEE, allowed)
}

/// One direct USDC -> strkBTC route (flat AVNU layout), as typed value.
pub fn route_list(s: @Setup) -> Array<Route> {
    array![
        Route {
            sell_token: *s.usdc.contract_address,
            buy_token: *s.btc.contract_address,
            exchange_address: addr('ekubo'),
            percent: 1_000_000_000_000,
            additional_swap_params: array![1, 2, 3],
        },
    ]
}

/// The same route serialized for `execute` (length prefix included).
pub fn routes(s: @Setup) -> Array<felt252> {
    ser_routes(route_list(s))
}

pub fn ser_routes(r: Array<Route>) -> Array<felt252> {
    let mut out = array![];
    r.serialize(ref out);
    out
}

pub fn execute_as(s: @Setup, who: ContractAddress, plan_id: felt252, worker_fee: u128) {
    let epoch = (*s.registry).get_plan(plan_id).epoch;
    prank(s, who);
    (*s.registry).execute(plan_id, epoch, routes(s), worker_fee);
    unprank(s);
}

pub fn execute_default(s: @Setup, plan_id: felt252) {
    execute_as(s, executor(), plan_id, MAX_FEE);
}

pub fn plan(s: @Setup, plan_id: felt252) -> Plan {
    (*s.registry).get_plan(plan_id)
}

pub fn usdc_of(s: @Setup, a: ContractAddress) -> u256 {
    (*s.usdc).balance_of(a)
}
pub fn btc_of(s: @Setup, a: ContractAddress) -> u256 {
    (*s.btc).balance_of(a)
}

/// Spec formula (§5.4 step 4) recomputed independently in the tests.
pub fn expected_min_out(
    swap_in: u128, btc_price: u128, btc_dec: u32, usdc_price: u128, usdc_dec: u32, bps: u16,
) -> u256 {
    let fair: u256 = swap_in.into()
        * usdc_price.into()
        * pow10(btc_dec + 2)
        / (btc_price.into() * pow10(usdc_dec));
    fair * (10_000 - bps.into()) / 10_000
}

pub fn pow10(n: u32) -> u256 {
    let mut r: u256 = 1;
    let mut i = 0;
    while i != n {
        r *= 10;
        i += 1;
    }
    r
}

/// First felt of a revert reason.
pub fn reason(err: Array<felt252>) -> felt252 {
    *err.at(0)
}

/// Data felts of the last `Executed` event emitted by `registry` (panics if none).
/// Layout: executor, amount_in, worker_fee, swap_in, amount_out(lo,hi), min_out(lo,hi),
/// oracle_price, oracle_decimals, oracle_updated_at, usdc_fallback, skipped, remaining, next_at.
pub fn last_executed(ref spy: snforge_std::EventSpy, registry: ContractAddress) -> Array<felt252> {
    let events: Array<(ContractAddress, snforge_std::Event)> = spy
        .get_events()
        .emitted_by(registry)
        .events;
    let mut i: u32 = events.len();
    let mut out: Option<Array<felt252>> = Option::None;
    while i > 0 {
        i -= 1;
        let (_, ev) = events.at(i);
        let keys: @Array<felt252> = ev.keys;
        if *keys.at(0) == selector!("Executed") {
            out = Option::Some(ev.data.clone());
            break;
        }
    }
    out.expect('no Executed event')
}

pub fn felt_u64(f: @felt252) -> u64 {
    (*f).try_into().unwrap()
}
