//! Oracle checks (M1), USDC/USD best-effort fallback (N5), decimals from the response (S2),
//! u256 intermediates (N12).
use dca_contracts::interfaces::{IDcaRegistryDispatcherTrait, IDcaRegistrySafeDispatcherTrait};
use dca_contracts::mocks::mock_oracle::IMockOracleDispatcherTrait;
use dca_contracts::mocks::mock_router::IMockRouterDispatcherTrait;
use snforge_std::{EventSpy, spy_events};
use starknet::ContractAddress;
use crate::common::*;

const SWAP_IN: u128 = AMOUNT_IN - MAX_FEE;

/// `(min_out, usdc_fallback)` of the last Executed.
fn last_min_out(ref spy: EventSpy, registry: ContractAddress) -> (u256, bool) {
    let d = last_executed(ref spy, registry);
    let lo: u128 = (*d.at(6)).try_into().unwrap();
    let hi: u128 = (*d.at(7)).try_into().unwrap();
    (u256 { low: lo, high: hi }, *d.at(11) == 1)
}

// ---- BTC/USD: mandatory, every check reverts ----

#[test]
#[should_panic(expected: 'oracle stale')]
fn btc_older_than_max_age_reverts() {
    let s = setup();
    let id = create_default(@s);
    warp(T0 + MAX_AGE + 1);
    execute_default(@s, id);
}

#[test]
fn btc_exactly_max_age_is_accepted() {
    let s = setup();
    let id = create_default(@s);
    warp(T0 + MAX_AGE);
    s.oracle.set_price(USDC_PAIR, USDC, 6, T0 + MAX_AGE, 9, Option::Some(0));
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'oracle price is zero')]
fn btc_zero_price_reverts() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, 0, 8, T0, 10, Option::Some(0));
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'oracle few sources')]
fn btc_too_few_sources_reverts() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0, MIN_SOURCES - 1, Option::Some(0));
    execute_default(@s, id);
}

#[test]
fn btc_with_exactly_min_sources_is_accepted() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0, MIN_SOURCES, Option::Some(0));
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'oracle expired')]
fn btc_expired_reverts() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0, 10, Option::Some(T0));
    execute_default(@s, id);
}

#[test]
fn btc_expiring_later_is_accepted() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0, 10, Option::Some(T0 + 1));
    execute_default(@s, id);
}

#[test]
fn btc_some_zero_expiration_means_none() {
    // Mainnet spot responses end in 0x0,0x0 = Some(0) (protocol README, fixture finding 1).
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0, 10, Option::Some(0));
    execute_default(@s, id);
}

#[test]
fn btc_none_expiration_is_accepted() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0, 10, Option::None);
    execute_default(@s, id);
}

#[test]
fn btc_timestamp_slightly_in_the_future_is_accepted() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP, 8, T0 + 30, 10, Option::Some(0));
    execute_default(@s, id);
}

#[test]
#[should_panic(expected: 'mock oracle: pair retired')]
fn btc_reverting_feed_reverts() {
    let s = setup();
    let id = create_default(@s);
    s.oracle.set_reverts(BTC_PAIR, true);
    execute_default(@s, id);
}

#[test]
#[feature("safe_dispatcher")]
fn stale_oracle_reverts_with_state_unchanged() {
    let s = setup();
    let id = create_default(@s);
    warp(T0 + 2 * MAX_AGE);
    let before = usdc_of(@s, owner());
    prank(@s, executor());
    match s.safe.execute(id, 0, routes(@s), MAX_FEE) {
        Result::Ok(_) => panic!("executed"),
        Result::Err(e) => assert(reason(e) == 'oracle stale', 'reason'),
    }
    unprank(@s);
    assert(usdc_of(@s, owner()) == before, 'nothing pulled');
    assert(plan(@s, id).remaining == REMAINING, 'unchanged');
}

// ---- min_out arithmetic ----

