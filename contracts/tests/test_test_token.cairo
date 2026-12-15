//! The Sepolia TestToken: what wallets read (name, symbol, decimals, supply, camelCase), the
//! OpenZeppelin-layout Transfer events "scan held tokens" relies on, and a full buy through the
//! registry with these tokens on both sides.
use dca_contracts::interfaces::IDcaRegistryDispatcherTrait;
use dca_contracts::mocks::mock_erc20::IMockERC20DispatcherTrait;
use dca_contracts::mocks::test_token::TestToken;
use dca_contracts::mocks::test_token::{ITestTokenDispatcher, ITestTokenDispatcherTrait};
use snforge_std::{EventSpyAssertionsTrait, spy_events, start_cheat_caller_address, stop_cheat_caller_address};
use crate::common::*;

#[test]
fn wallets_can_read_it() {
    let s = setup_test_tokens();
    let t = ITestTokenDispatcher { contract_address: s.usdc.contract_address };
    assert(t.name() == "Mock USDC (testnet)", 'name');
    assert(t.symbol() == "mUSDC", 'symbol');
    assert(t.decimals() == 6, 'decimals');
    // setup minted 10 000 USDC to each of two owners
    assert(t.total_supply() == (20_000 * USDC).into(), 'supply');
    assert(t.totalSupply() == t.total_supply(), 'camel supply');
    assert(t.balanceOf(owner()) == t.balance_of(owner()), 'camel balance');
}

#[test]
fn mint_and_transfers_emit_transfer_events() {
    let s = setup_test_tokens();
    let t = ITestTokenDispatcher { contract_address: s.usdc.contract_address };
    let mut spy = spy_events();
    t.mint(stranger(), 5);
    start_cheat_caller_address(t.contract_address, stranger());
    t.transfer(owner_b(), 2);
    stop_cheat_caller_address(t.contract_address);
    spy
        .assert_emitted(
            @array![
                (t.contract_address, TestToken::Event::Transfer(TestToken::Transfer { from: zero(), to: stranger(), value: 5 })),
                (t.contract_address, TestToken::Event::Transfer(TestToken::Transfer { from: stranger(), to: owner_b(), value: 2 })),
            ],
        );
}

#[test]
#[should_panic(expected: 'ERC20: insufficient allowance')]
fn transfer_from_needs_allowance() {
    let s = setup_test_tokens();
    let t = ITestTokenDispatcher { contract_address: s.usdc.contract_address };
    start_cheat_caller_address(t.contract_address, stranger());
    t.transferFrom(owner(), stranger(), 1);
}

#[test]
fn a_buy_through_the_registry_works_with_test_tokens() {
    let s = setup_test_tokens();
    let id = create_default(@s);
    let before = usdc_of(@s, owner());
    execute_default(@s, id);
    assert(usdc_of(@s, owner()) == before - AMOUNT_IN.into(), 'owner usdc');
    assert(btc_of(@s, owner()) == 22_166, 'owner btc');
    assert(usdc_of(@s, executor()) == MAX_FEE.into(), 'worker fee');
    assert(s.usdc.allowance(s.registry.contract_address, s.router.contract_address) == 0, 'router allowance reset');
    assert(plan(@s, id).remaining == REMAINING - 1, 'remaining');
}
