//! Owner functions, negative tests for every entry point, revoke_all (generation) semantics.
use dca_contracts::dca_registry::DcaRegistry;
use dca_contracts::interfaces::{IDcaRegistryDispatcherTrait, IDcaRegistrySafeDispatcherTrait};
use job_interface::IScheduledJobDispatcherTrait;
use snforge_std::{EventSpyAssertionsTrait, spy_events};
use crate::common::*;

#[test]
fn add_executions_increments_remaining() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.add_executions(id, 4);
    unprank(@s);
    assert(plan(@s, id).remaining == REMAINING + 4, 'remaining');
    assert(plan(@s, id).epoch == 0, 'epoch unchanged');
}

#[test]
fn set_remaining_sets_exact_value() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_remaining(id, 2);
    unprank(@s);
    assert(plan(@s, id).remaining == 2, 'remaining');
}

#[test]
fn set_limits_updates_and_bumps_epoch() {
    let s = setup();
    let id = create_default(@s);
    let mut spy = spy_events();
    prank(@s, owner());
    s.registry.set_limits(id, 50, 100_000, 6 * HOUR);
    unprank(@s);
    let p = plan(@s, id);
    assert(p.max_slippage_bps == 50, 'slippage');
    assert(p.max_worker_fee == 100_000, 'fee');
    assert(p.window == 6 * HOUR, 'window');
    assert(p.epoch == 1, 'epoch');
    spy
        .assert_emitted(
            @array![
                (
                    s.registry.contract_address,
                    DcaRegistry::Event::LimitsSet(
                        DcaRegistry::LimitsSet {
                            owner: owner(),
                            plan_id: id,
                            max_slippage_bps: 50,
                            max_worker_fee: 100_000,
                            window: 6 * HOUR,
                            epoch: 1,
                        },
                    ),
                ),
            ],
        );
}

#[test]
#[should_panic(expected: 'worker fee cap too high')]
fn set_limits_rejects_fee_above_a_tenth() {
    let s = setup();
    let id = create_default(@s); // 20 USDC -> cap 1 USDC (absolute cap also 1 USDC)
    prank(@s, owner());
    s.registry.set_limits(id, SLIPPAGE, USDC + 1, DAY);
}

#[test]
#[should_panic(expected: 'worker fee cap too high')]
fn set_limits_rejects_fee_above_a_tenth_on_small_plan() {
    let s = setup();
    let id = create(@s, owner(), 2 * USDC, DAY, T0, 1, DAY, SLIPPAGE, 0, executor());
    prank(@s, owner());
    s.registry.set_limits(id, SLIPPAGE, 200_001, DAY);
}

#[test]
#[should_panic(expected: 'window above interval')]
fn set_limits_rejects_window_above_interval() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_limits(id, SLIPPAGE, MAX_FEE, DAY + 1);
}

#[test]
#[should_panic(expected: 'slippage too high')]
fn set_limits_rejects_slippage_out_of_range() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_limits(id, 201, MAX_FEE, DAY);
}

#[test]
fn set_executor_updates_and_bumps_epoch() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.set_executor(id, stranger());
    unprank(@s);
    assert(plan(@s, id).allowed_executor == stranger(), 'executor');
    assert(plan(@s, id).epoch == 1, 'epoch');
}

#[test]
fn pause_and_resume_toggle_flag() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.pause_plan(id);
    assert(plan(@s, id).paused, 'paused');
    s.registry.resume_plan(id);
    unprank(@s);
    assert(!plan(@s, id).paused, 'resumed');
}

#[test]
fn cancel_zeroes_remaining_and_emits() {
    let s = setup();
    let id = create_default(@s);
    let mut spy = spy_events();
    prank(@s, owner());
    s.registry.cancel_plan(id);
    unprank(@s);
    assert(plan(@s, id).remaining == 0, 'remaining');
    spy
        .assert_emitted(
            @array![
                (
                    s.registry.contract_address,
                    DcaRegistry::Event::PlanCancelled(
                        DcaRegistry::PlanCancelled { owner: owner(), plan_id: id },
                    ),
                ),
            ],
        );
}

// ---- no function other than the owner's can change a plan ----

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_add_executions() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.add_executions(id, 1);
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_set_remaining() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.set_remaining(id, 100);
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_set_limits() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.set_limits(id, 200, USDC, DAY);
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_set_executor() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.set_executor(id, stranger());
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_pause() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.pause_plan(id);
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_resume() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.pause_plan(id);
    prank(@s, stranger());
    s.registry.resume_plan(id);
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn stranger_cannot_cancel() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.cancel_plan(id);
}

