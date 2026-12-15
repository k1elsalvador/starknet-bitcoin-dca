/**
 * Trust-relevant configuration: bundle-pinned, NEVER read from storage (ARCHITECTURE.md §6.1, H5).
 * Chain constants come from starknet-worker-protocol; the testnet build may override the registry
 * and RPC list through committed VITE_*_SN_SEPOLIA values (.env). Mainnet overrides fail the build (N4).
 */
import { getChainConstants, isChainId, resolveChainConstants, type ChainConstants, type StarknetChainId } from 'starknet-worker-protocol/constants'
import pkg from '../../package.json'

const envChain = import.meta.env.VITE_CHAIN || 'SN_SEPOLIA'
if (!isChainId(envChain)) throw new Error(`bad VITE_CHAIN ${envChain}`)

export const CHAIN_ID: StarknetChainId = envChain
export const IS_MAINNET = CHAIN_ID === 'SN_MAIN'
export const CONSTANTS: ChainConstants = resolveChainConstants(CHAIN_ID, import.meta.env as Record<string, string>)
/** What the protocol package itself pins (null = not pinned yet), for the integrity line. */
export const PACKAGE_REGISTRY: string | null = getChainConstants(CHAIN_ID).dcaRegistry
export const REGISTRY: string | null = CONSTANTS.dcaRegistry
export const RPC_URLS: readonly string[] = CONSTANTS.rpcUrls
export const CHAIN_NAME = IS_MAINNET ? 'Starknet mainnet' : 'Starknet Sepolia'
export const EXPLORER = IS_MAINNET ? 'https://voyager.online' : 'https://sepolia.voyager.online'
export const txUrl = (h: string): string => `${EXPLORER}/tx/${h}`
export const contractUrl = (a: string): string => `${EXPLORER}/contract/${a}`

/**
 * Pinned default worker: npub for status and requests, executor address for plans. Mainnet: from
 * starknet-worker-protocol (null until K1 publishes it, Phase 6b). Sepolia: the K1 test worker,
 * pinned in this source (the package pins none for Sepolia); it also runs the testnet drip (lib/drip.ts).
 */
const SEPOLIA_TEST_WORKER = { npub: 'npub10f086352mwy652yr9azgwvfjhk65qafdhhdf8pm6yr49270z2prqgcvyqp', executorAddress: '0x000c67fb43829ae098baa12e718487e84e504d6369b802c881d78e35ce1d0bb4' }
export const DEFAULT_WORKER: { npub: string | null; executorAddress: string | null } =
  IS_MAINNET || CONSTANTS.defaultWorker.npub ? CONSTANTS.defaultWorker : SEPOLIA_TEST_WORKER

/**
 * First block worth scanning for a registry's events (it cannot have events before its deployment).
 * Committed source, keyed by address; unknown registries are scanned from block 0.
 */
const DEPLOY_BLOCKS: Record<string, number> = {
  '0x5eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f': 19_400_000,
  '0x7b7430274ef05b9e3eb0707cea7f3d097b576e4a9faa51a1466dbac690081d2': 19_690_000,
}
export const fromBlockFor = (registry: string): number => DEPLOY_BLOCKS['0x' + BigInt(registry).toString(16)] ?? 0

/** Viewer policy defaults (decided by the user; ARCHITECTURE.md §4.3, handoff "Pinned facts"). */
export const POLICY = {
  minBuyUsdc: 20_000_000n, // viewer minimum; the contract's dust guard is 1 USDC
  contractMinAmountIn: 1_000_000n,
  defaultSlippageBps: 30,
  slippageRange: [10, 200] as const,
  defaultMaxWorkerFee: 50_000n, // 0.05 USDC
  maxWorkerFeeCap: 1_000_000n, // contract: max_worker_fee <= min(1 USDC, amount_in / 10)
  intervalRange: [3600, 366 * 86400] as const,
  minWindow: 300,
  firstAtGrace: 600,
  maxCount: 10_000,
  allowanceWarnAbove: 500_000_000n, // warn when the approve would exceed 500 USDC
  datesPlan: { interval: 86400, window: 21600 }, // dates-as-plans convention (DCA-UX §16.2)
  maxCallsPerTx: 12,
  avnuFeePct: 0.0013,
} as const

export const BUILD = {
  version: pkg.version,
  commit: __BUILD_COMMIT__,
  time: __BUILD_TIME__,
  repo: 'https://github.com/k1elsalvador/starknet-bitcoin-dca',
  canonicalUrl: 'https://k1elsalvador.github.io/starknet-bitcoin-dca/',
} as const

/** Storage namespace (ARCHITECTURE.md §6.1, mitigation 2). */
export const NS = 'starknet-bitcoin-dca:v1:'
export const DB_NAME = 'starknet-bitcoin-dca'

