/**
 * Section (c) state: the saved Bitcoin destination, a wallet scan from the bridge or mempool.space,
 * the sweep records, and the refund watcher (ARCHITECTURE.md §5.2 Track / Refund watcher, §6.2).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BTC_BRIDGE, BTC_NETWORK, MEMPOOL, SWEEP } from '../lib/config'
import { BridgeSource, MempoolSource, type BtcSource, type WalletScan } from '../lib/btcData'
import { continuityBreaks, nextSweepIndex, openDestination, type Destination, type IndexDecision, type PathedAddress } from '../lib/destination'
import { GardenApi } from '../lib/garden'
import { closedBy, findInitiated, htlcState, readHtlcOrder, type HtlcState } from '../lib/htlc'
import type { RpcReceipt } from '../lib/chain'
import { listSweeps, loadDestination, putSweep, type BtcDestinationRecord, type SweepRecord } from '../lib/storage'
import { errorText, sameAddress } from '../lib/units'
import { useApp } from './AppContext'

export interface SweepView {
  record: SweepRecord
  htlc?: HtlcState
  /** Payout seen in the wallet history (by Garden's redeem txid, to the recorded address, ≥ the order amount). */
  arrived: boolean
  watchError?: string
}

export interface BitcoinState {
  record?: BtcDestinationRecord
  dest?: Destination
  destError?: string
  destLoaded: boolean
  source?: BtcSource
  scan?: WalletScan
  scanError?: string
  scanning: boolean
  sweeps: SweepView[]
  head?: number
  /** Next receive index for a sweep, or why there is none (H7). */
  next?: IndexDecision
  /** Addresses that no longer derive from the saved destination (H5). */
  breaks: PathedAddress[]
  garden: GardenApi
  reloadDestination: () => Promise<void>
  rescan: () => Promise<void>
  reloadSweeps: () => Promise<void>
  saveSweep: (s: SweepRecord) => Promise<void>
}

