//! DcaRegistry: scheduled USDC -> strkBTC buys executed by anyone the plan owner allows.
//!
//! Permissions, not funds. The plan owner's wallet keeps its USDC and grants this contract a
//! finite ERC-20 allowance. On each slot an executor calls `execute` with AVNU routes only; the
//! contract pulls `amount_in`, pays at most `max_worker_fee`, swaps through the pinned router
//! with ITSELF as beneficiary (AVNU asserts `beneficiary == caller`, C1), checks its own
//! balance delta against an oracle-derived minimum and forwards everything to the owner in the
//! same transaction. It holds no funds between transactions (I3).
//!
//! Fully immutable: no owner, no guardian, no pause, no upgrade (ARCHITECTURE.md §5.4,
//! decision 2). All control is per plan owner: pause/cancel a plan, `revoke_all`, allowance.
#[starknet::contract]
pub mod DcaRegistry {
    use core::num::traits::Zero;
    use job_interface::{IScheduledJob, JobExecuted};
    use openzeppelin_security::reentrancyguard::ReentrancyGuardComponent;
    use starknet::storage::{
        Map, StoragePathEntry, StoragePointerReadAccess, StoragePointerWriteAccess,
    };
    use starknet::syscalls::call_contract_syscall;
    use starknet::{
        ContractAddress, SyscallResultTrait, get_block_timestamp, get_caller_address,
        get_contract_address,
    };
    use crate::interfaces::{
        DataType, IDcaRegistry,
        IERC20Dispatcher, IERC20DispatcherTrait, IPragmaOracleDispatcher,
        IPragmaOracleDispatcherTrait, IPragmaOracleSafeDispatcher,
        IPragmaOracleSafeDispatcherTrait, OracleQuote, Plan, PragmaPricesResponse,
    };

    component!(path: ReentrancyGuardComponent, storage: reentrancy, event: ReentrancyEvent);
    impl ReentrancyInternalImpl = ReentrancyGuardComponent::InternalImpl<ContractState>;

    /// 1 USDC: contract-level dust guard (viewer and worker enforce 20 USDC).
    pub const MIN_AMOUNT_IN: u128 = 1_000_000;
    /// Absolute cap on the per-buy worker fee (1 USDC); also capped at amount_in / 10 (N8).
    pub const MAX_WORKER_FEE_CAP: u128 = 1_000_000;
    pub const MIN_INTERVAL: u64 = 3600;
    pub const MAX_INTERVAL: u64 = 366 * 86400;
    pub const MIN_WINDOW: u64 = 300;
    pub const MIN_SLIPPAGE_BPS: u16 = 10;
    pub const MAX_SLIPPAGE_BPS: u16 = 200;
    /// `first_at` may lie this far in the past (sequencer timestamps lag, L9).
    pub const FIRST_AT_GRACE: u64 = 600;
    pub const BPS: u256 = 10_000;
    /// decimals(token_out) - decimals(token_in): strkBTC 8 - USDC 6 (§5.4 step 4).
    pub const DECIMALS_SHIFT: u32 = 2;
    /// Sanity bound on oracle-reported decimals (keeps 10^d far inside u256).
    pub const MAX_ORACLE_DECIMALS: u32 = 36;

