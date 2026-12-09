//! Pragma-compatible oracle for tests and Sepolia (the Sepolia Pragma BTC/USD feed froze for 37
//! days, SPIKES.md §4). Same `get_data_median(DataType) -> PragmaPricesResponse` ABI as mainnet.
//! Unset pairs answer like a missing feed (all zeros); `set_reverts` makes a pair panic, the way
//! a retired pair might. Anyone can set prices: it is a test fixture, never a price source.
use crate::interfaces::{DataType, PragmaPricesResponse};

#[starknet::interface]
pub trait IMockOracle<T> {
    fn get_data_median(self: @T, data_type: DataType) -> PragmaPricesResponse;
    /// `expiration`: `None`, or `Some(t)` (mainnet spot answers `Some(0)`).
    fn set_price(
        ref self: T,
        pair_id: felt252,
        price: u128,
        decimals: u32,
        last_updated_timestamp: u64,
        num_sources_aggregated: u32,
        expiration: Option<u64>,
    );
    fn set_reverts(ref self: T, pair_id: felt252, reverts: bool);
    /// Live mode: `last_updated_timestamp` reads as the current block time, so a Sepolia
    /// deployment never goes stale between buys (unattended worker runs).
    fn set_live(ref self: T, pair_id: felt252, live: bool);
}

#[starknet::contract]
pub mod MockOracle {
    use starknet::get_block_timestamp;
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess};
    use crate::interfaces::{DataType, PragmaPricesResponse};

    #[derive(Drop, Copy, Serde, starknet::Store)]
    struct Entry {
        price: u128,
        decimals: u32,
        last_updated_timestamp: u64,
        num_sources_aggregated: u32,
        has_expiration: bool,
        expiration: u64,
    }

    #[storage]
    struct Storage {
        entries: Map<felt252, Entry>,
        reverts: Map<felt252, bool>,
        live: Map<felt252, bool>,
    }

    #[abi(embed_v0)]
    impl MockOracleImpl of super::IMockOracle<ContractState> {
        fn get_data_median(self: @ContractState, data_type: DataType) -> PragmaPricesResponse {
            let pair_id = match data_type {
                DataType::SpotEntry(id) => id,
                DataType::FutureEntry((id, _)) => id,
                DataType::GenericEntry(id) => id,
            };
            assert(!self.reverts.read(pair_id), 'mock oracle: pair retired');
            let e = self.entries.read(pair_id);
            PragmaPricesResponse {
                price: e.price,
                decimals: e.decimals,
                last_updated_timestamp: if self.live.read(pair_id) {
                    get_block_timestamp()
                } else {
                    e.last_updated_timestamp
                },
                num_sources_aggregated: e.num_sources_aggregated,
                expiration_timestamp: if e.has_expiration {
                    Option::Some(e.expiration)
                } else {
                    Option::None
                },
            }
        }

        fn set_price(
            ref self: ContractState,
            pair_id: felt252,
            price: u128,
            decimals: u32,
            last_updated_timestamp: u64,
            num_sources_aggregated: u32,
            expiration: Option<u64>,
        ) {
            let (has_expiration, expiration) = match expiration {
                Option::Some(t) => (true, t),
                Option::None => (false, 0),
            };
            self
                .entries
                .write(
                    pair_id,
                    Entry {
                        price,
                        decimals,
                        last_updated_timestamp,
                        num_sources_aggregated,
                        has_expiration,
                        expiration,
                    },
                );
        }

        fn set_reverts(ref self: ContractState, pair_id: felt252, reverts: bool) {
            self.reverts.write(pair_id, reverts);
        }

        fn set_live(ref self: ContractState, pair_id: felt252, live: bool) {
            self.live.write(pair_id, live);
        }
    }
}