#[test]
fn quote_min_out_at_8dp_btc_and_6dp_usdc() {
    // SECURITY-REVIEW M1 numeric check: 20 USDC at 90 000 USD, USDC 1.00 -> 22 222 sats.
    let s = setup();
    let (fair, price, dec, updated) = s.registry.quote_min_out(20 * USDC);
    assert(fair == 22_222, 'fair');
    assert(price == BTC_PRICE_8DP && dec == 8 && updated == T0, 'oracle fields');
}

#[test]
fn min_out_applies_plan_slippage() {
    let s = setup();
    let id = create(@s, owner(), AMOUNT_IN, DAY, T0, 2, DAY, 100, MAX_FEE, executor());
    let mut spy = spy_events();
    execute_default(@s, id);
    let (min_out, fb) = last_min_out(ref spy, s.registry.contract_address);
    assert(min_out == expected_min_out(SWAP_IN, BTC_PRICE_8DP, 8, USDC, 6, 100), 'min_out');
    assert(min_out == 21_944, 'min_out value');
    assert(!fb, 'no fallback');
}

#[test]
fn decimals_are_read_from_the_response() {
    // Same price expressed with 10 decimals gives the same quote.
    let s = setup();
    s.oracle.set_price(BTC_PAIR, BTC_PRICE_8DP * 100, 10, T0, 10, Option::Some(0));
    let (fair, _, dec, _) = s.registry.quote_min_out(20 * USDC);
    assert(dec == 10, 'decimals');
    assert(fair == 22_222, 'fair');
}

#[test]
fn usdc_decimals_are_read_from_the_response() {
    let s = setup();
    s.oracle.set_price(USDC_PAIR, 100_000_000, 8, T0, 9, Option::Some(0)); // 1.0 at 8 dp
    let q = s.registry.quote(20 * USDC);
    assert(q.fair_out == 22_222 && !q.usdc_fallback && q.usdc_decimals == 8, 'usdc 8dp');
}

#[test]
fn u256_intermediates_at_18dp_btc_and_10_pow_12_amount() {
    // N12: 10^12 µUSDC (1 M USDC) with 18-dp feeds: the numerator is ~10^50, far above u128.
    let s = setup();
    s.oracle.set_price(BTC_PAIR, 90_000_000_000_000_000_000_000, 18, T0, 10, Option::Some(0));
    s.oracle.set_price(USDC_PAIR, 1_000_000_000_000_000_000, 18, T0, 9, Option::Some(0));
    let q = s.registry.quote(1_000_000_000_000);
    assert(q.fair_out == 1_111_111_111, 'fair 18dp');
    assert(!q.usdc_fallback, 'no fallback');
    assert(
        q.fair_out == expected_min_out(
            1_000_000_000_000, 90_000_000_000_000_000_000_000, 18, 1_000_000_000_000_000_000, 18, 0,
        ),
        'formula',
    );
}

#[test]
fn execute_at_18dp_feeds_succeeds() {
    let s = setup();
    s.oracle.set_price(BTC_PAIR, 90_000_000_000_000_000_000_000, 18, T0, 10, Option::Some(0));
    s.oracle.set_price(USDC_PAIR, 1_000_000_000_000_000_000, 18, T0, 9, Option::Some(0));
    let id = create_default(@s);
    execute_default(@s, id);
    assert(btc_of(@s, owner()) == 22_166, 'output');
}

#[test]
fn quote_tracks_btc_price() {
    let s = setup();
    s.oracle.set_price(BTC_PAIR, 45_000 * 100_000_000, 8, T0, 10, Option::Some(0));
    let (fair, _, _, _) = s.registry.quote_min_out(20 * USDC);
    assert(fair == 44_444, 'fair at 45k');
}

#[test]
#[should_panic(expected: 'min out is zero')]
fn dust_quote_rounding_to_zero_reverts() {
    // An absurd BTC price makes the fair output round to 0: never swap without a floor.
    let s = setup();
    s.oracle.set_price(BTC_PAIR, 0xffffffffffffffffffffffffffffffff, 8, T0, 10, Option::Some(0));
    let id = create_default(@s);
    execute_default(@s, id);
}

