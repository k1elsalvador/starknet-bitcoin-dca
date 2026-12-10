import { describe, expect, it } from 'vitest'
import { continuityBreaks, nextSweepIndex, openDestination } from './destination'
import { decodeHtlcOrder, findInitiated, htlcState, HTLC_EVENTS } from './htlc'
import type { BtcDestinationRecord } from './storage'

const TPUB = 'tpubDDW4J9zNWajER9qAhJWJax2fwsYH1M4Gr8QCoUQWrBUjgdgkXvCxmnJMsqQFQLDaaYgVm5TnbUogjdVmqQopTHZi2cMcqKwm4RXFpeNwfGR'
const OTHER_TPUB = 'tpubDDW4J9zNWajEPdFS8mX93XWCGAAniPLh9juLgZcgXgki4a2kHn3rprGeCQsCDSS5ACeMiMR9YB6AtB8pJwUEeTfQLVqtJLrrp8R6DKScCtX'
const rec = (value: string, type: 'xpub' | 'address' = 'xpub'): BtcDestinationRecord => ({ id: 'd', type, value, scriptType: 'p2wpkh', label: '', addedAt: 1 })

describe('gap-limit rule (H7, N14)', () => {
  it('hands out the first unused, unpending receive index', () => {
    expect(nextSweepIndex({ usedIndexes: [], pendingIndexes: [], complete: true })).toEqual({ ok: true, index: 0 })
    expect(nextSweepIndex({ usedIndexes: [0, 1, 3], pendingIndexes: [2], complete: true })).toEqual({ ok: true, index: 4 })
  })
  it('refuses an incomplete scan', () => {
    expect(nextSweepIndex({ usedIndexes: [], pendingIndexes: [], complete: false }).ok).toBe(false)
  })
  it('never more than 9 above the highest funded index', () => {
    // highest funded 0, pending 1..9: the next would be 10 = 0 + 10
    expect(nextSweepIndex({ usedIndexes: [0], pendingIndexes: [1, 2, 3, 4, 5, 6, 7, 8, 9], complete: true })).toMatchObject({ ok: false, reason: expect.stringMatching(/waiting for their Bitcoin deposit/) })
    expect(nextSweepIndex({ usedIndexes: [0], pendingIndexes: [1, 2, 3, 4, 5, 6, 7, 8], complete: true })).toEqual({ ok: true, index: 9 })
    // nothing funded yet: indexes 0..8 may be pending, the 10th is refused
    expect(nextSweepIndex({ usedIndexes: [], pendingIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8], complete: true }).ok).toBe(false)
  })
  it('never above absolute index 19, whatever the scan says', () => {
    const used = Array.from({ length: 20 }, (_, i) => i)
    expect(nextSweepIndex({ usedIndexes: used, pendingIndexes: [], complete: true })).toMatchObject({ ok: false, reason: expect.stringMatching(/above index 19/) })
    expect(nextSweepIndex({ usedIndexes: used.slice(0, 19), pendingIndexes: [], complete: true })).toEqual({ ok: true, index: 19 })
  })
})

describe('continuity (H5)', () => {
  const dest = openDestination(rec(TPUB), 'testnet4')
  it('derives index 0 for the confirmation step', () => expect(dest.first).toBe('tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3'))
  it('holds for addresses that derive from the current key at their path', () => {
    expect(continuityBreaks(dest, [{ address: 'tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3', path: '0/0' }, { address: 'tb1qnxe4umj732ztjmqn4pkdtrxqyxqvkrw5d5g4tq', path: '0/1' }])).toEqual([])
  })
  it('breaks when the saved key was replaced since a sweep', () => {
    const replaced = openDestination(rec(OTHER_TPUB), 'testnet4')
    expect(continuityBreaks(replaced, [{ address: 'tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3', path: '0/0' }])).toHaveLength(1)
  })
  it('breaks on a wrong path or a missing path', () => {
    expect(continuityBreaks(dest, [{ address: 'tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3', path: '0/1' }])).toHaveLength(1)
    expect(continuityBreaks(dest, [{ address: 'tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3' }])).toHaveLength(1)
  })
  it('static address: every sweep must have paid that address', () => {
    const s = openDestination(rec('tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3', 'address'), 'testnet4')
    expect(continuityBreaks(s, [{ address: 'tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3' }])).toEqual([])
    expect(continuityBreaks(s, [{ address: 'tb1qnxe4umj732ztjmqn4pkdtrxqyxqvkrw5d5g4tq' }])).toHaveLength(1)
  })
})

describe('HTLC refund watcher reads (M6, N6)', () => {
  // get_order of a real Sepolia WBTC-HTLC order (order id 0x5c5a5e…47b4), read 2026-12-09.
  const RAW = ['0xf9003d', '0x6873a9bbb239716b533f49ccb6775551f329263c3e13838d8f7b4788643983a', '0x255a1616ea1137ad0044aa81ad34663cde4e8da68b75a7058f5a2b16c33024d', '0xf90014', '0xa8c0', '0x186a0', '0x0', '0x3e430e5ee960c65769651621813543ce', '0x931a9261c53d027195c0c1b6c9024b5f']
  it('decodes get_order: initiated_at is a block number, timelock counts blocks', () => {
    const o = decodeHtlcOrder(RAW)
    expect(o.initiatedAt).toBe(16_318_484n) // = the initiate transaction's block
    expect(o.timelock).toBe(43_200n)
    expect(o.amount).toBe(100_000n)
    expect(o.secretHash).toBe('3e430e5ee960c65769651621813543ce931a9261c53d027195c0c1b6c9024b5f')
    expect(htlcState(o, 19_000_000)).toEqual({ kind: 'closed', at: 16_318_525n })
  })
  it('locked until initiated_at + timelock, refundable strictly after', () => {
    const open = { ...decodeHtlcOrder(RAW), fulfilledAt: 0n }
    const first = 16_318_484 + 43_200 + 1
    expect(htlcState(open, first - 2)).toEqual({ kind: 'locked', refundableAt: BigInt(first), blocksLeft: 1n })
    expect(htlcState(open, first - 1)).toEqual({ kind: 'refundable' })
    expect(htlcState({ ...open, initiatedAt: 0n, amount: 0n }, first)).toEqual({ kind: 'missing' })
  })
  it('finds the HTLC order id in our initiate receipt, only from the pinned HTLC', () => {
    const htlc = '0x17e710c280d549c3a0d16666c25bb741bfeabee1886a12edc1133ade252035f'
    const ev = { from_address: htlc, keys: [HTLC_EVENTS.Initiated, '0x5c5a5eba92e53dbf52e6c87920245fc5a3644a11f761baa0617b5d3c82047b4'], data: ['0x3e430e5ee960c65769651621813543ce', '0x931a9261c53d027195c0c1b6c9024b5f', '0x186a0', '0x0'] }
    const receipt = { transaction_hash: '0x1', events: [{ ...ev, from_address: '0x999' }, ev] }
    expect(findInitiated(receipt, htlc)).toEqual({ htlcOrderId: '0x05c5a5eba92e53dbf52e6c87920245fc5a3644a11f761baa0617b5d3c82047b4', secretHash: '3e430e5ee960c65769651621813543ce931a9261c53d027195c0c1b6c9024b5f', amount: 100_000n })
    expect(findInitiated({ transaction_hash: '0x1', events: [{ ...ev, from_address: '0x999' }] }, htlc)).toBeUndefined()
  })
})
