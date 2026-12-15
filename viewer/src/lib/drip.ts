/**
 * Testnet drip: a new wallet with no STRK and no test USDC asks the K1 test worker for both
 * (`faucet.drip`, starknet-job-worker adapters/dca/faucet.js), so its first wallet prompt can be
 * the plan approval instead of a faucet visit. Testnet builds only; a mainnet build has no drip.
 *
 * The request carries only the public wallet address, over the same Nostr transport as worker
 * status (device key, grants nothing). The worker sends at most once per address.
 */
import { DEFAULT_WORKER, IS_MAINNET, REGISTRY } from './config'
import { DEFAULT_RELAYS } from './relays'
import { loadDripAsked, saveDripAsked } from './storage'
import { fullHex } from './units'
import { request, type WorkerRef } from './worker'

/** The worker that runs the drip on Sepolia: the build's default worker (lib/config.ts), never from the environment. */
export const DRIP_WORKER: WorkerRef | null = IS_MAINNET
  ? null
  : { npub: DEFAULT_WORKER.npub ?? '', relays: [...DEFAULT_RELAYS], label: 'K1 test worker', executorAddress: DEFAULT_WORKER.executorAddress, pinned: true }

/** Below this a wallet cannot pay for its first transaction (account creation included). */
export const DRIP_MIN_STRK = 10n ** 17n // 0.1 STRK

export const SEPOLIA_FAUCET = 'https://starknet-faucet.vercel.app/'

export interface DripResult {
  status: 'sent' | 'already' | 'not_needed'
  txHash?: string
}

/** True when a connected testnet wallet has no test USDC (the worker tops up STRK only if it is low). */
export const needsDrip = (b: { usdc: bigint; strk: bigint } | undefined): boolean => !!DRIP_WORKER && !!b && b.usdc === 0n

/** Asked before from this browser (the worker remembers too; this only avoids asking on every visit). */
/** Keyed by registry too: a redeployed test registry (new test tokens) is a new drip. */
const markKey = (address: string) => `${REGISTRY ?? ''}:${fullHex(address)}`
export const dripAsked = (address: string): boolean => loadDripAsked(markKey(address))

export async function askDrip(address: string): Promise<DripResult> {
  if (!DRIP_WORKER) throw new Error('no testnet drip on this network')
  const r = await request<DripResult>(DRIP_WORKER, 'faucet.drip', { address: fullHex(address) })
  saveDripAsked(markKey(address), String(r?.status ?? ''))
  return r
}

/** The Sepolia v2 test tokens (contracts/src/mocks/test_token.cairo), for "show in wallet". */
export const TEST_TOKEN_META = {
  in: { symbol: 'mUSDC', decimals: 6, name: 'Mock USDC (testnet)' },
  out: { symbol: 'mstrkBTC', decimals: 8, name: 'Mock strkBTC (testnet)' },
} as const
