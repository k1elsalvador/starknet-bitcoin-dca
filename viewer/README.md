# `viewer/`: Bitcoin DCA viewer (Phase 4: sections (a) and (b))

A single static page (React 19 + Vite, no backend) for `DcaRegistry`: connect a Starknet wallet, see USDC and strkBTC balances and allowances, create and manage scheduled buys, and read their history, verified on-chain. Section (c), the Bitcoin destination and the Garden sweep, is Phase 5.

Canonical address: **https://k1elsalvador.github.io/starknet-bitcoin-dca/**. This build is for **Starknet Sepolia** with the Phase 3 mock tokens and mock oracle (`contracts/deployments/sepolia.json`). Nothing here has value.

## Run it

Node 22 or newer (CI uses 24; npm 10 on Node 22 trips over the vitest peer set, npm 11 works).

```sh
cd viewer
npm ci
npm test            # Vitest: calldata order, allowance arithmetic, receipt verifier, storage, CSP/N4 build rules, routes
npm run build
npx vite preview    # http://localhost:4173/
```

Any static server works on the built `dist/`. The page uses a relative base and a hash router (`#/`, `#/plan/<id>`), so it runs from any origin and path. **`file://` is not supported** (no `crypto.subtle`, and some browsers block `wss:` from `file:`).

`npm run dev` works too, but the CSP is only added to production builds (the dev server injects inline scripts).

## What is pinned, and where

Trust-relevant configuration lives in this bundle and is **never read from browser storage** (ARCHITECTURE.md §6.1, H5):

| Value | Source |
|---|---|
| chain constants (tokens, AVNU, Pragma, Garden HTLC, chain id) | `starknet-worker-protocol` v0.1.0 (git dependency, commit `87e52dc`) |
| registry, RPC list (Sepolia) | committed `viewer/.env`: `VITE_DCA_REGISTRY_SN_SEPOLIA`, `VITE_RPC_URLS_SN_SEPOLIA`. The protocol package has `dcaRegistry: null` for Sepolia until it pins the Phase 3 address. |
| tokens actually used | read from the registry itself (`token_in`, `token_out`). On Sepolia they are the mocks; on mainnet the viewer refuses to sign if they differ from the protocol constants. |
| default worker npub and executor | `starknet-worker-protocol` (`null` today: no K1 worker is pinned yet, so new plans default to "anyone may execute"; custom workers can be added and are always labelled custom) |
| mainnet | `VITE_*SN_MAIN*` overrides make the build **fail** (N4, tested). |

The registry is shown in full with a checksum: the first 8 hex of `sha256` of the 66-character address. For the Sepolia registry `0x05eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f` that is **`#848207d3`**.

RPC endpoints (Sepolia): `starknet-sepolia-rpc.publicnode.com`, `api.zan.top`, `starknet-sepolia.drpc.org`: three operators. A history row is "Verified on-chain" only when the receipts from at least two operators agree, contain the registry's `Executed` event with the row's `plan_id` and `owner` keys, and the tx hash backs no other row (§4.4).

## Storage

All keys are prefixed `starknet-bitcoin-dca:v1:`; the IndexedDB database is `starknet-bitcoin-dca`. Stored: relays, custom workers, the last wallet id, an optional read-only owner address, this browser's Nostr transport key (grants nothing), and (Phase 5) Bitcoin destinations and sweep records. Plans and history are always read from the chain.

Browser storage belongs to one origin. Moving between hosts (GitHub Pages, `localhost`, your own copy) needs **Backup → Export JSON** on the old one and **Import JSON** on the new one. Imported Bitcoin destinations must be re-confirmed against your own wallet before use (N9).

## Security properties (what the page does and does not do)

- It asks the wallet only for accounts, the chain id and `execute(calls)`. It never calls `signMessage` / `signTypedData` (T21; a test fails if either appears in the source).
- Every write shows a "What your wallet will show" block: each call in order, raw values next to their meaning, every address in full. Reject in the wallet if anything differs: the wallet is the only trusted display.
- Allowance changes are cumulative: creating a plan approves `current + amount_in × remaining`. Extending adds; cancelling can lower it; **Stop everything** sends `revoke_all()` and `approve(registry, 0)` in one multicall.
- strkBTC always goes to the plan owner (the contract has no recipient field).
- Worker answers are hints, rendered as text. Status comes from kind 39930 events of the worker's **pinned** pubkey only.
- CSP (production `index.html`): `script-src 'self'`, `style-src 'self'`, `connect-src` limited to `wss:` relays, the bundled RPC hosts, Garden and mempool.space (both Phase 5). No remote fonts, scripts or images.
- Wallet discovery follows get-starknet v4's injected-wallet rule, written out in `src/lib/wallet.ts`; the `get-starknet-core` package itself is not bundled because it ships a module-federation loader (direct `eval`) and writes un-namespaced localStorage keys.

## Verify a deployed build

The footer and **Settings and integrity** show the bundle version, the git commit, the origin and the pinned registry. To check what is served, check out that commit, run `npm ci && npm run build` in `viewer/`, and compare `dist/` with the served files.

## Testnet notes

- **Get 1,000 test USDC** (section (a)) calls the mock token's public `mint`. The mock oracle reports BTC at $90,000; the mock router pays the oracle price.
- No pinned worker exists on Sepolia yet. A plan can name any executor; the `dca` worker adapter (other repo) or anyone can call `execute`.
- Minimum interval is 1 hour (contract), minimum buy 20 USDC (viewer and worker policy; the contract accepts from 1 USDC).

## Not in this phase

Section (c) (Bitcoin destination, xpub derivation, balance and deposits through the bridge) and the Garden sweep are Phase 5. The draft preview shows the registry's own oracle floor (`quote_min_out`); AVNU's quote API is not called on Sepolia (no liquidity there).