#[test]
#[should_panic(expected: 'caller is not owner')]
fn allowed_executor_cannot_change_limits() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, executor());
    s.registry.set_limits(id, 200, USDC, DAY);
}

#[test]
#[should_panic(expected: 'unknown plan')]
fn owner_functions_on_unknown_plan_revert() {
    let s = setup();
    prank(@s, owner());
    s.registry.add_executions(42, 1);
}

#[test]
fn stranger_revoke_all_only_bumps_own_generation() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, stranger());
    s.registry.revoke_all();
    unprank(@s);
    assert(s.registry.owner_generation(stranger()) == 1, 'stranger gen');
    assert(s.registry.owner_generation(owner()) == 0, 'owner gen');
    execute_default(@s, id);
    assert(plan(@s, id).remaining == REMAINING - 1, 'still executes');
}

// ---- revoke_all ----

#[test]
fn revoke_all_bumps_generation_and_emits() {
    let s = setup();
    let mut spy = spy_events();
    prank(@s, owner());
    s.registry.revoke_all();
    s.registry.revoke_all();
    unprank(@s);
    assert(s.registry.owner_generation(owner()) == 2, 'generation');
    spy
        .assert_emitted(
            @array![
                (
                    s.registry.contract_address,
                    DcaRegistry::Event::AllRevoked(
                        DcaRegistry::AllRevoked { owner: owner(), generation: 2 },
                    ),
                ),
            ],
        );
}

#[test]
#[feature("safe_dispatcher")]
fn revoke_all_kills_every_older_plan_of_that_owner_only() {
    let s = setup();
    let a1 = create_default(@s);
    let a2 = create_for(@s, owner(), zero());
    let b1 = create_for(@s, owner_b(), executor());
    prank(@s, owner());
    s.registry.revoke_all();
    unprank(@s);

    let e1 = plan(@s, a1).epoch;
    prank(@s, executor());
    match s.safe.execute(a1, e1, routes(@s), MAX_FEE) {
        Result::Ok(_) => panic!("a1 executed"),
        Result::Err(e) => assert(reason(e) == 'revoked', 'a1 reason'),
    }
    match s.safe.execute(a2, 0, routes(@s), MAX_FEE) {
        Result::Ok(_) => panic!("a2 executed"),
        Result::Err(e) => assert(reason(e) == 'revoked', 'a2 reason'),
    }
    unprank(@s);
    // Other owners are untouched.
    execute_default(@s, b1);
    assert(plan(@s, b1).remaining == REMAINING - 1, 'b1 executed');
}

#[test]
fn plan_created_after_revoke_all_executes() {
    let s = setup();
    create_default(@s);
    prank(@s, owner());
    s.registry.revoke_all();
    unprank(@s);
    let fresh = create_default(@s);
    assert(plan(@s, fresh).generation == 1, 'fresh generation');
    execute_default(@s, fresh);
    assert(plan(@s, fresh).remaining == REMAINING - 1, 'fresh executed');
}

#[test]
#[should_panic(expected: 'plan revoked')]
fn revoked_plan_cannot_be_rearmed_with_add_executions() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.revoke_all();
    s.registry.add_executions(id, 10);
}

#[test]
#[should_panic(expected: 'plan revoked')]
fn revoked_plan_cannot_be_rearmed_with_set_limits() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.revoke_all();
    s.registry.set_limits(id, SLIPPAGE, MAX_FEE, DAY);
}

#[test]
fn revoked_plan_can_still_be_cancelled() {
    let s = setup();
    let id = create_default(@s);
    prank(@s, owner());
    s.registry.revoke_all();
    s.registry.cancel_plan(id);
    unprank(@s);
    assert(plan(@s, id).remaining == 0, 'cancelled');
}

#[test]
fn is_ready_is_false_zero_after_revoke_all() {
    let s = setup();
    let id = create_default(@s);
    assert(s.job.is_ready(id) == (true, T0), 'ready before');
    prank(@s, owner());
    s.registry.revoke_all();
    unprank(@s);
    assert(s.job.is_ready(id) == (false, 0), 'not ready after');
    // revoke_all does not zero remaining: the viewer derives "revoked" from the generation.
    assert(plan(@s, id).remaining == REMAINING, 'remaining kept');
    assert(plan(@s, id).generation != s.registry.owner_generation(owner()), 'gen mismatch');
}

#[test]
fn job_owner_returns_plan_owner() {
    let s = setup();
    let id = create_for(@s, owner_b(), zero());
    assert(s.job.job_owner(id) == owner_b(), 'job owner');
    assert(s.job.job_owner(99) == zero(), 'unknown');
}
