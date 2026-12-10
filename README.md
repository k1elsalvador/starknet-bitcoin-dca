# starknet-bitcoin-dca

Scheduled USDC → strkBTC buys on Starknet, enforced by an immutable contract, with a static viewer.

| Directory | Content | Status |
|---|---|---|
| [`contracts/`](contracts/README.md) | `DcaRegistry` (Cairo, no admin), mocks, snforge tests incl. mainnet-fork tests, Sepolia deployment scripts | deployed on Sepolia with mocks (Phase 3) |
| [`viewer/`](viewer/README.md) | the web page: wallet status, authorizations, history with on-chain verification, worker panel, Bitcoin wallet (watch-only) and the Garden sweep with refund watcher | Phases 4–5, published at https://k1elsalvador.github.io/starknet-bitcoin-dca/ |

Testnet only. Mainnet deployment (Phase 6b) comes after the external audit and needs explicit approval.
