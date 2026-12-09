//! AVNU stand-in for tests and Sepolia (the Sepolia AVNU router has no liquidity, SPIKES.md §3).
//! It accepts the same `multi_route_swap` calldata as the live mainnet router (flat `Route`, see
//! `interfaces.cairo`) and asserts
//! `beneficiary == caller` exactly as AVNU's `before_swap` does (C1). It pulls the sell amount
//! from the caller with `transfer_from` and pays `sell × rate_num / rate_den` of the buy token
//! from its own pre-funded balance.
//!
//! The setters exist only to let tests misbehave on purpose (pay too little and ignore the
//! minimum, pull less than the sell amount, pay in the wrong token, return false, re-enter).
use starknet::ContractAddress;

#[starknet::interface]
pub trait IMockRouter<T> {
    fn set_rate(ref self: T, rate_num: u256, rate_den: u256);
    /// AVNU enforces `buy_token_min_amount`; `false` simulates a broken/upgraded router.
    fn set_enforce_min(ref self: T, v: bool);
    /// Share of `sell_token_amount` actually pulled (10000 = all, as AVNU).
    fn set_spend_bps(ref self: T, bps: u256);
    /// Pay the output in this token instead of `buy_token_address` (0 = honest).
    fn set_output_token(ref self: T, token: ContractAddress);
    fn set_return_false(ref self: T, v: bool);
    /// During the swap, call `DcaRegistry.execute(plan_id, epoch, [], 0)` on `target` (0 = off).
    fn set_reenter(ref self: T, target: ContractAddress, plan_id: felt252, epoch: u64);
    fn swap_count(self: @T) -> u32;
}

#[starknet::contract]
pub mod MockRouter {
    use core::num::traits::Zero;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address, get_contract_address};
    use crate::interfaces::{
        IAvnuExchange, IDcaRegistryDispatcher, IDcaRegistryDispatcherTrait, IERC20Dispatcher,
        IERC20DispatcherTrait, Route,
    };

    #[storage]
    struct Storage {
        rate_num: u256,
        rate_den: u256,
        enforce_min: bool,
        spend_bps: u256,
        output_token: ContractAddress,
        return_false: bool,
        reenter_target: ContractAddress,
        reenter_plan: felt252,
        reenter_epoch: u64,
        swap_count: u32,
    }

    #[constructor]
    fn constructor(ref self: ContractState, rate_num: u256, rate_den: u256) {
        assert(rate_den > 0, 'rate_den is zero');
        self.rate_num.write(rate_num);
        self.rate_den.write(rate_den);
        self.enforce_min.write(true);
        self.spend_bps.write(10_000);
    }

    #[abi(embed_v0)]
    impl ExchangeImpl of IAvnuExchange<ContractState> {
        fn multi_route_swap(
            ref self: ContractState,
            sell_token_address: ContractAddress,
            sell_token_amount: u256,
            buy_token_address: ContractAddress,
            buy_token_amount: u256,
            buy_token_min_amount: u256,
            beneficiary: ContractAddress,
            integrator_fee_amount_bps: u128,
            integrator_fee_recipient: ContractAddress,
            routes: Array<Route>,
        ) -> bool {
            let caller = get_caller_address();
            // AVNU before_swap: the swap output always goes to the caller.
            assert(beneficiary == caller, 'Beneficiary is not the caller');
            assert(sell_token_address != buy_token_address, 'same token');
            assert(sell_token_amount > 0, 'zero sell amount');
            let n = routes.len();
            if n > 0 {
                assert(*routes.at(0).sell_token == sell_token_address, 'invalid route sell');
                assert(*routes.at(n - 1).buy_token == buy_token_address, 'invalid route buy');
            }

            let pulled = sell_token_amount * self.spend_bps.read() / 10_000;
            let ok = IERC20Dispatcher { contract_address: sell_token_address }
                .transfer_from(caller, get_contract_address(), pulled);
            assert(ok, 'mock: pull failed');

            let target = self.reenter_target.read();
            if target.is_non_zero() {
                IDcaRegistryDispatcher { contract_address: target }
                    .execute(self.reenter_plan.read(), self.reenter_epoch.read(), array![], 0);
            }

            let out = pulled * self.rate_num.read() / self.rate_den.read();
            if self.enforce_min.read() {
                assert(out >= buy_token_min_amount, 'Insufficient tokens received');
            }
            let mut pay_token = self.output_token.read();
            if pay_token.is_zero() {
                pay_token = buy_token_address;
            }
            let ok = IERC20Dispatcher { contract_address: pay_token }.transfer(beneficiary, out);
            assert(ok, 'mock: pay failed');
            self.swap_count.write(self.swap_count.read() + 1);
            !self.return_false.read()
        }
    }

    #[abi(embed_v0)]
    impl ConfigImpl of super::IMockRouter<ContractState> {
        fn set_rate(ref self: ContractState, rate_num: u256, rate_den: u256) {
            assert(rate_den > 0, 'rate_den is zero');
            self.rate_num.write(rate_num);
            self.rate_den.write(rate_den);
        }

        fn set_enforce_min(ref self: ContractState, v: bool) {
            self.enforce_min.write(v);
        }

        fn set_spend_bps(ref self: ContractState, bps: u256) {
            assert(bps <= 10_000, 'bps too high');
            self.spend_bps.write(bps);
        }

        fn set_output_token(ref self: ContractState, token: ContractAddress) {
            self.output_token.write(token);
        }

        fn set_return_false(ref self: ContractState, v: bool) {
            self.return_false.write(v);
        }

        fn set_reenter(
            ref self: ContractState, target: ContractAddress, plan_id: felt252, epoch: u64,
        ) {
            self.reenter_target.write(target);
            self.reenter_plan.write(plan_id);
            self.reenter_epoch.write(epoch);
        }

        fn swap_count(self: @ContractState) -> u32 {
            self.swap_count.read()
        }
    }
}
