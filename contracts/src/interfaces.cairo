//! External ABIs the registry calls (ERC-20, AVNU mainnet exchange, Pragma oracle) and the
//! registry's own interface. The AVNU and Pragma types mirror the committed ABI fixtures in
//! `starknet-worker-protocol/fixtures/` byte for byte (serialisation order matters).
use starknet::ContractAddress;

// ---------------------------------------------------------------------------------------------
// ERC-20 (the subset the registry needs)
// ---------------------------------------------------------------------------------------------

#[starknet::interface]
pub trait IERC20<T> {
    fn balance_of(self: @T, account: ContractAddress) -> u256;
    fn allowance(self: @T, owner: ContractAddress, spender: ContractAddress) -> u256;
    fn transfer(ref self: T, recipient: ContractAddress, amount: u256) -> bool;
    fn transfer_from(
        ref self: T, sender: ContractAddress, recipient: ContractAddress, amount: u256,
    ) -> bool;
    fn approve(ref self: T, spender: ContractAddress, amount: u256) -> bool;
}

// ---------------------------------------------------------------------------------------------
// AVNU exchange `multi_route_swap` (mainnet 0x04270219…3b0f, class 0x210cb6…fb1b).
//
// `Route` documents the wire layout the live router accepts today; the registry itself takes
// routes as opaque felts (see `IDcaRegistry::execute`). It is the FLAT layout `{sell_token, buy_token, exchange_address, percent,
// additional_swap_params}`. This is NOT the `Route { sell_token, buy_token, swap: RouteSwap }`
// that the class ABI (and ARCHITECTURE.md §5.4 / SPIKES.md §3) declares: on a mainnet fork at
// block 19 217 837 the live router rejects the `RouteSwap` encoding with
// "Failed to deserialize param #9" and fills the flat encoding, which is also exactly what
// `https://starknet.api.avnu.fi/swap/v2/build` and `/swap/v3/build` emit today
// (tests/test_fork.cairo, `fork_avnu_rejects_routeswap_layout`). The Sepolia router uses the same
// flat layout but has no liquidity, so Sepolia deployments use MockRouter.
// ---------------------------------------------------------------------------------------------

#[derive(Drop, Clone, Serde, PartialEq, Debug)]
pub struct Route {
    pub sell_token: ContractAddress,
    pub buy_token: ContractAddress,
    pub exchange_address: ContractAddress,
    /// Share of the hop, 10^12 = 100 %.
    pub percent: u128,
    pub additional_swap_params: Array<felt252>,
}

#[starknet::interface]
pub trait IAvnuExchange<T> {
    fn multi_route_swap(
        ref self: T,
        sell_token_address: ContractAddress,
        sell_token_amount: u256,
        buy_token_address: ContractAddress,
        buy_token_amount: u256,
        buy_token_min_amount: u256,
        beneficiary: ContractAddress,
        integrator_fee_amount_bps: u128,
        integrator_fee_recipient: ContractAddress,
        routes: Array<Route>,
    ) -> bool;
}

// ---------------------------------------------------------------------------------------------
// Pragma oracle (mainnet class 0x4d6370…d8e7). In the ABI `Option::Some` is variant 0, so the
// spot response tail `0x0, 0x0` decodes as `Some(0)`: the registry treats `Some(0)` as "no
// expiration" (starknet-worker-protocol README, fixture finding 1).
// ---------------------------------------------------------------------------------------------

#[derive(Drop, Copy, Serde, PartialEq, Debug)]
pub enum DataType {
    SpotEntry: felt252,
    FutureEntry: (felt252, u64),
    GenericEntry: felt252,
}

#[derive(Drop, Copy, Serde, PartialEq, Debug)]
pub struct PragmaPricesResponse {
    pub price: u128,
    pub decimals: u32,
    pub last_updated_timestamp: u64,
    pub num_sources_aggregated: u32,
    pub expiration_timestamp: Option<u64>,
}

#[starknet::interface]
pub trait IPragmaOracle<T> {
    fn get_data_median(self: @T, data_type: DataType) -> PragmaPricesResponse;
}

// ---------------------------------------------------------------------------------------------
// DcaRegistry
// ---------------------------------------------------------------------------------------------

