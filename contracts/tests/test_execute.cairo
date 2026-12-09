//! execute: happy path, events, executor/epoch/fee checks, deltas (H2, N1), tampering routers,
//! reentrancy, allowance races, transfer_from returning false.
use dca_contracts::dca_registry::DcaRegistry;
use dca_contracts::interfaces::{
    IAvnuExchangeDispatcher, IAvnuExchangeDispatcherTrait, IDcaRegistryDispatcherTrait,
    IDcaRegistrySafeDispatcherTrait,
};
use dca_contracts::mocks::mock_erc20::IMockERC20DispatcherTrait;
use dca_contracts::mocks::mock_router::IMockRouterDispatcherTrait;
use job_interface::JobExecuted;
use snforge_std::{
    EventSpyAssertionsTrait, spy_events, start_cheat_caller_address, stop_cheat_caller_address,
};
use crate::common::*;

const SWAP_IN: u128 = AMOUNT_IN - MAX_FEE; // 19.95 USDC
const FAIR_OUT: u256 = 22_166; // 19.95 USDC / 900 µUSDC per sat
const MIN_OUT: u256 = 22_099; // 22 166 × 9 970 / 10 000

#[test]
fn expected_constants_match_spec_formula() {
    assert(expected_min_out(SWAP_IN, BTC_PRICE_8DP, 8, USDC, 6, 0) == FAIR_OUT, 'fair');
    assert(expected_min_out(SWAP_IN, BTC_PRICE_8DP, 8, USDC, 6, SLIPPAGE) == MIN_OUT, 'min');
}

#[test]
fn execute_moves_funds_as_specified() {
    let s = setup();
    let id = create_default(@s);
    let reg = s.registry.contract_address;
    let owner_usdc = usdc_of(@s, owner());
    let allowance = s.usdc.allowance(owner(), reg);

    execute_default(@s, id);

    assert(usdc_of(@s, owner()) == owner_usdc - AMOUNT_IN.into(), 'owner usdc');
    assert(btc_of(@s, owner()) == FAIR_OUT, 'owner btc');
    assert(usdc_of(@s, executor()) == MAX_FEE.into(), 'worker fee');
    assert(usdc_of(@s, s.router.contract_address) == SWAP_IN.into(), 'router got swap_in');
    // Holds no funds between transactions (I3).
    assert(usdc_of(@s, reg) == 0, 'registry usdc');
    assert(btc_of(@s, reg) == 0, 'registry btc');
    assert(s.usdc.allowance(owner(), reg) == allowance - AMOUNT_IN.into(), 'allowance used');
    // Exact approve then reset (L2).
    assert(s.usdc.allowance(reg, s.router.contract_address) == 0, 'router allowance reset');
    assert(plan(@s, id).remaining == REMAINING - 1, 'remaining');
}

#[test]
fn execute_emits_executed_and_job_executed() {
    let s = setup();
    let id = create_default(@s);
    let mut spy = spy_events();
    execute_default(@s, id);
    spy
        .assert_emitted(
            @array![
                (
                    s.registry.contract_address,
                    DcaRegistry::Event::Executed(
                        DcaRegistry::Executed {
                            plan_id: id,
                            owner: owner(),
                            executor: executor(),
                            amount_in: AMOUNT_IN,
                            worker_fee: MAX_FEE,
                            swap_in: SWAP_IN,
                            amount_out: FAIR_OUT,
                            min_out: MIN_OUT,
                            oracle_price: BTC_PRICE_8DP,
                            oracle_decimals: 8,
                            oracle_updated_at: T0,
                            usdc_fallback: false,
                            skipped: 0,
                            remaining: REMAINING - 1,
                            next_at: T0 + DAY,
                        },
                    ),
                ),
                (
                    s.registry.contract_address,
                    DcaRegistry::Event::JobExecuted(JobExecuted { job_id: id, executor: executor() }),
                ),
            ],
        );
}

// ---- executor and epoch ----

#[test]
#[should_panic(expected: 'executor not allowed')]
fn stranger_cannot_execute_named_plan() {
    let s = setup();
    let id = create_default(@s);
    execute_as(@s, stranger(), id, 0);
}

