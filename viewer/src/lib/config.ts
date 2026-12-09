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

/** Pinned default worker (null until K1 publishes it, Phase 6b): npub for 39930/requests, executor address for plans. */
export const DEFAULT_WORKER = CONSTANTS.defaultWorker as { npub: string | null; executorAddress: string | null }

/**
 * First block worth scanning for a registry's events (it cannot have events before its deployment).
 * Committed source, keyed by address; unknown registries are scanned from block 0.
 */
const DEPLOY_BLOCKS: Record<string, number> = {
  '0x5eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f': 19_400_000,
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
