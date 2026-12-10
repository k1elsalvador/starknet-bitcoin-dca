# `viewer/`: Bitcoin DCA viewer (Phases 4 and 5: sections (a), (b), (c) and the sweep)

A single static page (React 19 + Vite, no backend) for `DcaRegistry`: connect a Starknet wallet, see USDC and strkBTC balances and allowances, create and manage scheduled buys, and read their history, verified on-chain. Section (c) shows your own Bitcoin wallet (watch-only) and sweeps strkBTC to it through Garden, user-present and checked field by field.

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

## Layout (UX v2)

Three areas that follow the money: **USDC** (left), **Plans** (middle: what is approved, each plan, a purchase summary with the last buy verified on-chain, full history one click away) and **Bitcoin** (right: one total, always split into "In your Bitcoin wallet" and "Waiting on Starknet", plus the sweep). On a laptop (≥ 1100 × 640) the page fits the screen and lists scroll inside their column; on a phone the areas stack under three summary tiles. Secondary actions sit behind each area's ⋯ menu; every write, including mint, refund and "set HTLC allowance to 0", goes through the same "What your wallet will show" review. `#/watch/<address>` opens a read-only view of any address (no wallet needed). "Open on your phone" shows a QR of the page address only. "≈ $" values use the registry's own oracle (marked "test price" on testnet). Spec: `../../DCA-UX-v2.md`.

## Storage

All keys are prefixed `starknet-bitcoin-dca:v1:`; the IndexedDB database is `starknet-bitcoin-dca`. Stored: relays, custom workers, the last wallet id, an optional read-only owner address, this browser's Nostr transport key (grants nothing), the Bitcoin destination (public key or address only) and sweep records. The optional Garden App ID lives in sessionStorage (this tab only). Plans and history are always read from the chain; sweep records are bookkeeping that the refund watcher re-checks on chain.

Browser storage belongs to one origin. Moving between hosts (GitHub Pages, `localhost`, your own copy) needs **Backup → Export JSON** on the old one and **Import JSON** on the new one. Imported Bitcoin destinations must be re-confirmed against your own wallet before use (N9).

## Security properties (what the page does and does not do)

- It asks the wallet only for accounts, the chain id and `execute(calls)`. It never calls `signMessage` / `signTypedData` (T21; a test fails if either appears in the source).
- Every write shows a "What your wallet will show" block: each call in order, raw values next to their meaning, every address in full. Reject in the wallet if anything differs: the wallet is the only trusted display.
- Allowance changes are cumulative: creating a plan approves `current + amount_in × remaining`. Extending adds; cancelling can lower it; **Stop everything** sends `revoke_all()` and `approve(registry, 0)` in one multicall.
- strkBTC always goes to the plan owner (the contract has no recipient field).
- Worker answers are hints, rendered as text. Status comes from kind 39930 events of the worker's **pinned** pubkey only.
- CSP (production `index.html`): `script-src 'self'`, `style-src 'self'`, `connect-src` limited to `wss:` relays, the bundled RPC hosts, Garden (mainnet and testnet API) and mempool.space. No remote fonts, scripts or images.
- Wallet discovery follows get-starknet v4's injected-wallet rule, written out in `src/lib/wallet.ts`; the `get-starknet-core` package itself is not bundled because it ships a module-federation loader (direct `eval`) and writes un-namespaced localStorage keys.

## Verify a deployed build

The footer and **Settings and integrity** show the bundle version, the git commit, the origin and the pinned registry. To check what is served, check out that commit, run `npm ci && npm run build` in `viewer/`, and compare `dist/` with the served files.

## Testnet notes

- **Get 1,000 test USDC** (section (a)) calls the mock token's public `mint`. The mock oracle reports BTC at $90,000; the mock router pays the oracle price.
- No pinned worker exists on Sepolia yet. A plan can name any executor; the `dca` worker adapter (other repo) or anyone can call `execute`.
- Minimum interval is 1 hour (contract), minimum buy 20 USDC (viewer and worker policy; the contract accepts from 1 USDC).

