//! Slot arithmetic (H1): missed slots are skipped, never caught up; window edges; is_ready.
use dca_contracts::interfaces::IDcaRegistryDispatcherTrait;
use job_interface::IScheduledJobDispatcherTrait;
use snforge_std::{EventSpy, spy_events};
use starknet::ContractAddress;
use crate::common::*;

/// `(skipped, next_at)` of the last Executed.
fn last_skipped(ref spy: EventSpy, registry: ContractAddress) -> (u64, u64) {
    let d = last_executed(ref spy, registry);
    let n = d.len();
    (felt_u64(d.at(n - 3)), felt_u64(d.at(n - 1)))
}

#[test]
#[should_panic(expected: 'not yet')]
fn execute_before_first_at_reverts() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0 + 100, 3, DAY, SLIPPAGE, MAX_FEE, executor());
    execute_default(@s, id);
}

#[test]
fn execute_at_first_at_advances_one_interval() {
    let s = setup();
    let id = create_default(@s);
    let mut spy = spy_events();
    execute_default(@s, id);
    assert(plan(@s, id).next_at == T0 + DAY, 'next_at');
    assert(last_skipped(ref spy, s.registry.contract_address) == (0, T0 + DAY), 'skipped 0');
}

#[test]
#[should_panic(expected: 'not yet')]
fn second_execute_in_same_slot_reverts() {
    let s = setup();
    let id = create_default(@s);
    execute_default(@s, id);
    warp(T0 + DAY - 1);
    execute_default(@s, id);
}

#[test]
fn consecutive_slots_execute() {
    let s = setup();
    let id = create_default(@s);
    execute_default(@s, id);
    warp(T0 + DAY);
    set_default_prices(s.oracle, T0 + DAY);
    execute_default(@s, id);
    assert(plan(@s, id).next_at == T0 + 2 * DAY, 'next_at');
    assert(plan(@s, id).remaining == REMAINING - 2, 'remaining');
}

fn run_missed(n: u64) {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 3, HOUR, SLIPPAGE, MAX_FEE, executor());
    // Slot n starts at T0 + n days; arrive 10 minutes into it.
    let now = T0 + n * DAY + 600;
    warp(now);
    set_default_prices(s.oracle, now);
    let mut spy = spy_events();
    execute_default(@s, id);
    let (skipped, next_at) = last_skipped(ref spy, s.registry.contract_address);
    assert(skipped == n, 'skipped');
    assert(next_at == T0 + (n + 1) * DAY, 'next_at');
    // remaining decrements once per actual execution, never per skipped slot.
    assert(plan(@s, id).remaining == 2, 'remaining');
}

#[test]
fn missed_one_slot_is_skipped() {
    run_missed(1);
}

#[test]
fn missed_five_slots_are_skipped() {
    run_missed(5);
}

#[test]
fn missed_fifty_slots_are_skipped() {
    run_missed(50);
}

#[test]
fn window_edge_is_inclusive() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 3, HOUR, SLIPPAGE, MAX_FEE, executor());
    warp(T0 + HOUR);
    set_default_prices(s.oracle, T0 + HOUR);
    execute_default(@s, id);
    assert(plan(@s, id).next_at == T0 + DAY, 'next_at');
}

#[test]
#[should_panic(expected: 'outside window')]
fn one_second_after_window_reverts() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 3, HOUR, SLIPPAGE, MAX_FEE, executor());
    warp(T0 + HOUR + 1);
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'outside window')]
fn missed_slot_outside_its_window_reverts() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 3, HOUR, SLIPPAGE, MAX_FEE, executor());
    warp(T0 + 3 * DAY + HOUR + 1);
    set_default_prices(s.oracle, T0 + 3 * DAY + HOUR + 1);
    execute_default(@s, id);
}

#[test]
fn worker_down_for_two_slots_then_executes() {
    // Phase 3 acceptance: worker stopped for 2 slots (skip, then execute).
    let s = setup();
    let id = create_default(@s);
    execute_default(@s, id);
    let now = T0 + 3 * DAY + 5;
    warp(now);
    set_default_prices(s.oracle, now);
    let mut spy = spy_events();
    execute_default(@s, id);
    let (skipped, next_at) = last_skipped(ref spy, s.registry.contract_address);
    assert(skipped == 2, 'skipped 2');
    assert(next_at == T0 + 4 * DAY, 'next_at');
    assert(plan(@s, id).remaining == REMAINING - 2, 'remaining');
}

#[test]
fn last_execution_leaves_plan_done() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, MAX_FEE, executor());
    execute_default(@s, id);
    assert(plan(@s, id).remaining == 0, 'remaining');
    assert(s.job.is_ready(id) == (false, 0), 'done');
}

#[test]
#[should_panic(expected: 'no executions left')]
fn execute_after_last_execution_reverts() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 1, DAY, SLIPPAGE, MAX_FEE, executor());
    execute_default(@s, id);
    warp(T0 + DAY);
    set_default_prices(s.oracle, T0 + DAY);
    execute_default(@s, id);
}

// ---- is_ready ----

#[test]
fn is_ready_before_first_slot() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0 + 500, 3, HOUR, SLIPPAGE, MAX_FEE, executor());
    assert(s.job.is_ready(id) == (false, T0 + 500), 'before');
}

#[test]
fn is_ready_inside_and_outside_window() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 3, HOUR, SLIPPAGE, MAX_FEE, executor());
    warp(T0 + 2 * DAY + 10);
    assert(s.job.is_ready(id) == (true, T0 + 2 * DAY), 'inside');
    warp(T0 + 2 * DAY + HOUR + 1);
    assert(s.job.is_ready(id) == (false, T0 + 3 * DAY), 'outside');
}

#[test]
fn is_ready_false_when_paused_reports_slot() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.pause_plan(id);
    unprank(@s);
    assert(s.job.is_ready(id) == (false, T0), 'paused');
}

#[test]
fn is_ready_false_zero_for_unknown_and_cancelled() {
    let s = setup();
    let id = create_default(@s);
    assert(s.job.is_ready(77) == (false, 0), 'unknown');
    prank(@s, owner());
    s.registry.cancel_plan(id);
    unprank(@s);
    assert(s.job.is_ready(id) == (false, 0), 'cancelled');
}

#[test]
fn resume_after_long_pause_skips_paused_slots() {
    // DCA-UX: "buys that fall in the pause are skipped, not saved up".
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.pause_plan(id);
    unprank(@s);
    let now = T0 + 4 * DAY + 60;
    warp(now);
    set_default_prices(s.oracle, now);
    prank(@s, owner());
    s.registry.resume_plan(id);
    unprank(@s);
    execute_default(@s, id);
    assert(plan(@s, id).remaining == REMAINING - 1, 'one buy');
    assert(plan(@s, id).next_at == T0 + 5 * DAY, 'next_at');
}