    #[storage]
    struct Storage {
        token_in: ContractAddress,
        token_out: ContractAddress,
        router: ContractAddress,
        oracle: ContractAddress,
        btc_pair_id: felt252,
        usdc_pair_id: felt252,
        max_oracle_age: u64,
        min_sources: u32,
        plans: Map<felt252, Plan>,
        plan_count: felt252,
        owner_generation: Map<ContractAddress, u64>,
        #[substorage(v0)]
        reentrancy: ReentrancyGuardComponent::Storage,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        PlanCreated: PlanCreated,
        ExecutionsChanged: ExecutionsChanged,
        LimitsSet: LimitsSet,
        ExecutorSet: ExecutorSet,
        PlanPaused: PlanPaused,
        PlanCancelled: PlanCancelled,
        AllRevoked: AllRevoked,
        Executed: Executed,
        JobExecuted: JobExecuted,
        #[flat]
        ReentrancyEvent: ReentrancyGuardComponent::Event,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PlanCreated {
        #[key]
        pub owner: ContractAddress,
        #[key]
        pub plan_id: felt252,
        pub allowed_executor: ContractAddress,
        pub generation: u64,
        pub amount_in: u128,
        pub interval: u64,
        pub first_at: u64,
        pub window: u64,
        pub remaining: u32,
        pub max_slippage_bps: u16,
        pub max_worker_fee: u128,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ExecutionsChanged {
        #[key]
        pub owner: ContractAddress,
        #[key]
        pub plan_id: felt252,
        pub remaining: u32,
    }

    #[derive(Drop, starknet::Event)]
    pub struct LimitsSet {
        #[key]
        pub owner: ContractAddress,
        #[key]
        pub plan_id: felt252,
        pub max_slippage_bps: u16,
        pub max_worker_fee: u128,
        pub window: u64,
        pub epoch: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ExecutorSet {
        #[key]
        pub owner: ContractAddress,
        #[key]
        pub plan_id: felt252,
        pub allowed_executor: ContractAddress,
        pub epoch: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PlanPaused {
        #[key]
        pub owner: ContractAddress,
        #[key]
        pub plan_id: felt252,
        pub paused: bool,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PlanCancelled {
        #[key]
        pub owner: ContractAddress,
        #[key]
        pub plan_id: felt252,
    }

    #[derive(Drop, starknet::Event)]
    pub struct AllRevoked {
        #[key]
        pub owner: ContractAddress,
        pub generation: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Executed {
        #[key]
        pub plan_id: felt252,
        #[key]
        pub owner: ContractAddress,
        pub executor: ContractAddress,
        pub amount_in: u128,
        pub worker_fee: u128,
        pub swap_in: u128,
        pub amount_out: u256,
        pub min_out: u256,
        pub oracle_price: u128,
        pub oracle_decimals: u32,
        pub oracle_updated_at: u64,
        pub usdc_fallback: bool,
        pub skipped: u64,
        pub remaining: u32,
        pub next_at: u64,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        token_in: ContractAddress,
        token_out: ContractAddress,
        router: ContractAddress,
        oracle: ContractAddress,
        btc_pair_id: felt252,
        usdc_pair_id: felt252,
        max_oracle_age: u64,
        min_sources: u32,
    ) {
        assert(token_in.is_non_zero(), 'token_in is zero');
        assert(token_out.is_non_zero(), 'token_out is zero');
        assert(token_in != token_out, 'same token');
        assert(router.is_non_zero(), 'router is zero');
        assert(oracle.is_non_zero(), 'oracle is zero');
        assert(btc_pair_id != 0, 'btc pair is zero');
        assert(max_oracle_age > 0, 'oracle age is zero');
        assert(min_sources > 0, 'min sources is zero');
        self.token_in.write(token_in);
        self.token_out.write(token_out);
        self.router.write(router);
        self.oracle.write(oracle);
        self.btc_pair_id.write(btc_pair_id);
        self.usdc_pair_id.write(usdc_pair_id); // 0 = always use the 1.0 fallback
        self.max_oracle_age.write(max_oracle_age);
        self.min_sources.write(min_sources);
    }

    // -----------------------------------------------------------------------------------------
    // Pure helpers
    // -----------------------------------------------------------------------------------------

    pub fn pow10(n: u32) -> u256 {
        let mut r: u256 = 1;
        let mut i = 0;
        while i != n {
            r *= 10;
            i += 1;
        }
        r
    }

    fn min_u128(a: u128, b: u128) -> u128 {
        if a < b {
            a
        } else {
            b
        }
    }

    /// Range checks shared by `create_plan` and `set_limits`.
    fn assert_limits(
        amount_in: u128, interval: u64, window: u64, max_slippage_bps: u16, max_worker_fee: u128,
    ) {
        assert(window >= MIN_WINDOW, 'window too short');
        assert(window <= interval, 'window above interval');
        assert(max_slippage_bps >= MIN_SLIPPAGE_BPS, 'slippage too low');
        assert(max_slippage_bps <= MAX_SLIPPAGE_BPS, 'slippage too high');
        assert(
            max_worker_fee <= min_u128(MAX_WORKER_FEE_CAP, amount_in / 10), 'worker fee cap too high',
        );
    }

    /// `true` if `now` is past `ts + age` (timestamps from the future count as fresh).
    fn is_stale(now: u64, ts: u64, max_age: u64) -> bool {
        now > ts && now - ts > max_age
    }

    /// `Some(t)` with `t != 0` and `now >= t`. `Some(0)` and `None` both mean "no expiration".
    fn is_expired(now: u64, expiration: Option<u64>) -> bool {
        match expiration {
            Option::Some(t) => t != 0 && now >= t,
            Option::None => false,
        }
    }

    /// `(executable, slot_start, skipped)` for a plan at `now`, without the state checks.
    /// Slot arithmetic (H1): missed slots are skipped, never caught up.
    fn slot_at(p: @Plan, now: u64) -> (bool, u64, u64) {
        let next_at = *p.next_at;
        if now < next_at {
            return (false, next_at, 0);
        }
        let interval = *p.interval;
        let elapsed = now - next_at;
        let k = elapsed / interval;
        let slot_start = next_at + k * interval;
        if elapsed - k * interval <= *p.window {
            (true, slot_start, k)
        } else {
            (false, slot_start + interval, k)
        }
    }

    // -----------------------------------------------------------------------------------------
    // Internal
    // -----------------------------------------------------------------------------------------

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn load_plan(self: @ContractState, plan_id: felt252) -> Plan {
            let p = self.plans.entry(plan_id).read();
            assert(p.exists, 'unknown plan');
            p
        }

        /// Loads a plan the caller owns and that has not been revoked.
        fn load_owned(self: @ContractState, plan_id: felt252) -> Plan {
            let p = self.load_plan(plan_id);
            assert(get_caller_address() == p.owner, 'caller is not owner');
            assert(p.generation == self.owner_generation.entry(p.owner).read(), 'plan revoked');
            p
        }

        fn store(ref self: ContractState, plan_id: felt252, p: Plan) {
            self.plans.entry(plan_id).write(p);
        }

        fn is_revoked(self: @ContractState, p: @Plan) -> bool {
            *p.generation != self.owner_generation.entry(*p.owner).read()
        }

        /// Oracle read (§5.4 step 4). BTC/USD is mandatory and every check reverts; USDC/USD is
        /// best-effort and falls back to 1.0, which raises the minimum during a depeg (N5).
        #[feature("safe_dispatcher")]
        fn oracle_quote(self: @ContractState, swap_in: u128) -> OracleQuote {
            let now = get_block_timestamp();
            let max_age = self.max_oracle_age.read();
            let min_sources = self.min_sources.read();
            let oracle = self.oracle.read();

            let btc = IPragmaOracleDispatcher { contract_address: oracle }
                .get_data_median(DataType::SpotEntry(self.btc_pair_id.read()));
            assert(btc.price > 0, 'oracle price is zero');
            assert(!is_stale(now, btc.last_updated_timestamp, max_age), 'oracle stale');
            assert(btc.num_sources_aggregated >= min_sources, 'oracle few sources');
            assert(!is_expired(now, btc.expiration_timestamp), 'oracle expired');
            assert(btc.decimals <= MAX_ORACLE_DECIMALS, 'oracle decimals');

            // USDC/USD: any failure, including a reverting call (retired pair), uses 1.0.
            let mut usdc_price: u128 = 1;
            let mut usdc_decimals: u32 = 0;
            let mut usdc_fallback = true;
            let usdc_pair = self.usdc_pair_id.read();
            if usdc_pair != 0 {
                let res = IPragmaOracleSafeDispatcher { contract_address: oracle }
                    .get_data_median(DataType::SpotEntry(usdc_pair));
                if let Result::Ok(u) = res {
                    let r: PragmaPricesResponse = u;
                    if r.price > 0
                        && !is_stale(now, r.last_updated_timestamp, max_age)
                        && r.num_sources_aggregated >= min_sources
                        && !is_expired(now, r.expiration_timestamp)
                        && r.decimals <= MAX_ORACLE_DECIMALS {
                        usdc_price = r.price;
                        usdc_decimals = r.decimals;
                        usdc_fallback = false;
                    }
                }
            }

            // fair = swap_in × usdc × 10^(btc_dec + shift) / (btc × 10^usdc_dec), u256 (N12).
            let num: u256 = swap_in.into()
                * usdc_price.into()
                * pow10(btc.decimals + DECIMALS_SHIFT);
            let den: u256 = btc.price.into() * pow10(usdc_decimals);
            OracleQuote {
                fair_out: num / den,
                btc_price: btc.price,
                btc_decimals: btc.decimals,
                btc_updated_at: btc.last_updated_timestamp,
                usdc_price,
                usdc_decimals,
                usdc_fallback,
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // IScheduledJob (starknet-worker-protocol)
    // -----------------------------------------------------------------------------------------

    #[abi(embed_v0)]
    impl ScheduledJobImpl of IScheduledJob<ContractState> {
        /// `(ready, next_at)`. `(false, 0)` when the plan will never run again: unknown,
        /// no executions left, or revoked (generation mismatch, N13). A paused plan reports
        /// `(false, <slot it would run in>)`. Balance, allowance and oracle are not checked.
        fn is_ready(self: @ContractState, job_id: felt252) -> (bool, u64) {
            let p = self.plans.entry(job_id).read();
            if !p.exists || p.remaining == 0 || self.is_revoked(@p) {
                return (false, 0);
            }
            let (open, slot, _) = slot_at(@p, get_block_timestamp());
            (open && !p.paused, slot)
        }

        fn job_owner(self: @ContractState, job_id: felt252) -> ContractAddress {
            self.plans.entry(job_id).read().owner
        }
    }

    // -----------------------------------------------------------------------------------------
    // IDcaRegistry
    // -----------------------------------------------------------------------------------------

    #[abi(embed_v0)]
    impl DcaRegistryImpl of IDcaRegistry<ContractState> {
        fn create_plan(
            ref self: ContractState,
            amount_in: u128,
            interval: u64,
            first_at: u64,
            remaining: u32,
            window: u64,
            max_slippage_bps: u16,
            max_worker_fee: u128,
            allowed_executor: ContractAddress,
        ) -> felt252 {
            let owner = get_caller_address();
            let now = get_block_timestamp();

            // I3: the output can never be parked on a contract of the swap path.
            assert(owner.is_non_zero(), 'owner is zero');
            assert(owner != get_contract_address(), 'owner is registry');
            assert(owner != self.router.read(), 'owner is router');
            assert(owner != self.token_in.read(), 'owner is token_in');
            assert(owner != self.token_out.read(), 'owner is token_out');
            assert(owner != self.oracle.read(), 'owner is oracle');

            assert(amount_in >= MIN_AMOUNT_IN, 'amount below minimum');
            assert(interval >= MIN_INTERVAL, 'interval too short');
            assert(interval <= MAX_INTERVAL, 'interval too long');
            assert(remaining > 0, 'remaining is zero');
            assert(first_at + FIRST_AT_GRACE >= now, 'first_at in the past');
            assert(first_at <= now + MAX_INTERVAL, 'first_at too far');
            assert_limits(amount_in, interval, window, max_slippage_bps, max_worker_fee);

            let plan_id = self.plan_count.read() + 1;
            self.plan_count.write(plan_id);
            let generation = self.owner_generation.entry(owner).read();
            self
                .store(
                    plan_id,
                    Plan {
                        owner,
                        allowed_executor,
                        generation,
                        amount_in,
                        interval,
                        next_at: first_at,
                        window,
                        remaining,
                        max_slippage_bps,
                        max_worker_fee,
                        epoch: 0,
                        paused: false,
                        exists: true,
                    },
                );
            self
                .emit(
                    PlanCreated {
                        owner,
                        plan_id,
                        allowed_executor,
                        generation,
                        amount_in,
                        interval,
                        first_at,
                        window,
                        remaining,
                        max_slippage_bps,
                        max_worker_fee,
                    },
                );
            plan_id
        }

        fn add_executions(ref self: ContractState, plan_id: felt252, n: u32) {
            let mut p = self.load_owned(plan_id);
            p.remaining += n;
            self.store(plan_id, p);
            self.emit(ExecutionsChanged { owner: p.owner, plan_id, remaining: p.remaining });
        }

        fn set_remaining(ref self: ContractState, plan_id: felt252, n: u32) {
            let mut p = self.load_owned(plan_id);
            p.remaining = n;
            self.store(plan_id, p);
            self.emit(ExecutionsChanged { owner: p.owner, plan_id, remaining: n });
        }

        fn set_limits(
            ref self: ContractState,
            plan_id: felt252,
            max_slippage_bps: u16,
            max_worker_fee: u128,
            window: u64,
        ) {
            let mut p = self.load_owned(plan_id);
            assert_limits(p.amount_in, p.interval, window, max_slippage_bps, max_worker_fee);
            p.max_slippage_bps = max_slippage_bps;
            p.max_worker_fee = max_worker_fee;
            p.window = window;
            p.epoch += 1;
            self.store(plan_id, p);
            self
                .emit(
                    LimitsSet {
                        owner: p.owner,
                        plan_id,
                        max_slippage_bps,
                        max_worker_fee,
                        window,
                        epoch: p.epoch,
                    },
                );
        }

        fn set_executor(ref self: ContractState, plan_id: felt252, allowed_executor: ContractAddress) {
            let mut p = self.load_owned(plan_id);
            p.allowed_executor = allowed_executor;
            p.epoch += 1;
            self.store(plan_id, p);
            self.emit(ExecutorSet { owner: p.owner, plan_id, allowed_executor, epoch: p.epoch });
        }

        fn pause_plan(ref self: ContractState, plan_id: felt252) {
            let mut p = self.load_owned(plan_id);
            p.paused = true;
            self.store(plan_id, p);
            self.emit(PlanPaused { owner: p.owner, plan_id, paused: true });
        }

        fn resume_plan(ref self: ContractState, plan_id: felt252) {
            let mut p = self.load_owned(plan_id);
            p.paused = false;
            self.store(plan_id, p);
            self.emit(PlanPaused { owner: p.owner, plan_id, paused: false });
        }

        /// Zeroes `remaining`. Allowed on revoked plans too (idempotent clean-up). One buy may
        /// still land if its transaction was already in flight (L5).
        fn cancel_plan(ref self: ContractState, plan_id: felt252) {
            let mut p = self.load_plan(plan_id);
            assert(get_caller_address() == p.owner, 'caller is not owner');
            p.remaining = 0;
            self.store(plan_id, p);
            self.emit(PlanCancelled { owner: p.owner, plan_id });
        }

        /// Permanently disables every plan the caller created so far (no re-arm).
        fn revoke_all(ref self: ContractState) {
            let owner = get_caller_address();
            let g = self.owner_generation.entry(owner).read() + 1;
            self.owner_generation.entry(owner).write(g);
            self.emit(AllRevoked { owner, generation: g });
        }

        fn execute(
            ref self: ContractState,
            plan_id: felt252,
            epoch: u64,
            routes: Array<felt252>,
            worker_fee: u128,
        ) {
            self.reentrancy.start();
            let caller = get_caller_address();
            let this = get_contract_address();
            let now = get_block_timestamp();

            // 1. Checks.
            let mut p = self.load_plan(plan_id);
            assert(!p.paused, 'plan paused');
            assert(p.remaining > 0, 'no executions left');
            assert(epoch == p.epoch, 'stale epoch');
            assert(!self.is_revoked(@p), 'revoked');
            assert(p.allowed_executor.is_zero() || caller == p.allowed_executor, 'executor not allowed');

            // 2. Slot arithmetic (H1).
            assert(now >= p.next_at, 'not yet');
            let (open, _, skipped) = slot_at(@p, now);
            assert(open, 'outside window');
            p.next_at += (skipped + 1) * p.interval;

            // 3. Fee cap.
            assert(worker_fee <= p.max_worker_fee, 'worker fee too high');
            let swap_in = p.amount_in - worker_fee;
            assert(swap_in > 0, 'swap amount is zero');

            // 4. Oracle minimum.
            let q = self.oracle_quote(swap_in);
            let min_out = q.fair_out * (BPS - p.max_slippage_bps.into()) / BPS;
            assert(min_out > 0, 'min out is zero');

            // 5. Effects.
            p.remaining -= 1;
            self.store(plan_id, p);

            // 6. Baselines BEFORE the pull (N1), then pull and fee.
            let token_in = IERC20Dispatcher { contract_address: self.token_in.read() };
            let token_out = IERC20Dispatcher { contract_address: self.token_out.read() };
            let router_addr = self.router.read();
            let in_before = token_in.balance_of(this);
            let out_before = token_out.balance_of(this);
            let ok = token_in.transfer_from(p.owner, this, p.amount_in.into());
            assert(ok, 'transfer failed');
            if worker_fee > 0 {
                let ok = token_in.transfer(caller, worker_fee.into());
                assert(ok, 'fee transfer failed');
            }

            // 7. Swap with beneficiary = this (C1); exact approve, reset after (L2).
            let ok = token_in.approve(router_addr, swap_in.into());
            assert(ok, 'approve failed');
            //    Every argument but the last is fixed here; `routes` is appended verbatim.
            let mut calldata: Array<felt252> = array![];
            token_in.contract_address.serialize(ref calldata);
            let swap_in_u256: u256 = swap_in.into();
            swap_in_u256.serialize(ref calldata);
            token_out.contract_address.serialize(ref calldata);
            min_out.serialize(ref calldata); // buy_token_amount
            min_out.serialize(ref calldata); // buy_token_min_amount
            this.serialize(ref calldata); // beneficiary
            calldata.append(0); // integrator_fee_amount_bps
            calldata.append(0); // integrator_fee_recipient
            calldata.append_span(routes.span());
            let mut ret = call_contract_syscall(
                router_addr, selector!("multi_route_swap"), calldata.span(),
            )
                .unwrap_syscall();
            let ok: bool = Serde::deserialize(ref ret).expect('swap failed');
            assert(ok, 'swap failed');
            let ok = token_in.approve(router_addr, 0);
            assert(ok, 'approve failed');

            // 8. Deltas only (H2); everything goes to the owner.
            let received = token_out.balance_of(this) - out_before;
            assert(received >= min_out, 'insufficient output');
            let ok = token_out.transfer(p.owner, received);
            assert(ok, 'output transfer failed');
            let leftover = token_in.balance_of(this) - in_before;
            if leftover > 0 {
                let ok = token_in.transfer(p.owner, leftover);
                assert(ok, 'leftover transfer failed');
            }

            // 9. Events.
            self
                .emit(
                    Executed {
                        plan_id,
                        owner: p.owner,
                        executor: caller,
                        amount_in: p.amount_in,
                        worker_fee,
                        swap_in,
                        amount_out: received,
                        min_out,
                        oracle_price: q.btc_price,
                        oracle_decimals: q.btc_decimals,
                        oracle_updated_at: q.btc_updated_at,
                        usdc_fallback: q.usdc_fallback,
                        skipped,
                        remaining: p.remaining,
                        next_at: p.next_at,
                    },
                );
            self.emit(JobExecuted { job_id: plan_id, executor: caller });
            self.reentrancy.end();
        }

        fn get_plan(self: @ContractState, plan_id: felt252) -> Plan {
            self.plans.entry(plan_id).read()
        }

        fn owner_generation(self: @ContractState, owner: ContractAddress) -> u64 {
            self.owner_generation.entry(owner).read()
        }

        fn plan_count(self: @ContractState) -> felt252 {
            self.plan_count.read()
        }

        fn quote_min_out(self: @ContractState, amount_in: u128) -> (u256, u128, u32, u64) {
            let q = self.oracle_quote(amount_in);
            (q.fair_out, q.btc_price, q.btc_decimals, q.btc_updated_at)
        }

        fn quote(self: @ContractState, amount_in: u128) -> OracleQuote {
            self.oracle_quote(amount_in)
        }

        fn token_in(self: @ContractState) -> ContractAddress {
            self.token_in.read()
        }

        fn token_out(self: @ContractState) -> ContractAddress {
            self.token_out.read()
        }

        fn router(self: @ContractState) -> ContractAddress {
            self.router.read()
        }

        fn oracle(self: @ContractState) -> ContractAddress {
            self.oracle.read()
        }

        fn btc_pair_id(self: @ContractState) -> felt252 {
            self.btc_pair_id.read()
        }

        fn usdc_pair_id(self: @ContractState) -> felt252 {
            self.usdc_pair_id.read()
        }

        fn max_oracle_age(self: @ContractState) -> u64 {
            self.max_oracle_age.read()
        }

        fn min_sources(self: @ContractState) -> u32 {
            self.min_sources.read()
        }
    }
}
