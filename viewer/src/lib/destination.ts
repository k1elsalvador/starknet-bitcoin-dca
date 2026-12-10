/**
 * Destination rules (ARCHITECTURE.md §6.2, H5, H7, N14).
 *
 * - "First unused" receive index is recomputed from a fresh wallet scan before every sweep; it is
 *   never persisted.
 * - Never more than 9 above the highest funded index, and never above index 0 + 19, so every payout
 *   stays inside a 20-address gap limit that any wallet scans.
 * - Refuse on an incomplete scan.
 * - Continuity: every address a past sweep paid (or was meant to pay), and every funded address the
 *   scan reports, must derive from the CURRENT saved destination at its recorded path. Otherwise the
 *   saved destination was replaced (or tampered with) since, and the sweep is refused.
 */
import { deriveAddress, parseBtcAddress, parseXpub, type BtcNetwork, type ParsedXpub } from './btc'
import type { BtcDestinationRecord } from './storage'

export const GAP_RULES = { maxAboveHighestFunded: 9, absoluteMaxIndex: 19 } as const

export interface IndexInput {
  /** Receive-chain indexes with any history, from the scan. */
  usedIndexes: number[]
  /** Receive indexes already handed to sweeps that have not been seen paid yet. */
  pendingIndexes: number[]
  complete: boolean
}

export type IndexDecision = { ok: true; index: number } | { ok: false; reason: string }

export function nextSweepIndex(x: IndexInput): IndexDecision {
  if (!x.complete) return { ok: false, reason: 'The wallet scan was incomplete, so the first unused address is not certain. Try again later.' }
  const taken = new Set([...x.usedIndexes, ...x.pendingIndexes])
  const highestFunded = x.usedIndexes.length ? Math.max(...x.usedIndexes) : -1
  let i = 0
  while (taken.has(i)) i++
  if (i > highestFunded + GAP_RULES.maxAboveHighestFunded) {
    return { ok: false, reason: `Too many transfers are still waiting for their Bitcoin deposit (the next address would be index ${i}, more than ${GAP_RULES.maxAboveHighestFunded} above the highest funded index ${Math.max(highestFunded, 0)}). Wait for a deposit to arrive.` }
  }
  if (i > GAP_RULES.absoluteMaxIndex) return { ok: false, reason: `The next address would be index ${i}, above index ${GAP_RULES.absoluteMaxIndex}; your wallet might not scan that far. Use a fresh account or a static address.` }
  return { ok: true, index: i }
}

export interface PathedAddress {
  address: string
  /** `chain/index`, e.g. "0/3"; absent for a static-address destination. */
  path?: string
}

export interface Destination {
  record: BtcDestinationRecord
  xpub?: ParsedXpub
  /** Receive address at index `i` (xpub), or the static address for every `i`. */
  addressAt: (i: number) => string
  /** Receive index 0 (xpub) or the static address: what the user confirmed against their wallet. */
  first: string
}

export function openDestination(record: BtcDestinationRecord, network: BtcNetwork): Destination {
  if (record.type === 'address') {
    const a = parseBtcAddress(record.value, network).address
    return { record, addressAt: () => a, first: a }
  }
  const xpub = parseXpub(record.value, network, record.scriptType)
  const addressAt = (i: number) => deriveAddress(xpub, record.scriptType, 0, i)
  return { record, xpub, addressAt, first: addressAt(0) }
}

/** Addresses that do not derive from `dest` at their recorded path (empty = continuity holds). */
export function continuityBreaks(dest: Destination, seen: PathedAddress[]): PathedAddress[] {
  return seen.filter((s) => {
    if (dest.record.type === 'address') return s.address !== dest.first
    const m = /^([01])\/(\d+)$/.exec(s.path ?? '')
    if (!m) return true
    const chain = Number(m[1]) as 0 | 1
    const index = Number(m[2])
    if (index >= 2 ** 31) return true
    return deriveAddress(dest.xpub!, dest.record.scriptType, chain, index) !== s.address
  })
}