/** "Different operators": two hostnames of one provider count as one (§4.4). */
export function rpcOperator(url: string): string {
  const host = new URL(url).hostname.toLowerCase()
  return host.split('.').slice(-2).join('.')
}

// ------------------------------------------------------------------ leg 2: Bitcoin sweep (Phase 5, ARCHITECTURE.md §5.2)

export type BtcNetworkName = 'mainnet' | 'testnet4'
export const BTC_NETWORK: BtcNetworkName = IS_MAINNET ? 'mainnet' : 'testnet4'

/**
 * Testnet-only alternatives to Garden's testnet strkBTC, pinned here in source (not free-form
 * addresses from the environment). Garden's testnet solver had no strkBTC liquidity on 2026-12-09
 * (`insufficient liquidity` for bitcoin_testnet:btc → starknet_sepolia:strkbtc at any size), while
 * starknet_sepolia:wbtc works both ways and uses the SAME HTLC class (0x93efcd75…e05f). Selected with
 * VITE_SWEEP_ASSET_SN_SEPOLIA; mainnet always sweeps strkBTC from the protocol package.
 */
const SEPOLIA_SWEEP_ALTERNATIVES: Record<string, { token: string; htlc: string; symbol: string }> = {
  'starknet_sepolia:wbtc': {
    token: '0x0496bef3ed20371382fbe0ca6a5a64252c5c848f9f1f0cccf8110fc4def912d5',
    htlc: '0x017e710c280d549c3a0d16666c25bb741bfeabee1886a12edc1133ade252035f',
    symbol: 'WBTC',
  },
}

const sweepOverride = IS_MAINNET ? undefined : (import.meta.env.VITE_SWEEP_ASSET_SN_SEPOLIA as string | undefined)?.trim() || undefined
if (sweepOverride !== undefined && !SEPOLIA_SWEEP_ALTERNATIVES[sweepOverride]) throw new Error(`VITE_SWEEP_ASSET_SN_SEPOLIA: unknown asset ${sweepOverride}`)
const alt = sweepOverride ? SEPOLIA_SWEEP_ALTERNATIVES[sweepOverride] : undefined

export const SWEEP = {
  api: CONSTANTS.garden.api,
  sourceAsset: sweepOverride ?? CONSTANTS.garden.sourceAsset,
  destinationAsset: CONSTANTS.garden.destinationAsset,
  token: alt?.token ?? CONSTANTS.tokens.strkbtc.address,
  symbol: alt?.symbol ?? CONSTANTS.tokens.strkbtc.symbol,
  htlc: alt?.htlc ?? CONSTANTS.garden.htlc,
  htlcClassHash: CONSTANTS.garden.htlcClassHash,
  /** True when the testnet build sweeps a stand-in token instead of strkBTC. */
  standIn: !!alt,
  /** Starknet blocks (the HTLC counts blocks, measured 2026-12-09). */
  maxSourceTimelock: CONSTANTS.MAX_SOURCE_TIMELOCK,
  minDestinationTimelock: CONSTANTS.garden.minTimelock?.bitcoin ?? 12,
  /** At most 1.5 % lost between strkBTC sent and BTC received (Garden 30 bps + miner fee, with margin). */
  minDestinationBps: 9850,
  /** Garden's own minimum on the Bitcoin side (testnet 50,000; mainnet 10,000 on the strkBTC side). */
  minSats: IS_MAINNET ? BigInt(CONSTANTS.garden.minSats) : 50_400n,
  /** Per-sweep cap (M6): testnet = Garden's testnet max; mainnet 0.05 BTC until 6b decides otherwise. */
  sweepCap: IS_MAINNET ? 5_000_000n : 1_000_000n,
  /** Nudge to sweep from this balance (DCA-UX §6.1). */
  threshold: 50_000n,
} as const

/** mempool.space: opt-in on mainnet (privacy, L8), default on for testnet builds. */
export const MEMPOOL = {
  api: IS_MAINNET ? 'https://mempool.space/api' : 'https://mempool.space/testnet4/api',
  explorer: IS_MAINNET ? 'https://mempool.space' : 'https://mempool.space/testnet4',
  defaultOn: !IS_MAINNET,
} as const
export const btcTxUrl = (txid: string): string => `${MEMPOOL.explorer}/tx/${txid}`
export const btcAddressUrl = (a: string): string => `${MEMPOOL.explorer}/address/${a}`

/**
 * Pinned `bitcoin-nostr-bridge` per chain (kinds 3920/3921). `null` until K1 publishes the
 * production identities; the mainnet and testnet4 instances are separate (handoff/bitcoin-nostr-bridge-history.md §6–7).
 */
export const BTC_BRIDGE: { npub: string; relays: readonly string[] } | null = null