#[test]
fn anyone_can_execute_permissionless_plan() {
    let s = setup();
    let id = create_for(@s, owner(), zero());
    execute_as(@s, stranger(), id, 10_000);
    assert(usdc_of(@s, stranger()) == 10_000, 'stranger fee');
}

#[test]
#[should_panic(expected: 'executor not allowed')]
fn old_executor_rejected_after_set_executor() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_executor(id, stranger());
    unprank(@s);
    execute_as(@s, executor(), id, 0);
}

#[test]
#[should_panic(expected: 'stale epoch')]
fn wrong_epoch_reverts() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, executor());
    s.registry.execute(id, 1, routes(@s), 0);
}

#[test]
#[should_panic(expected: 'stale epoch')]
fn epoch_quoted_before_set_limits_reverts() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_limits(id, 200, MAX_FEE, DAY);
    unprank(@s);
    prank(@s, executor());
    s.registry.execute(id, 0, routes(@s), 0);
}

#[test]
fn new_epoch_after_set_limits_executes() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_limits(id, 50, MAX_FEE, DAY);
    unprank(@s);
    prank(@s, executor());
    s.registry.execute(id, 1, routes(@s), 0);
    unprank(@s);
    assert(plan(@s, id).remaining == REMAINING - 1, 'executed');
}

#[test]
#[should_panic(expected: 'unknown plan')]
fn execute_unknown_plan_reverts() {
    let s = setup();
    prank(@s, executor());
    s.registry.execute(5, 0, routes(@s), 0);
}

#[test]
#[should_panic(expected: 'plan paused')]
fn paused_plan_cannot_execute() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.pause_plan(id);
    unprank(@s);
    execute_default(@s, id);
}

#[test]
fn resumed_plan_executes() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.pause_plan(id);
    s.registry.resume_plan(id);
    unprank(@s);
    execute_default(@s, id);
    assert(plan(@s, id).remaining == REMAINING - 1, 'executed');
}

#[test]
#[should_panic(expected: 'no executions left')]
fn cancel_then_execute_reverts() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.cancel_plan(id);
    unprank(@s);
    execute_default(@s, id);
}

// ---- worker fee ----

#[test]
#[should_panic(expected: 'worker fee too high')]
fn worker_fee_above_cap_reverts() {
    let s = setup();
    let id = create_default(@s);
    execute_as(@s, executor(), id, MAX_FEE + 1);
}

#[test]
fn zero_cap_with_zero_fee_succeeds() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 2, DAY, SLIPPAGE, 0, executor());
    execute_as(@s, executor(), id, 0);
    assert(usdc_of(@s, executor()) == 0, 'no fee');
    assert(btc_of(@s, owner()) == (AMOUNT_IN / 900).into(), 'full swap');
}

#[test]
#[should_panic(expected: 'worker fee too high')]
fn zero_cap_with_fee_of_one_reverts() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 2, DAY, SLIPPAGE, 0, executor());
    execute_as(@s, executor(), id, 1);
}

#[test]
fn smaller_fee_than_cap_is_honoured() {
    let s = setup();
    let id = create_default(@s);
    execute_as(@s, executor(), id, 1_000);
    assert(usdc_of(@s, executor()) == 1_000, 'fee');
    assert(btc_of(@s, owner()) == ((AMOUNT_IN - 1_000) / 900).into(), 'swap');
}

#[test]
fn leftover_is_zero_with_nonzero_fee() {
    // N1: baselines are taken before the pull; with an honest router nothing comes back.
    let s = setup();
    let id = create_default(@s);
    let before = usdc_of(@s, owner());
    execute_default(@s, id);
    assert(usdc_of(@s, owner()) == before - AMOUNT_IN.into(), 'no leftover refund');
    assert(usdc_of(@s, s.registry.contract_address) == 0, 'registry empty');
}

