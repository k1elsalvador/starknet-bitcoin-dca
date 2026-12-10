/**
 * Garden Starknet HTLC reads for the refund watcher (ARCHITECTURE.md §5.2, M6, N6).
 *
 * Facts from the class (hash 0x93efcd75…e05f, same on mainnet and Sepolia), read 2026-12-09:
 *   event Initiated { #[key] order_id: felt252, secret_hash: [u128; 2], amount: u256 }
 *   get_order(order_id) -> Order { fulfilled_at: u128, initiator, redeemer, initiated_at: u128, timelock: u128, amount: u256, secret_hash: [u128; 2] }
 *   refund(order_id) by anyone after the timelock; the tokens go back to `initiator`.
 * `initiated_at` is the initiate transaction's BLOCK NUMBER (checked on a real Sepolia order), so
 * `timelock` counts Starknet blocks (N2). The HTLC's `order_id` is its own felt, read from the
 * Initiated event of our initiate transaction; it is not Garden's 256-bit order id (N6).
 */
import { hash } from 'starknet'
import type { Chain, RpcReceipt } from './chain'
import { u256Of } from './chain'
import { fullHex, sameAddress } from './units'

export const HTLC_EVENTS = {
  Initiated: hash.getSelectorFromName('Initiated'),
  Redeemed: hash.getSelectorFromName('Redeemed'),
  Refunded: hash.getSelectorFromName('Refunded'),
} as const

export interface InitiatedEvent {
  htlcOrderId: string
  secretHash: string
  amount: bigint
}

/** The Initiated event emitted by `htlc` in a receipt, or undefined. */
export function findInitiated(receipt: RpcReceipt, htlc: string): InitiatedEvent | undefined {
  for (const e of receipt.events ?? []) {
    if (!sameAddress(e.from_address, htlc) || e.keys.length < 2 || BigInt(e.keys[0]) !== BigInt(HTLC_EVENTS.Initiated) || e.data.length < 4) continue
    const hi = BigInt(e.data[0]).toString(16).padStart(32, '0')
    const lo = BigInt(e.data[1]).toString(16).padStart(32, '0')
    return { htlcOrderId: fullHex(e.keys[1]), secretHash: hi + lo, amount: u256Of(e.data.slice(2, 4)) }
  }
  return undefined
}

export interface HtlcOrder {
  fulfilledAt: bigint
  initiator: string
  redeemer: string
  initiatedAt: bigint
  timelock: bigint
  amount: bigint
  secretHash: string
}

export function decodeHtlcOrder(r: string[]): HtlcOrder {
  if (r.length < 9) throw new Error('get_order: short answer')
  return {
    fulfilledAt: BigInt(r[0]),
    initiator: fullHex(r[1]),
    redeemer: fullHex(r[2]),
    initiatedAt: BigInt(r[3]),
    timelock: BigInt(r[4]),
    amount: u256Of(r.slice(5, 7)),
    secretHash: BigInt(r[7]).toString(16).padStart(32, '0') + BigInt(r[8]).toString(16).padStart(32, '0'),
  }
}

export async function readHtlcOrder(c: Chain, htlc: string, htlcOrderId: string): Promise<HtlcOrder> {
  return decodeHtlcOrder(await c.call(htlc, 'get_order', [htlcOrderId]))
}

export type HtlcState =
  /** Locked; Garden may still redeem it. `refundableAt` is the first block in which refund succeeds. */
  | { kind: 'locked'; refundableAt: bigint; blocksLeft: bigint }
  | { kind: 'refundable' }
  /** Closed: redeemed by Garden (BTC should have been paid) or refunded. Tell them apart with `closedBy`. */
  | { kind: 'closed'; at: bigint }
  | { kind: 'missing' }

/**
 * Refund is allowed once `initiated_at + timelock < block_number` (strict; the first block that
 * qualifies is `initiated_at + timelock + 1`). Pending-block inclusion is one block ahead of the
 * head, so "refundable" here means "a refund sent now will be included in a qualifying block".
 */
export function htlcState(o: HtlcOrder, head: number): HtlcState {
  if (o.initiatedAt === 0n && o.amount === 0n) return { kind: 'missing' }
  if (o.fulfilledAt !== 0n) return { kind: 'closed', at: o.fulfilledAt }
  const refundableAt = o.initiatedAt + o.timelock + 1n
  const next = BigInt(head) + 1n
  return next >= refundableAt ? { kind: 'refundable' } : { kind: 'locked', refundableAt, blocksLeft: refundableAt - next }
}

/** Which event closed an HTLC order (Redeemed = Garden took the strkBTC; Refunded = it came back). */
export async function closedBy(c: Chain, htlc: string, htlcOrderId: string, fromBlock: number): Promise<{ kind: 'redeemed' | 'refunded'; txHash: string } | undefined> {
  const id = fullHex(htlcOrderId)
  for (const kind of ['refunded', 'redeemed'] as const) {
    const sel = kind === 'refunded' ? HTLC_EVENTS.Refunded : HTLC_EVENTS.Redeemed
    const ev = await c.events(htlc, [[sel], [id]], fromBlock, 5)
    if (ev.length) return { kind, txHash: ev[0].transaction_hash }
  }
  return undefined
}
