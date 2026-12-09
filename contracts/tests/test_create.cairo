//! create_plan range checks, owner exclusions (I3), constructor checks, PlanCreated.
use dca_contracts::dca_registry::DcaRegistry;
use dca_contracts::interfaces::{IDcaRegistryDispatcherTrait, Plan};
use snforge_std::{EventSpyAssertionsTrait, spy_events};
use crate::common::*;

#[test]
fn create_plan_stores_all_fields() {
    let s = setup();
    let id = create_default(@s);
    assert(id == 1, 'first id');
    let p = plan(@s, id);
    assert(
        p == Plan {
            owner: owner(),
            allowed_executor: executor(),
            generation: 0,
            amount_in: AMOUNT_IN,
            interval: DAY,
            next_at: T0,
            window: DAY,
            remaining: REMAINING,
            max_slippage_bps: SLIPPAGE,
            max_worker_fee: MAX_FEE,
            epoch: 0,
            paused: false,
            exists: true,
        },
        'plan fields',
    );
    assert(s.registry.plan_count() == 1, 'count');
}

#[test]
fn create_plan_emits_plan_created() {
    let s = setup();
    let mut spy = spy_events();
    let id = create_default(@s);
    spy
        .assert_emitted(
            @array![
                (
                    s.registry.contract_address,
                    DcaRegistry::Event::PlanCreated(
                        DcaRegistry::PlanCreated {
                            owner: owner(),
                            plan_id: id,
                            allowed_executor: executor(),
                            generation: 0,
                            amount_in: AMOUNT_IN,
                            interval: DAY,
                            first_at: T0,
                            window: DAY,
                            remaining: REMAINING,
                            max_slippage_bps: SLIPPAGE,
                            max_worker_fee: MAX_FEE,
                        },
                    ),
                ),
            ],
        );
}

#[test]
fn plan_ids_are_sequential_across_owners() {
    let s = setup();
    assert(create_default(@s) == 1, 'id 1');
    assert(create_for(@s, owner_b(), zero()) == 2, 'id 2');
    assert(create_default(@s) == 3, 'id 3');
    assert(plan(@s, 2).owner == owner_b(), 'owner of 2');
}

#[test]
fn constructor_values_are_readable() {
    let s = setup();
    let r = s.registry;
    assert(r.token_in() == s.usdc.contract_address, 'token_in');
    assert(r.token_out() == s.btc.contract_address, 'token_out');
    assert(r.router() == s.router.contract_address, 'router');
    assert(r.oracle() == s.oracle.contract_address, 'oracle');
    assert(r.btc_pair_id() == BTC_PAIR, 'btc pair');
    assert(r.usdc_pair_id() == USDC_PAIR, 'usdc pair');
    assert(r.max_oracle_age() == MAX_AGE, 'age');
    assert(r.min_sources() == MIN_SOURCES, 'sources');
}

// ---- amount_in ----

#[test]
#[should_panic(expected: 'amount below minimum')]
fn amount_below_one_usdc_is_rejected() {
    let s = setup();
    create(@s, owner(), USDC - 1, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
fn amount_of_exactly_one_usdc_is_accepted() {
    let s = setup();
    let id = create(@s, owner(), USDC, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
    assert(plan(@s, id).amount_in == USDC, 'amount');
}

// ---- interval ----

#[test]
#[should_panic(expected: 'interval too short')]
fn interval_below_one_hour_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, HOUR - 1, T0, 1, 300, SLIPPAGE, 0, executor());
}

#[test]
fn interval_of_one_hour_is_accepted() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, HOUR, T0, 1, 300, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'interval too long')]
fn interval_above_366_days_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, 366 * DAY + 1, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
fn interval_of_366_days_is_accepted() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, 366 * DAY, T0, 1, 366 * DAY, SLIPPAGE, 0, executor());
}

// ---- window ----

#[test]
#[should_panic(expected: 'window too short')]
fn window_below_300_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0, 1, 299, SLIPPAGE, 0, executor());
}

#[test]
fn window_of_300_is_accepted() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 1, 300, SLIPPAGE, 0, executor());
    assert(plan(@s, id).window == 300, 'window');
}

#[test]
#[should_panic(expected: 'window above interval')]
fn window_above_interval_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY + 1, SLIPPAGE, 0, executor());
}

// ---- slippage ----

#[test]
#[should_panic(expected: 'slippage too low')]
fn slippage_below_10_bps_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, 9, 0, executor());
}

#[test]
#[should_panic(expected: 'slippage too high')]
fn slippage_above_200_bps_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, 201, 0, executor());
}