export function useBitcoin(): BitcoinState {
  const { settings, chain, owner } = useApp()
  const [record, setRecord] = useState<BtcDestinationRecord>()
  const [destLoaded, setDestLoaded] = useState(false)
  const [scan, setScan] = useState<WalletScan>()
  const [scanError, setScanError] = useState<string>()
  const [scanning, setScanning] = useState(false)
  const [records, setRecords] = useState<SweepRecord[]>([])
  const [watch, setWatch] = useState<Record<string, { htlc?: HtlcState; error?: string }>>({})
  const [head, setHead] = useState<number>()
  const garden = useMemo(() => new GardenApi(SWEEP.api), [])

  const { dest, destError } = useMemo(() => {
    if (!record) return {}
    try {
      return { dest: openDestination(record, BTC_NETWORK) }
    } catch (e) {
      return { destError: errorText(e) }
    }
  }, [record])

  const source = useMemo<BtcSource | undefined>(() => (BTC_BRIDGE ? new BridgeSource(BTC_BRIDGE) : settings.mempoolFallback ? new MempoolSource(MEMPOOL.api) : undefined), [settings.mempoolFallback])

  const reloadDestination = useCallback(async () => {
    try {
      setRecord(await loadDestination())
    } catch {
      setRecord(undefined)
    }
    setDestLoaded(true)
  }, [])

  const reloadSweeps = useCallback(async () => {
    try {
      setRecords(await listSweeps())
    } catch {
      setRecords([])
    }
  }, [])

  const saveSweep = useCallback(async (s: SweepRecord) => {
    await putSweep(s)
    await reloadSweeps()
  }, [reloadSweeps])

  useEffect(() => {
    void reloadDestination()
    void reloadSweeps()
  }, [reloadDestination, reloadSweeps])

  const scanSeq = useRef(0)
  const rescan = useCallback(async () => {
    if (!dest || !source || dest.record.needsConfirmation) return
    const seq = ++scanSeq.current
    setScanning(true)
    try {
      const s = await source.scan(dest)
      if (seq === scanSeq.current) {
        setScan(s)
        setScanError(undefined)
      }
    } catch (e) {
      if (seq === scanSeq.current) setScanError(errorText(e))
    } finally {
      if (seq === scanSeq.current) setScanning(false)
    }
  }, [dest, source])

  useEffect(() => {
    setScan(undefined)
    void rescan()
    const t = setInterval(() => void rescan(), 120_000)
    return () => clearInterval(t)
  }, [rescan])

  // ---- refund watcher: on every load and every minute, for this owner's open sweeps
  const mine = useMemo(() => records.filter((r) => owner && sameAddress(r.owner, owner)), [records, owner])
  const watchSeq = useRef(0)
  const runWatch = useCallback(async () => {
    const open = mine.filter((r) => r.status === 'created' || r.status === 'initiated' || (r.status === 'redeemed' && !r.btcTxid))
    if (!open.length) return
    const seq = ++watchSeq.current
    let h: number
    try {
      h = await chain.blockNumber()
    } catch {
      return
    }
    setHead(h)
    const next: Record<string, { htlc?: HtlcState; error?: string }> = {}
    for (const r0 of open) {
      let r = { ...r0 }
      try {
        // 1. our initiate transaction → the HTLC's own order id (N6)
        if (r.initiateTx && !r.htlcOrderId) {
          const rc = await chain.any<RpcReceipt>('starknet_getTransactionReceipt', [r.initiateTx]).catch(() => undefined)
          if (rc?.execution_status === 'REVERTED') r = { ...r, status: 'expired' }
          else if (rc) {
            const ev = findInitiated(rc, r.htlc)
            if (ev && ev.secretHash === r.secretHash && ev.amount === BigInt(r.sats)) r = { ...r, status: 'initiated', htlcOrderId: ev.htlcOrderId, initiatedBlock: rc.block_number }
            else if (rc.execution_status === 'SUCCEEDED') next[r.orderId] = { error: 'The initiate transaction has no matching Initiated event from the pinned HTLC.' }
          }
        }
        // 2. the HTLC order on chain: locked, refundable or closed
        if (r.htlcOrderId) {
          const o = await readHtlcOrder(chain, r.htlc, r.htlcOrderId)
          const st = htlcState(o, h)
          next[r.orderId] = { htlc: st }
          if (st.kind === 'closed' && r.status === 'initiated') {
            const by = await closedBy(chain, r.htlc, r.htlcOrderId, r.initiatedBlock ?? Number(o.initiatedAt))
            if (by?.kind === 'refunded') r = { ...r, status: 'refunded', refundTx: by.txHash }
            else if (by?.kind === 'redeemed') r = { ...r, status: 'redeemed' }
          }
        }
        // 3. Garden's record: the BTC payout txid (to match against the wallet history), or expiry before we started
        if (r.status === 'created' || (r.status === 'redeemed' && !r.btcTxid) || r.status === 'initiated') {
          const g = await garden.getOrder(r.orderId).catch(() => undefined)
          const redeem = g?.destination_swap.redeem_tx_hash
          if (redeem && /^[0-9a-f]{64}$/.test(redeem)) r = { ...r, btcTxid: redeem }
          if (r.status === 'created' && !r.initiateTx && g && /expired/i.test(g.status ?? '')) r = { ...r, status: 'expired' }
        }
      } catch (e) {
        next[r.orderId] = { ...next[r.orderId], error: errorText(e) }
      }
      if (JSON.stringify(r) !== JSON.stringify(r0)) await putSweep(r).catch(() => undefined)
    }
    if (seq === watchSeq.current) {
      setWatch((w) => ({ ...w, ...next }))
      await reloadSweeps()
    }
  }, [mine, chain, garden, reloadSweeps])

  useEffect(() => {
    void runWatch()
    const t = setInterval(() => void runWatch(), 60_000)
    return () => clearInterval(t)
    // re-run when the set of open sweeps changes, not on every record update
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine.map((r) => r.orderId + r.status + (r.htlcOrderId ?? '')).join()])

  const sweeps: SweepView[] = useMemo(() => mine.map((r) => {
    const tx = r.btcTxid && scan ? scan.txs.find((t) => t.txid === r.btcTxid) : undefined
    const arrived = !!tx && tx.outputs.some((o) => o.address === r.destination && o.value >= BigInt(r.destinationAmount))
    return { record: r, htlc: watch[r.orderId]?.htlc, watchError: watch[r.orderId]?.error, arrived }
  }), [mine, scan, watch])

  const seen: PathedAddress[] = useMemo(() => [
    ...mine.map((r) => ({ address: r.destination, path: r.path })),
    ...(scan?.txs ?? []).flatMap((t) => t.outputs.filter((o) => o.value > 0n).map((o) => ({ address: o.address, path: o.path }))),
  ], [mine, scan])
  const breaks = useMemo(() => (dest ? continuityBreaks(dest, seen) : []), [dest, seen])

  const next = useMemo<IndexDecision | undefined>(() => {
    if (!dest || !scan) return undefined
    if (dest.record.type === 'address') return { ok: true, index: 0 }
    const pending = sweeps.filter((s) => !s.arrived && (s.record.status === 'created' || s.record.status === 'initiated' || s.record.status === 'redeemed')).map((s) => Number((s.record.path ?? '').split('/')[1])).filter(Number.isInteger)
    return nextSweepIndex({ usedIndexes: scan.usedExternal, pendingIndexes: pending, complete: scan.complete })
  }, [dest, scan, sweeps])

  return { record, dest, destError, destLoaded, source, scan, scanError, scanning, sweeps, head, next, breaks, garden, reloadDestination, rescan, reloadSweeps, saveSweep }
}