## Section (c) and the sweep (Phase 5)

**Destination.** An account public key (`xpub`/`zpub`, testnet `tpub`/`vpub`) or one address, with the script type chosen explicitly (p2wpkh, BIP84, or p2tr, BIP86): many wallets export a BIP84 account as `xpub`/`tpub`, so the prefix does not decide it. The page derives index 0 and the user confirms it against their own wallet before saving, and again after any backup import (N9). Derivation is checked against the published BIP84/BIP86 vectors (`src/lib/btc.test.ts`).

**Balance and deposits** come from the pinned `bitcoin-nostr-bridge` (`chain.xpub.txs`, `chain.xpub.balance`, `chain.address.txs`; requirements in `../../handoff/bitcoin-nostr-bridge-history.md`) or, when none is pinned or the user prefers, mempool.space (off by default on mainnet for privacy, on by default in testnet builds). Both are labelled with their source; nothing is signed on their word. No bridge is pinned yet, so builds use mempool.space.

**Sweep** (`src/lib/garden.ts`, ARCHITECTURE.md §5.2):

1. Next address = first unused receive index from a fresh scan, refused on an incomplete scan, more than 9 above the highest funded index, or above index 19 (`src/lib/destination.ts`). Continuity: every address a past sweep paid and every funded address must derive from the current destination at its path, otherwise sweeps are refused (H5).
2. The browser asks Garden for a quote and creates the order (`POST /orders`, with `garden-app-id` only if the user set one).
3. **Fresh `GET /orders/<id>`** and 15 checks: initiator = your wallet, pinned HTLC and token, exact amount, your confirmed destination, ≥ 98.5 % out, same secret hash on both sides, source timelock ≤ 86,400 Starknet blocks, Bitcoin timelock ≥ 12, per-sweep cap, not started, still open. Any failure: nothing to sign.
4. Calls rebuilt from the record: `[token.approve(HTLC, exact amount), HTLC.initiate(redeemer, timelock, amount, secret_hash)]`, then checked again just before the wallet. Garden's own `approval_transaction` (unlimited) and `initiate_transaction` are never used; nor is `initiate_with_signature`. If any allowance to the HTLC is left, the page refuses to sweep and offers `approve(HTLC, 0)` first.
5. **Refund watcher**: the HTLC's own `order_id` comes from the `Initiated` event of your initiate transaction; `get_order` tells locked / refundable / closed. The HTLC counts its timelock in **blocks** (`initiated_at` is a block number), so a refund opens after `initiated_at + timelock` (43,200 blocks ≈ 20 h on Sepolia). Then a one-click `refund(order_id)`.

States: Garden "no quotes" / "insufficient liquidity" = sweep disabled with the reason (normal, can last hours); 401/403 = "Garden now requires an App ID" (Settings); network or CORS failure = "cannot verify the order independently", sweep disabled.

**Testnet stand-in.** On 2026-12-09 Garden testnet had no strkBTC liquidity (`bitcoin_testnet:btc → starknet_sepolia:strkbtc` answered `insufficient liquidity` at every size), so the Sepolia build sweeps `starknet_sepolia:wbtc`, which goes through an HTLC of the **same class** (`0x93efcd75…e05f`). It is pinned in source (`SEPOLIA_SWEEP_ALTERNATIVES` in `src/lib/config.ts`) and selected by `VITE_SWEEP_ASSET_SN_SEPOLIA` in `.env`; mainnet always sweeps strkBTC from the protocol package.

**Live harness** (`tools/e2e/sweep.e2e.ts`, not part of `npm test`): runs the page's own `garden.ts` / `htlc.ts` against Garden testnet and Sepolia and writes the verified calls as an `sncast multicall` file, so a CLI account can stand in for a browser wallet.

## Not in this phase

Auto-sweep (worker-initiated) is not specified (ARCHITECTURE.md §5.2, decision 3). The draft preview shows the registry's own oracle floor (`quote_min_out`); AVNU's quote API is not called on Sepolia (no liquidity there).
