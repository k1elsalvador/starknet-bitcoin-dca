/**
 * Section (c) data: balance, deposits and used receive indexes of the user's Bitcoin destination
 * (ARCHITECTURE.md §7). Two interchangeable sources, both "reported by" a third party and labelled
 * as such; nothing is signed on the strength of either alone:
 *
 *  - the pinned `bitcoin-nostr-bridge` (kinds 3920/3921): `chain.xpub.txs`, `chain.xpub.balance`,
 *    `chain.address.txs`, `chain.address.stats` (handoff/bitcoin-nostr-bridge-history.md);
 *  - mempool.space's public API (opt-in on mainnet for privacy, on by default on testnet builds).
 */
import { BRIDGE_KINDS } from 'starknet-worker-protocol/kinds'
import { deriveAddress, pathOf, type ScriptType } from './btc'
import type { Destination } from './destination'
import { getClient } from './worker'

export interface WalletTx {
  txid: string
  confirmed: boolean
  height: number | null
  /** Block time (unix s), null while unconfirmed. */
  time: number | null
  /** Sats paid to any address of the destination in this tx. */
  received: bigint
  /** Sats spent from the destination's addresses; null if the source could not tell. */
  sent: bigint | null
  /** Outputs paying the destination, with their `chain/index` path for an xpub. */
  outputs: { address: string; path?: string; value: bigint }[]
}

export interface WalletScan {
  source: 'bridge' | 'mempool'
  /** False if the scan stopped at a safety cap before reaching the gap limit (refuse to sweep). */
  complete: boolean
  usedExternal: number[]
  usedChange: number[]
  confirmed: bigint
  unconfirmed: bigint
  txs: WalletTx[]
  /** False if some address had more history than was fetched (older rows missing). */
  historyComplete: boolean
  addressesScanned: number
  at: number
}

export interface BtcSource {
  readonly label: string
  scan(dest: Destination): Promise<WalletScan>
}

// ------------------------------------------------------------------ helpers

const parsePath = (p: string | undefined): { chain: 0 | 1; index: number } | undefined => {
  const m = /^([01])\/(\d+)$/.exec(p ?? '')
  return m ? { chain: Number(m[1]) as 0 | 1, index: Number(m[2]) } : undefined
}

export const satsOf = (v: unknown): bigint => {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  if (typeof v === 'string' && /^\d{1,16}$/.test(v)) return BigInt(v)
  throw new Error('bad amount from the Bitcoin data source')
}

/** Newest first: unconfirmed, then by height descending, ties by txid. */
export function sortTxs(t: WalletTx[]): WalletTx[] {
  return [...t].sort((a, b) => {
    if (a.confirmed !== b.confirmed) return a.confirmed ? 1 : -1
    if ((b.height ?? 0) !== (a.height ?? 0)) return (b.height ?? 0) - (a.height ?? 0)
    return a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0
  })
}

const isTxid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

// ------------------------------------------------------------------ mempool.space

interface EsploraTx {
  txid: string
  status: { confirmed: boolean; block_height?: number; block_time?: number }
  vin: { prevout?: { scriptpubkey_address?: string; value: number } | null }[]
  vout: { scriptpubkey_address?: string; value: number }[]
}
interface EsploraStats {
  chain_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number }
  mempool_stats: { funded_txo_sum: number; spent_txo_sum: number; tx_count: number }
}

export class MempoolSource implements BtcSource {
  readonly label: string
  constructor(readonly api: string, private readonly fetchImpl: (u: string, i?: RequestInit) => Promise<Response> = (u, i) => fetch(u, i), readonly gapLimit = 20, readonly maxAddresses = 60, readonly paceMs = 250) {
    this.label = `mempool.space (${new URL(api).pathname.includes('testnet4') ? 'testnet4' : 'mainnet'})`
  }

  /**
   * mempool.space rate-limits bursts, and its 429 answers carry no CORS header, so a browser sees
   * them as network failures. Requests are therefore paced (one at a time, `paceMs` apart) and
   * retried with backoff; a 4xx other than 429 is not retried.
   */
  private last = 0
  private async get<T>(path: string): Promise<T> {
    let lastErr: unknown
    for (let attempt = 0; attempt < 5; attempt++) {
      const wait = Math.max(0, this.last + this.paceMs - Date.now()) + (attempt ? 600 * 2 ** (attempt - 1) : 0)
      if (wait) await new Promise((r) => setTimeout(r, wait))
      this.last = Date.now()
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 15_000)
      try {
        const r = await this.fetchImpl(this.api + path, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal })
        if (r.ok) return (await r.json()) as T
        lastErr = new Error(`mempool.space HTTP ${r.status}`)
        if (r.status !== 429 && r.status < 500) break
      } catch (e) {
        lastErr = e
      } finally {
        clearTimeout(t)
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  }