#[test]
fn router_leftover_is_returned_to_owner() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 2, DAY, 200, MAX_FEE, executor());
    // Router pulls 99 % of swap_in: 1 % (199 500 µUSDC) must come back. Output 1 % lower is
    // still above min_out at 200 bps.
    s.router.set_spend_bps(9_900);
    let before = usdc_of(@s, owner());
    execute_default(@s, id);
    let pulled: u256 = SWAP_IN.into() * 9_900 / 10_000;
    let leftover: u256 = SWAP_IN.into() - pulled;
    assert(usdc_of(@s, owner()) == before - AMOUNT_IN.into() + leftover, 'leftover returned');
    assert(usdc_of(@s, s.registry.contract_address) == 0, 'registry empty');
}

// ---- output checks and tampering routers ----

#[test]
#[feature("safe_dispatcher")]
fn router_paying_below_min_out_reverts_and_nothing_is_pulled() {
    let s = setup();
    let id = create_default(@s);
    s.router.set_enforce_min(false); // broken/upgraded router: only the registry's check remains
    s.router.set_rate(1, 910); // ~1.1 % below the oracle
    let before = usdc_of(@s, owner());
    prank(@s, executor());
    match s.safe.execute(id, 0, routes(@s), MAX_FEE) {
        Result::Ok(_) => panic!("executed"),
        Result::Err(e) => assert(reason(e) == 'insufficient output', 'reason'),
    }
    unprank(@s);
    assert(usdc_of(@s, owner()) == before, 'nothing pulled');
    assert(usdc_of(@s, executor()) == 0, 'no fee paid');
    assert(plan(@s, id).remaining == REMAINING, 'state unchanged');
    assert(plan(@s, id).next_at == T0, 'slot unchanged');
}

#[test]
#[should_panic(expected: 'Insufficient tokens received')]
fn router_enforcing_min_out_reverts_below_min() {
    let s = setup();
    let id = create_default(@s);
    s.router.set_rate(1, 910);
    execute_default(@s, id);
}

#[test]
fn output_just_at_min_out_succeeds() {
    let s = setup();
    let id = create_default(@s);
    // Pay exactly MIN_OUT for SWAP_IN.
    s.router.set_rate(MIN_OUT, SWAP_IN.into());
    execute_default(@s, id);
    assert(btc_of(@s, owner()) == MIN_OUT, 'paid min');
}

#[test]
#[should_panic(expected: 'insufficient output')]
fn router_paying_in_wrong_token_reverts() {
    let s = setup();
    let id = create_default(@s);
    let other = deploy_token(8);
    other.mint(s.router.contract_address, (SATS_PER_BTC).into());
    s.router.set_output_token(other.contract_address);
    s.router.set_enforce_min(false);
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'swap failed')]
fn router_returning_false_reverts() {
    let s = setup();
    let id = create_default(@s);
    s.router.set_return_false(true);
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'Beneficiary is not the caller')]
fn mock_router_rejects_beneficiary_other_than_caller() {
    // The registry always passes itself; anyone naming another beneficiary is refused (C1).
    let s = setup();
    approve_usdc(s.usdc, stranger(), s.router.contract_address, USDC);
    start_cheat_caller_address(s.router.contract_address, stranger());
    IAvnuExchangeDispatcher { contract_address: s.router.contract_address }
        .multi_route_swap(
            s.usdc.contract_address,
            USDC.into(),
            s.btc.contract_address,
            0,
            0,
            owner(),
            0,
            zero(),
            route_list(@s),
        );
    stop_cheat_caller_address(s.router.contract_address);
}

#[test]
#[should_panic(expected: 'ReentrancyGuard: reentrant call')]
fn reentrant_router_reverts() {
    let s = setup();
    let id = create_for(@s, owner(), zero());
    let other = create_for(@s, owner_b(), zero());
    s.router.set_reenter(s.registry.contract_address, other, 0);
    execute_as(@s, stranger(), id, 0);
}

// ---- allowance, balance, token return values ----

#[test]
#[feature("safe_dispatcher")]
fn allowance_revoked_between_simulate_and_execute_reverts_state_unchanged() {
    let s = setup();
    let id = create_default(@s);
    // The worker simulated with the allowance in place; the owner then revokes it.
    approve_usdc(s.usdc, owner(), s.registry.contract_address, 0);
    prank(@s, executor());
    match s.safe.execute(id, 0, routes(@s), MAX_FEE) {
        Result::Ok(_) => panic!("executed"),
        Result::Err(e) => assert(reason(e) == 'ERC20: insufficient allowance', 'reason'),
    }
    unprank(@s);
    let p = plan(@s, id);
    assert(p.remaining == REMAINING && p.next_at == T0, 'state unchanged');
    assert(usdc_of(@s, executor()) == 0, 'no fee');
}

