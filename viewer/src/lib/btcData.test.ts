import { describe, expect, it } from 'vitest'
import { BridgeSource, MempoolSource, sortTxs } from './btcData'
import { openDestination } from './destination'

const TPUB = 'tpubDDW4J9zNWajEPdFS8mX93XWCGAAniPLh9juLgZcgXgki4a2kHn3rprGeCQsCDSS5ACeMiMR9YB6AtB8pJwUEeTfQLVqtJLrrp8R6DKScCtX'
const A0 = 'tb1q37xz08e329vt5hnhjy3u9v2lcjvhgqxpyw442h'
const A1 = 'tb1qzvusc9zp7qtx4rk4f6h6ehls5yt76x740rqyck'
const dest = openDestination({ id: 'x', type: 'xpub', value: TPUB, scriptType: 'p2wpkh', label: '', addedAt: 0 }, 'testnet4')
const T1 = 'dd'.repeat(32)
const T2 = 'a5'.repeat(32)
const T3 = 'b1'.repeat(32)

// The real history of the funding account on 2026-12-09 (500,000 in; 300,000 to Garden; 150,000 to Garden), as Esplora shapes it.
const esplora: Record<string, unknown> = {
  [`/address/${A0}`]: { chain_stats: { funded_txo_sum: 500000, spent_txo_sum: 500000, tx_count: 2 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } },
  [`/address/${A1}`]: { chain_stats: { funded_txo_sum: 199718, spent_txo_sum: 0, tx_count: 1 }, mempool_stats: { funded_txo_sum: 49506, spent_txo_sum: 199718, tx_count: 1 } },
  [`/address/${A0}/txs`]: [
    { txid: T2, status: { confirmed: true, block_height: 165737, block_time: 1796862450 }, vin: [{ prevout: { scriptpubkey_address: A0, value: 500000 } }], vout: [{ scriptpubkey_address: 'tb1pgarden', value: 300000 }, { scriptpubkey_address: A1, value: 199718 }] },
    { txid: T1, status: { confirmed: true, block_height: 165723, block_time: 1796850000 }, vin: [{ prevout: { scriptpubkey_address: 'tb1qsender', value: 600000 } }], vout: [{ scriptpubkey_address: A0, value: 500000 }] },
  ],
  [`/address/${A1}/txs`]: [
    { txid: T3, status: { confirmed: false }, vin: [{ prevout: { scriptpubkey_address: A1, value: 199718 } }], vout: [{ scriptpubkey_address: 'tb1pgarden2', value: 150000 }, { scriptpubkey_address: A1, value: 49506 }] },
    { txid: T2, status: { confirmed: true, block_height: 165737, block_time: 1796862450 }, vin: [{ prevout: { scriptpubkey_address: A0, value: 500000 } }], vout: [{ scriptpubkey_address: 'tb1pgarden', value: 300000 }, { scriptpubkey_address: A1, value: 199718 }] },
  ],
}
const empty = { chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 } }

describe('mempool.space source', () => {
  it('scans to the gap limit, dedupes txs and computes wallet-level amounts', async () => {
    let calls = 0
    let flaky = 2
    const f = async (u: string) => {
      calls++
      const path = u.replace('https://m.example/api', '')
      if (flaky-- > 0) return new Response('rate limited', { status: 429 }) // retried, not fatal
      return new Response(JSON.stringify(esplora[path] ?? empty), { status: 200 })
    }
    const s = await new MempoolSource('https://m.example/api', f, 20, 60, 0).scan(dest)
    expect(s.complete).toBe(true)
    expect(s.usedExternal).toEqual([0, 1])
    expect(s.confirmed).toBe(199_718n)
    expect(s.unconfirmed).toBe(49_506n - 199_718n)
    expect(s.txs.map((t) => t.txid)).toEqual([T3, T2, T1]) // unconfirmed first, then by height
    const t2 = s.txs[1]
    expect([t2.received, t2.sent]).toEqual([199_718n, 500_000n])
    expect(t2.outputs).toEqual([{ address: A1, path: '0/1', value: 199_718n }])
    expect(calls).toBeGreaterThan(20)
  }, 30_000)
  it('reports an incomplete scan at the safety cap', async () => {
    const all = async (u: string) => new Response(JSON.stringify(u.endsWith('/txs') ? [] : { ...empty, chain_stats: { ...empty.chain_stats, tx_count: 1 } }), { status: 200 })
    const s = await new MempoolSource('https://m.example/api', all, 20, 12, 0).scan(dest)
    expect(s.complete).toBe(false)
  })
})