  async scan(dest: Destination): Promise<WalletScan> {
    type Addr = { address: string; path?: string; chain: 0 | 1; index: number; stats: EsploraStats }
    const used: Addr[] = []
    let scanned = 0
    let complete = true
    const chains: (0 | 1)[] = dest.xpub ? [0, 1] : [0]
    for (const chain of chains) {
      let gap = 0
      for (let index = 0; gap < (dest.xpub ? (chain === 0 ? this.gapLimit : 6) : 1); ) {
        if (scanned >= this.maxAddresses) {
          complete = false
          break
        }
        const batch = Array.from({ length: dest.xpub ? 4 : 1 }, (_, k) => index + k)
        const addrs = batch.map((i) => (dest.xpub ? deriveAt(dest, chain, i) : dest.first))
        const stats: EsploraStats[] = []
        for (const a of addrs) stats.push(await this.get<EsploraStats>(`/address/${a}`))
        for (let k = 0; k < batch.length; k++) {
          scanned++
          const s = stats[k]
          if (s.chain_stats.tx_count + s.mempool_stats.tx_count > 0) {
            used.push({ address: addrs[k], path: dest.xpub ? `${chain}/${batch[k]}` : undefined, chain, index: batch[k], stats: s })
            gap = 0
          } else gap++
        }
        index += batch.length
        if (!dest.xpub) break
      }
    }
    const mine = new Map(used.map((u) => [u.address, u]))
    const byTxid = new Map<string, EsploraTx>()
    let historyComplete = true
    for (const u of used) {
      const txs = await this.get<EsploraTx[]>(`/address/${u.address}/txs`)
      if (txs.length < u.stats.chain_stats.tx_count + u.stats.mempool_stats.tx_count) historyComplete = false
      for (const t of txs) if (isTxid(t.txid)) byTxid.set(t.txid, t)
    }
    const txs: WalletTx[] = [...byTxid.values()].map((t) => {
      const outputs = t.vout.filter((o) => o.scriptpubkey_address && mine.has(o.scriptpubkey_address)).map((o) => ({ address: o.scriptpubkey_address!, path: mine.get(o.scriptpubkey_address!)!.path, value: satsOf(o.value) }))
      const ins = t.vin.filter((i) => i.prevout?.scriptpubkey_address && mine.has(i.prevout.scriptpubkey_address))
      return {
        txid: t.txid,
        confirmed: !!t.status.confirmed,
        height: t.status.confirmed ? (t.status.block_height ?? null) : null,
        time: t.status.confirmed ? (t.status.block_time ?? null) : null,
        received: outputs.reduce((s, o) => s + o.value, 0n),
        sent: ins.reduce((s, i) => s + satsOf(i.prevout!.value), 0n),
        outputs,
      }
    })
    const sum = (f: (s: EsploraStats) => number) => used.reduce((acc, u) => acc + BigInt(f(u.stats)), 0n)
    return {
      source: 'mempool',
      complete,
      usedExternal: used.filter((u) => u.chain === 0).map((u) => u.index).sort((a, b) => a - b),
      usedChange: used.filter((u) => u.chain === 1).map((u) => u.index).sort((a, b) => a - b),
      confirmed: sum((s) => s.chain_stats.funded_txo_sum - s.chain_stats.spent_txo_sum),
      unconfirmed: sum((s) => s.mempool_stats.funded_txo_sum - s.mempool_stats.spent_txo_sum),
      txs: sortTxs(txs),
      historyComplete,
      addressesScanned: scanned,
      at: Date.now(),
    }
  }
}

function deriveAt(dest: Destination, chain: 0 | 1, index: number): string {
  if (chain === 0) return dest.addressAt(index)
  return deriveChange(dest, index)
}

// Change addresses are only scanned (never handed out).
const deriveChange = (dest: Destination, index: number): string => deriveAddress(dest.xpub!, dest.record.scriptType, 1, index)

// ------------------------------------------------------------------ bitcoin-nostr-bridge

export interface BridgeRef {
  npub: string
  relays: readonly string[]
}

type BridgeRequest = <T>(method: string, params: unknown) => Promise<T>