// ---- USDC/USD best-effort (N5) ----

fn fallback_case(s: @Setup) {
    let id = create_default(s);
    let mut spy = spy_events();
    execute_default(s, id);
    let (min_out, fb) = last_min_out(ref spy, *s.registry.contract_address);
    assert(fb, 'fallback flag');
    assert(min_out == expected_min_out(SWAP_IN, BTC_PRICE_8DP, 8, 1, 0, SLIPPAGE), 'min_out @1.0');
}

#[test]
fn usdc_stale_uses_fallback() {
    let s = setup();
    s.oracle.set_price(USDC_PAIR, USDC, 6, T0 - MAX_AGE - 1, 9, Option::Some(0));
    fallback_case(@s);
}

#[test]
fn usdc_zero_price_uses_fallback() {
    let s = setup();
    s.oracle.set_price(USDC_PAIR, 0, 6, T0, 9, Option::Some(0));
    fallback_case(@s);
}

#[test]
fn usdc_absent_uses_fallback() {
    let s = setup();
    s.oracle.set_price(USDC_PAIR, 0, 0, 0, 0, Option::None);
    fallback_case(@s);
}

#[test]
fn usdc_few_sources_uses_fallback() {
    let s = setup();
    s.oracle.set_price(USDC_PAIR, USDC, 6, T0, 2, Option::Some(0));
    fallback_case(@s);
}

#[test]
fn usdc_expired_uses_fallback() {
    let s = setup();
    s.oracle.set_price(USDC_PAIR, USDC, 6, T0, 9, Option::Some(T0));
    fallback_case(@s);
}

#[test]
fn usdc_reverting_feed_uses_fallback() {
    // A retired pair that panics must not brick the admin-free deployment.
    let s = setup();
    s.oracle.set_reverts(USDC_PAIR, true);
    fallback_case(@s);
}

#[test]
fn usdc_pair_zero_always_uses_fallback() {
    let s = setup_with_usdc_pair(0);
    fallback_case(@s);
}

#[test]
fn usdc_fallback_raises_min_out_during_a_depeg() {
    // USDC at 0.95: honest min_out is lower; with the feed gone the 1.0 fallback is stricter.
    let s = setup();
    s.oracle.set_price(USDC_PAIR, 950_000, 6, T0, 9, Option::Some(0));
    let live = s.registry.quote(SWAP_IN);
    s.oracle.set_reverts(USDC_PAIR, true);
    let fb = s.registry.quote(SWAP_IN);
    assert(!live.usdc_fallback && fb.usdc_fallback, 'flags');
    assert(fb.fair_out > live.fair_out, 'fallback is stricter');
    assert(live.fair_out == expected_min_out(SWAP_IN, BTC_PRICE_8DP, 8, 950_000, 6, 0), 'live');
}

#[test]
#[should_panic(expected: 'insufficient output')]
fn depeg_fallback_fails_closed_against_a_depeg_priced_route() {
    // The route pays the depegged rate (0.95), the feed is gone: the fallback refuses.
    let s = setup();
    s.router.set_enforce_min(false);
    s.router.set_rate(95, 90_000);
    s.oracle.set_reverts(USDC_PAIR, true);
    let id = create_default(@s);
    execute_default(@s, id);
}

#[test]
fn mock_oracle_live_mode_never_goes_stale() {
    // Sepolia deployments use live mode so unattended worker runs do not need price refreshes.
    let s = setup();
    s.oracle.set_live(BTC_PAIR, true);
    s.oracle.set_live(USDC_PAIR, true);
    let id = create_default(@s);
    warp(T0 + 10 * DAY);
    let q = s.registry.quote(SWAP_IN);
    assert(q.btc_updated_at == T0 + 10 * DAY && !q.usdc_fallback, 'live');
    execute_default(@s, id);
}