describe('bitcoin-nostr-bridge source (shapes from handoff/bitcoin-nostr-bridge-history.md)', () => {
  it('pages chain.xpub.txs and takes used indexes and balance from the bridge', async () => {
    const seen: [string, Record<string, unknown>][] = []
    const req = async <T,>(method: string, params: unknown): Promise<T> => {
      seen.push([method, params as Record<string, unknown>])
      const p = params as { before?: string }
      if (method === 'chain.xpub.txs' && !p.before) return { complete: true, used: { external: { highestUsedIndex: 1, usedIndexes: [0, 1] }, change: { highestUsedIndex: null, usedIndexes: [] } }, addressesScanned: 52, txs: [{ txid: T2, confirmed: true, height: 165737, time: 1796862450, received: 199718, sent: 500000, outputs: [{ address: A1, path: '0/1', value: 199718 }] }], txCount: 2, historyComplete: false, nextBefore: '165737:a5' } as T
      if (method === 'chain.xpub.txs') return { complete: true, used: { external: { highestUsedIndex: 1, usedIndexes: [0, 1] }, change: { highestUsedIndex: null, usedIndexes: [] } }, txs: [{ txid: T1, confirmed: true, height: 165723, time: 1796850000, received: 500000, sent: 0, outputs: [{ address: A0, path: '0/0', value: 500000 }] }], txCount: 2, historyComplete: true, nextBefore: null } as T
      if (method === 'chain.xpub.balance') return { complete: true, chain_stats: { funded_txo_sum: 699718, spent_txo_sum: 500000 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } } as T
      throw new Error('unexpected ' + method)
    }
    const s = await new BridgeSource({ npub: 'npub1x', relays: [] }, req).scan(dest)
    expect(seen.map((x) => x[0])).toEqual(['chain.xpub.txs', 'chain.xpub.txs', 'chain.xpub.balance'])
    expect(seen[0][1]).toMatchObject({ xpub: TPUB, scriptType: 'p2wpkh' })
    expect(seen[1][1]).toMatchObject({ before: '165737:a5' })
    expect(s).toMatchObject({ source: 'bridge', complete: true, usedExternal: [0, 1], confirmed: 199_718n, historyComplete: true })
    expect(s.txs.map((t) => t.txid)).toEqual([T2, T1])
  })
  it('an incomplete bridge scan is incomplete here too', async () => {
    const req = async <T,>(method: string): Promise<T> => (method === 'chain.xpub.txs'
      ? { complete: false, used: { external: { usedIndexes: [] }, change: { usedIndexes: [] } }, txs: [], nextBefore: null }
      : { chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } }) as T
    expect((await new BridgeSource({ npub: 'n', relays: [] }, req).scan(dest)).complete).toBe(false)
  })
  it('refuses malformed amounts', async () => {
    const req = async <T,>(method: string): Promise<T> => (method === 'chain.xpub.txs'
      ? { complete: true, used: { external: { usedIndexes: [] }, change: { usedIndexes: [] } }, txs: [{ txid: T1, confirmed: true, height: 1, time: 1, received: -5, sent: 0, outputs: [] }], nextBefore: null }
      : { chain_stats: { funded_txo_sum: 0, spent_txo_sum: 0 }, mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 } }) as T
    await expect(new BridgeSource({ npub: 'n', relays: [] }, req).scan(dest)).rejects.toThrow(/bad amount/)
  })
})

it('sortTxs: unconfirmed first, then height descending', () => {
  const t = (txid: string, h: number | null) => ({ txid, confirmed: h !== null, height: h, time: null, received: 0n, sent: 0n, outputs: [] })
  expect(sortTxs([t('b', 5), t('a', null), t('c', 9)]).map((x) => x.txid)).toEqual(['a', 'c', 'b'])
})