#[test]
fn slippage_bounds_10_and_200_are_accepted() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, 10, 0, executor());
    create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, 200, 0, executor());
}

// ---- max_worker_fee (N8) ----

#[test]
#[should_panic(expected: 'worker fee cap too high')]
fn max_worker_fee_above_a_tenth_of_amount_is_rejected() {
    let s = setup();
    // 1 USDC per buy: the cap is 0.1 USDC.
    create(@s, owner(), USDC, DAY, T0, 1, DAY, SLIPPAGE, USDC / 10 + 1, executor());
}

#[test]
fn max_worker_fee_of_exactly_a_tenth_is_accepted() {
    let s = setup();
    create(@s, owner(), 5 * USDC, DAY, T0, 1, DAY, SLIPPAGE, 500_000, executor());
}

#[test]
#[should_panic(expected: 'worker fee cap too high')]
fn max_worker_fee_above_one_usdc_is_rejected() {
    let s = setup();
    create(@s, owner(), 100 * USDC, DAY, T0, 1, DAY, SLIPPAGE, USDC + 1, executor());
}

#[test]
fn max_worker_fee_of_one_usdc_is_accepted_on_large_plans() {
    let s = setup();
    create(@s, owner(), 100 * USDC, DAY, T0, 1, DAY, SLIPPAGE, USDC, executor());
}

#[test]
fn max_worker_fee_zero_is_accepted() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
    assert(plan(@s, id).max_worker_fee == 0, 'fee');
}

// ---- first_at (L9) ----

#[test]
#[should_panic(expected: 'first_at in the past')]
fn first_at_more_than_600s_in_the_past_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0 - 601, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
fn first_at_600s_in_the_past_is_accepted() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0 - 600, 1, DAY, SLIPPAGE, 0, executor());
    assert(plan(@s, id).next_at == T0 - 600, 'next_at');
}

#[test]
#[should_panic(expected: 'first_at too far')]
fn first_at_beyond_366_days_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0 + 366 * DAY + 1, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
fn first_at_366_days_ahead_is_accepted() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0 + 366 * DAY, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'remaining is zero')]
fn remaining_zero_is_rejected() {
    let s = setup();
    create(@s, owner(), AMOUNT_IN, DAY, T0, 0, DAY, SLIPPAGE, 0, executor());
}

#[test]
fn date_plan_convention_is_accepted() {
    // DCA-UX §16.2: one plan per date, remaining 1, interval 1 day, window 6 h, first_at now+300.
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0 + 300, 1, 21_600, SLIPPAGE, MAX_FEE, executor());
    let p = plan(@s, id);
    assert(p.remaining == 1 && p.window == 21_600 && p.next_at == T0 + 300, 'date plan');
}

// ---- owner exclusions (I3) ----

#[test]
#[should_panic(expected: 'owner is zero')]
fn owner_zero_is_rejected() {
    let s = setup();
    create(@s, zero(), AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'owner is registry')]
fn owner_registry_is_rejected() {
    let s = setup();
    create(@s, s.registry.contract_address, AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'owner is router')]
fn owner_router_is_rejected() {
    let s = setup();
    create(@s, s.router.contract_address, AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'owner is token_in')]
fn owner_token_in_is_rejected() {
    let s = setup();
    create(@s, s.usdc.contract_address, AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'owner is token_out')]
fn owner_token_out_is_rejected() {
    let s = setup();
    create(@s, s.btc.contract_address, AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

#[test]
#[should_panic(expected: 'owner is oracle')]
fn owner_oracle_is_rejected() {
    let s = setup();
    create(@s, s.oracle.contract_address, AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
}

// ---- constructor ----

#[test]
#[should_panic]
fn constructor_rejects_same_token() {
    let t = deploy_token(6);
    deploy_registry_with(
        t.contract_address, t.contract_address, addr('r'), addr('o'), BTC_PAIR, USDC_PAIR,
    );
}

#[test]
#[should_panic]
fn constructor_rejects_zero_btc_pair() {
    deploy_registry_with(addr('a'), addr('b'), addr('r'), addr('o'), 0, USDC_PAIR);
}

#[test]
#[should_panic]
fn constructor_rejects_zero_router() {
    deploy_registry_with(addr('a'), addr('b'), zero(), addr('o'), BTC_PAIR, USDC_PAIR);
}

#[test]
fn constructor_accepts_zero_usdc_pair() {
    let a = deploy_registry_with(addr('a'), addr('b'), addr('r'), addr('o'), BTC_PAIR, 0);
    let r = dca_contracts::interfaces::IDcaRegistryDispatcher { contract_address: a };
    assert(r.usdc_pair_id() == 0, 'usdc pair');
}
