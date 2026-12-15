/**
 * Talking to workers over Nostr (starknet-worker-protocol client, v2 envelopes only). Everything a
 * worker says is a HINT: plans, balances and history come from the chain (§3.3 "the chain is the
 * truth"). Worker text is rendered as text, never as HTML.
 */
import { createNostrClient, toPubkeyHex, type NostrClient } from 'starknet-worker-protocol/nostr'
import { REFILL_KINDS } from 'starknet-worker-protocol/kinds'
import { ProtocolError, type ErrorCode } from 'starknet-worker-protocol/errors'
import type { InfoResult, JobReceiptsResult, JobStatusResult } from 'starknet-worker-protocol/methods'
import type { SelectedStatus } from 'starknet-worker-protocol/status'
import { bytesToHex, hexToBytes } from 'nostr-tools/utils'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import * as nip19 from 'nostr-tools/nip19'
import { DEFAULT_WORKER } from './config'
import { DEFAULT_RELAYS } from './relays'
import { loadNostrKeyHex, saveNostrKeyHex, type CustomWorker, type Settings } from './storage'

export type { InfoResult, JobStatusResult, SelectedStatus, JobReceiptsResult }

export interface WorkerRef {
  npub: string
  relays: string[]
  label: string
  /** Executor address: bundle-pinned for the default worker; for custom workers what the user typed. */
  executorAddress: string | null
  pinned: boolean
}

/** The pinned default worker first (if this build has one), then the user's custom workers (always labelled custom). */
export function workerList(settings: Settings): WorkerRef[] {
  const out: WorkerRef[] = []
  if (DEFAULT_WORKER.npub) {
    out.push({ npub: DEFAULT_WORKER.npub, relays: settings.relays.length ? settings.relays : DEFAULT_RELAYS, label: 'K1 worker (pinned)', executorAddress: DEFAULT_WORKER.executorAddress, pinned: true })
  }
  for (const w of settings.customWorkers) {
    if (out.some((x) => x.npub === w.npub)) continue // already the build's default
    out.push({ npub: w.npub, relays: w.relays.length ? w.relays : settings.relays, label: `${w.label} (custom)`, executorAddress: w.executorAddress, pinned: false })
  }
  return out
}

// ------------------------------------------------------------------ device key (transport only; grants nothing)

let keyPromise: Promise<Uint8Array> | undefined
let memoryKey: Uint8Array | undefined

export function deviceKey(): Promise<Uint8Array> {
  keyPromise ??= (async () => {
    try {
      const hex = await loadNostrKeyHex()
      if (hex) return hexToBytes(hex)
      const sk = generateSecretKey()
      await saveNostrKeyHex(bytesToHex(sk))
      return sk
    } catch {
      memoryKey ??= generateSecretKey() // storage blocked: a per-tab key
      return memoryKey
    }
  })()
  return keyPromise
}

export async function deviceNpub(): Promise<string> {
  return nip19.npubEncode(getPublicKey(await deviceKey()))
}

export async function regenerateDeviceKey(): Promise<string> {
  const sk = generateSecretKey()
  try {
    await saveNostrKeyHex(bytesToHex(sk))
  } catch {
    memoryKey = sk
  }
  keyPromise = Promise.resolve(sk)
  resetClient()
  return nip19.npubEncode(getPublicKey(sk))
}

// ------------------------------------------------------------------ client

let client: NostrClient | undefined
export function getClient(): NostrClient {
  client ??= createNostrClient({ secretKey: deviceKey, defaultVersion: 2 })
  return client
}
function resetClient(): void {
  client?.close()
  client = undefined
}

export const REQUEST_TIMEOUT_MS = 12_000

export function request<T>(w: WorkerRef, method: string, params: unknown, onDeferred?: () => void): Promise<T> {
  return getClient().request<T>({ relays: w.relays, peerNpub: w.npub, method, params, kinds: REFILL_KINDS, version: 2, timeoutMs: REQUEST_TIMEOUT_MS, onDeferred })
}

export const askInfo = (w: WorkerRef) => request<InfoResult>(w, 'info', {})
export const askJobStatus = (w: WorkerRef, registry: string, planId: bigint) =>
  request<JobStatusResult>(w, 'job.status', { kind: 'dca', registry, jobId: '0x' + planId.toString(16) })
export const askJobWatch = (w: WorkerRef, registry: string, planId: bigint) =>
  request<{ accepted: boolean; nextAt: number | null }>(w, 'job.watch', { kind: 'dca', registry, jobId: '0x' + planId.toString(16) })
export const askJobReceipts = (w: WorkerRef, registry: string, planId: bigint) =>
  request<JobReceiptsResult>(w, 'job.receipts', { kind: 'dca', registry, jobId: '0x' + planId.toString(16), limit: 50 })

export function subscribeStatus(w: WorkerRef, onStatus: (s: SelectedStatus) => void): { close(): void } {
  return getClient().subscribeStatus({ relays: w.relays, worker: w.npub, onStatus })
}

export function isValidNpub(s: string): boolean {
  try {
    toPubkeyHex(s)
    return s.trim().startsWith('npub1')
  } catch {
    return false
  }
}

export type CustomWorkerInput = CustomWorker

// ------------------------------------------------------------------ errors -> words (DCA-UX §2.2)

export type AskState =
  | { kind: 'idle' }
  | { kind: 'asking'; since: number }
  | { kind: 'answered'; at: number }
  | { kind: 'no_answer'; at: number }
  | { kind: 'error'; code: ErrorCode | 'unknown'; message: string }

/** A timeout is "no answer yet", never "offline" (WVA state 4). */
export function classifyError(e: unknown): AskState {
  if (e instanceof ProtocolError) return { kind: 'error', code: e.code, message: e.message }
  const m = e instanceof Error ? e.message : String(e)
  if (/timeout|timed out|no answer|no reply/i.test(m)) return { kind: 'no_answer', at: Date.now() }
  return { kind: 'error', code: 'unknown', message: m }
}

const LEADS: Partial<Record<ErrorCode, string>> = {
  not_ready: 'Not due yet.',
  not_authorized_onchain: 'The worker cannot find this plan on the chain. If you just created it, wait for the transaction to be accepted.',
  would_revert: 'This buy would fail if sent, so nothing was spent. Most often: allowance or USDC balance too low.',
  gas_budget: 'The worker has spent its gas budget for now. Anyone can run execute; another worker may pick it up.',
  registry_not_allowed: 'This worker does not serve this registry address.',
  oracle_stale: 'The BTC/USD price feed is too old or has too few sources. The contract refuses to buy on a stale price. This clears by itself.',
  quote_unavailable: 'No quotes available right now.',
  fee_too_low: 'This worker wants a higher fee than this plan allows.',
  not_allowed_executor: 'This plan names a different executor, so this worker cannot run it.',
  rate_limited: 'Too many requests from this browser; wait a minute.',
}
export function errorLead(code: ErrorCode | 'unknown'): string {
  return (code !== 'unknown' && LEADS[code]) || `The worker rejected the request (${code}).`
}