#[test]
#[should_panic(expected: 'ERC20: insufficient balance')]
fn owner_without_balance_reverts() {
    let s = setup();
    let poor = addr('poor');
    approve_usdc(s.usdc, poor, s.registry.contract_address, 1_000 * USDC);
    let id = create_for(@s, poor, executor());
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'transfer failed')]
fn transfer_from_returning_false_reverts() {
    let s = setup();
    let id = create_default(@s);
    s.usdc.set_transfer_from_returns_false(true);
    execute_default(@s, id);
}

#[test]
fn prefunded_registry_still_executes_and_dust_stays() {
    // H2: a 1 µUSDC / 1 sat donation must not DoS anything; deltas only.
    let s = setup();
    let reg = s.registry.contract_address;
    s.usdc.mint(reg, 1);
    s.btc.mint(reg, 1);
    let id = create_default(@s);
    execute_default(@s, id);
    assert(btc_of(@s, owner()) == FAIR_OUT, 'owner gets only the swap');
    assert(usdc_of(@s, reg) == 1, 'usdc dust untouched');
    assert(btc_of(@s, reg) == 1, 'btc dust untouched');
}

#[test]
fn two_owners_execute_independently() {
    let s = setup();
    let a = create_default(@s);
    let b = create_for(@s, owner_b(), executor());
    execute_default(@s, a);
    execute_default(@s, b);
    assert(btc_of(@s, owner()) == FAIR_OUT, 'a');
    assert(btc_of(@s, owner_b()) == FAIR_OUT, 'b');
}

#[test]
fn output_goes_to_owner_not_executor() {
    let s = setup();
    let id = create_for(@s, owner(), zero());
    execute_as(@s, stranger(), id, 0);
    assert(btc_of(@s, stranger()) == 0, 'executor got output');
    assert(btc_of(@s, owner()) == (AMOUNT_IN / 900).into(), 'owner output');
}

// ---- opaque routes (forwarded verbatim) ----

#[test]
#[should_panic(expected: 'invalid route sell')]
fn routes_reach_the_router_verbatim() {
    // The router sees exactly the routes the executor passed.
    let s = setup();
    let id = create_default(@s);
    let mut r = route_list(@s);
    let mut bad = r.pop_front().unwrap();
    bad.sell_token = s.btc.contract_address;
    let epoch = plan(@s, id).epoch;
    prank(@s, executor());
    s.registry.execute(id, epoch, ser_routes(array![bad]), MAX_FEE);
}

#[test]
#[feature("safe_dispatcher")]
fn trailing_garbage_in_routes_reverts_state_unchanged() {
    let s = setup();
    let id = create_default(@s);
    let mut r = routes(@s);
    r.append(0x1234);
    prank(@s, executor());
    let res = s.safe.execute(id, 0, r, MAX_FEE);
    unprank(@s);
    assert(res.is_err(), 'should revert');
    assert(plan(@s, id).remaining == REMAINING, 'state unchanged');
}

#[test]
#[feature("safe_dispatcher")]
fn malformed_routes_revert_state_unchanged() {
    // A length prefix promising more routes than supplied cannot be decoded by the router.
    let s = setup();
    let id = create_default(@s);
    prank(@s, executor());
    let res = s.safe.execute(id, 0, array![5, 1, 2], MAX_FEE);
    unprank(@s);
    assert(res.is_err(), 'should revert');
    assert(usdc_of(@s, executor()) == 0, 'no fee');
}

#[test]
fn empty_routes_reach_the_router() {
    // The mock accepts an empty route list (it prices by its rate); the registry adds nothing.
    let s = setup();
    let id = create_default(@s);
    let epoch = plan(@s, id).epoch;
    prank(@s, executor());
    s.registry.execute(id, epoch, array![0], MAX_FEE);
    unprank(@s);
    assert(btc_of(@s, owner()) == FAIR_OUT, 'executed');
}