interface BridgeTx {
  txid: string
  confirmed: boolean
  height: number | null
  time: number | null
  received: number
  sent: number | null
  outputs?: { address: string; path?: string; value: number }[]
}
interface BridgeTxsPage {
  txs: BridgeTx[]
  complete?: boolean
  historyComplete?: boolean
  nextBefore: string | null
  used?: { external: { usedIndexes: number[] }; change: { usedIndexes: number[] } }
  addressesScanned?: number
}
interface BridgeStats {
  chain_stats: { funded_txo_sum: number; spent_txo_sum: number }
  mempool_stats: { funded_txo_sum: number; spent_txo_sum: number }
  complete?: boolean
}

export class BridgeSource implements BtcSource {
  readonly label = 'the Bitcoin bridge operator'
  private readonly req: BridgeRequest
  constructor(bridge: BridgeRef, req?: BridgeRequest, readonly maxPages = 4) {
    this.req = req ?? (<T,>(method: string, params: unknown) => getClient().request<T>({ relays: [...bridge.relays], peerNpub: bridge.npub, method, params, kinds: BRIDGE_KINDS, version: 1, timeoutMs: 15_000 }))
  }

  async scan(dest: Destination): Promise<WalletScan> {
    const xp = dest.xpub ? { xpub: dest.record.value, scriptType: dest.record.scriptType satisfies ScriptType } : undefined
    const pages: BridgeTxsPage[] = []
    let before: string | null = null
    for (let i = 0; i < this.maxPages; i++) {
      const p: BridgeTxsPage = xp
        ? await this.req<BridgeTxsPage>('chain.xpub.txs', { ...xp, limit: 100, ...(before ? { before } : {}) })
        : await this.req<BridgeTxsPage>('chain.address.txs', { address: dest.first, limit: 50, ...(before ? { before } : {}) })
      if (!Array.isArray(p?.txs)) throw new Error('bridge: malformed history reply')
      pages.push(p)
      before = p.nextBefore
      if (!before) break
    }
    const stats = xp
      ? await this.req<BridgeStats>('chain.xpub.balance', xp)
      : await this.req<BridgeStats>('chain.address.stats', { address: dest.first })
    const seen = new Map<string, WalletTx>()
    for (const p of pages) for (const t of p.txs) {
      if (!isTxid(t.txid) || seen.has(t.txid)) continue
      const outputs = xp
        ? (t.outputs ?? []).map((o) => ({ address: String(o.address), path: o.path, value: satsOf(o.value) }))
        : [{ address: dest.first, value: satsOf(t.received) }].filter((o) => o.value > 0n)
      seen.set(t.txid, { txid: t.txid, confirmed: !!t.confirmed, height: t.confirmed ? t.height : null, time: t.confirmed ? t.time : null, received: satsOf(t.received), sent: t.sent === null ? null : satsOf(t.sent), outputs })
    }
    const first = pages[0]
    const used = first.used
    const usedExternal = xp ? [...(used?.external.usedIndexes ?? [])] : seen.size ? [0] : []
    const fromOutputs = [...seen.values()].flatMap((t) => t.outputs.map((o) => parsePath(o.path))).filter((p): p is { chain: 0 | 1; index: number } => !!p)
    const usedChange = xp ? [...(used?.change.usedIndexes ?? [])] : []
    for (const p of fromOutputs) {
      const list = p.chain === 0 ? usedExternal : usedChange
      if (!list.includes(p.index)) list.push(p.index)
    }
    return {
      source: 'bridge',
      complete: xp ? first.complete === true && stats.complete !== false && !!used : true,
      usedExternal: usedExternal.sort((a, b) => a - b),
      usedChange: usedChange.sort((a, b) => a - b),
      confirmed: satsOf(stats.chain_stats.funded_txo_sum) - satsOf(stats.chain_stats.spent_txo_sum),
      unconfirmed: satsOf(stats.mempool_stats.funded_txo_sum) - satsOf(stats.mempool_stats.spent_txo_sum),
      txs: sortTxs([...seen.values()]),
      // only the last page can say the history is complete (earlier pages say "more follows")
      historyComplete: !before && (xp ? pages[pages.length - 1].historyComplete : pages[pages.length - 1].complete) !== false,
      addressesScanned: first.addressesScanned ?? 1,
      at: Date.now(),
    }
  }
}

/** Shown in the UI next to a path: full derivation path for an xpub output. */
export const fullPathOf = (dest: Destination, path: string | undefined, network: 'mainnet' | 'testnet4'): string | undefined => {
  const p = parsePath(path)
  return p && dest.xpub ? pathOf(dest.record.scriptType, network, p.chain, p.index) : undefined
}