#[derive(Drop, Copy, Serde, starknet::Store, PartialEq, Debug)]
pub struct Plan {
    /// Pays USDC via allowance and receives strkBTC. No separate recipient in v1 (H4).
    pub owner: ContractAddress,
    /// 0 = anyone may execute.
    pub allowed_executor: ContractAddress,
    /// `owner_generation[owner]` when the plan was created; `revoke_all` makes it stale for ever.
    pub generation: u64,
    /// USDC base units pulled per execution (worker fee included).
    pub amount_in: u128,
    pub interval: u64,
    /// Start of the next slot.
    pub next_at: u64,
    /// A slot is executable during `[slot_start, slot_start + window]`.
    pub window: u64,
    pub remaining: u32,
    pub max_slippage_bps: u16,
    pub max_worker_fee: u128,
    /// Bumped by `set_limits` / `set_executor`; `execute` must quote it (L6).
    pub epoch: u64,
    pub paused: bool,
    pub exists: bool,
}

/// Result of the oracle read used by `execute` and `quote_min_out`.
#[derive(Drop, Copy, Serde, PartialEq, Debug)]
pub struct OracleQuote {
    /// Zero-slippage output in `token_out` base units for the quoted input.
    pub fair_out: u256,
    pub btc_price: u128,
    pub btc_decimals: u32,
    pub btc_updated_at: u64,
    pub usdc_price: u128,
    pub usdc_decimals: u32,
    pub usdc_fallback: bool,
}

#[starknet::interface]
pub trait IDcaRegistry<T> {
    // ---- plan owner ----
    fn create_plan(
        ref self: T,
        amount_in: u128,
        interval: u64,
        first_at: u64,
        remaining: u32,
        window: u64,
        max_slippage_bps: u16,
        max_worker_fee: u128,
        allowed_executor: ContractAddress,
    ) -> felt252;
    fn add_executions(ref self: T, plan_id: felt252, n: u32);
    fn set_remaining(ref self: T, plan_id: felt252, n: u32);
    fn set_limits(
        ref self: T, plan_id: felt252, max_slippage_bps: u16, max_worker_fee: u128, window: u64,
    );
    fn set_executor(ref self: T, plan_id: felt252, allowed_executor: ContractAddress);
    fn pause_plan(ref self: T, plan_id: felt252);
    fn resume_plan(ref self: T, plan_id: felt252);
    fn cancel_plan(ref self: T, plan_id: felt252);
    fn revoke_all(ref self: T);

    // ---- allowed executor (or anyone when allowed_executor == 0) ----
    /// `routes` is the Serde encoding of the router's `routes: Array<Route>` argument, length
    /// prefix included, i.e. the calldata of AVNU's `/swap/*/build` from index 11 on. The
    /// registry appends it verbatim after the arguments it fixes itself, so the registry keeps
    /// working if the (upgradeable) router changes its route encoding. It is untrusted: all
    /// guarantees come from the oracle minimum and the balance deltas.
    fn execute(
        ref self: T, plan_id: felt252, epoch: u64, routes: Array<felt252>, worker_fee: u128,
    );

    // ---- views (is_ready / job_owner come from IScheduledJob) ----
    fn get_plan(self: @T, plan_id: felt252) -> Plan;
    fn owner_generation(self: @T, owner: ContractAddress) -> u64;
    fn plan_count(self: @T) -> felt252;
    /// `(fair_out, btc_price, btc_decimals, btc_updated_at)` for `amount_in` of `token_in`
    /// swapped at the oracle price, with every oracle check `execute` applies (reverts where it
    /// would). `execute`'s minimum is `fair_out(swap_in) × (10000 − max_slippage_bps) / 10000`.
    fn quote_min_out(self: @T, amount_in: u128) -> (u256, u128, u32, u64);
    /// Full oracle read, including the USDC/USD leg and the fallback flag.
    fn quote(self: @T, amount_in: u128) -> OracleQuote;
    fn token_in(self: @T) -> ContractAddress;
    fn token_out(self: @T) -> ContractAddress;
    fn router(self: @T) -> ContractAddress;
    fn oracle(self: @T) -> ContractAddress;
    fn btc_pair_id(self: @T) -> felt252;
    fn usdc_pair_id(self: @T) -> felt252;
    fn max_oracle_age(self: @T) -> u64;
    fn min_sources(self: @T) -> u32;
}
