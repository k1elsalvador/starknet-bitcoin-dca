import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../app/AppContext'
import { RPC_URLS, rpcOperator, txUrl } from '../lib/config'
import { receiptsByOperator, type ExecutedRow } from '../lib/chain'
import { vsOracle, type PlanView } from '../lib/model'
import { formatDateTime, formatPct, formatPrice, formatSats, shortHex, usdc } from '../lib/units'
import { verifyReceipt, type VerificationResult } from '../lib/verify'
import { askJobReceipts } from '../lib/worker'
import { ExternalLink, Pill } from './kit'
import { executorText, runBy } from './planText'

const PAGE = 20
const operators = new Set(RPC_URLS.map(rpcOperator))

interface Row extends ExecutedRow {
  source: 'chain' | 'worker'
}

function deltaClass(x: number | undefined, capBps: number): string {
  if (x === undefined) return ''
  const a = Math.abs(x)
  if (x < 0 && a >= (capBps / 10_000) * 0.8) return 'delta-danger'
  if (a > 0.005) return 'delta-warn'
  if (a <= 0.003) return 'delta-muted'
  return ''
}

export function Badge({ r }: { r?: VerificationResult | 'checking' }) {
  if (!r || r === 'checking') return <Pill tone="neutral" dot pulse>Checking…</Pill>
  if (r.state === 'verified') return <span title={r.reason}><Pill tone="ok" dot>✔ Verified on-chain</Pill></span>
  if (r.state === 'claim') return <span title={r.reason}><Pill tone="neutral" dot>◌ Not yet verified</Pill></span>
  if (r.state === 'not_found') return <span title={r.reason}><Pill tone="danger" dot>✕ Not found on chain</Pill></span>
  return <span title={r.reason}><Pill tone="danger" dot>✕ Does not match chain</Pill></span>
}

export const rowKey = (r: Pick<ExecutedRow, 'txHash' | 'ev'>): string => `${r.txHash}:${r.ev.planId}`

/** Each row checked against receipts from two RPC operators, which must agree (§4.4). */
export function useVerification(rows: Pick<ExecutedRow, 'txHash' | 'ev'>[]): Record<string, VerificationResult | 'checking'> {
  const { registry } = useApp()
  const [results, setResults] = useState<Record<string, VerificationResult | 'checking'>>({})
  const bound = useRef(new Map<string, string>())
  const keys = rows.map(rowKey).join()
  useEffect(() => {
    if (!registry) return
    let cancelled = false
    const todo = rows.filter((r) => !results[rowKey(r)])
    void (async () => {
      for (const r of todo) {
        if (cancelled) return
        setResults((m) => ({ ...m, [rowKey(r)]: 'checking' }))
        const rec = await receiptsByOperator(RPC_URLS, r.txHash)
        const res = verifyReceipt(registry, { txHash: r.txHash, planId: r.ev.planId, owner: r.ev.owner, claimed: { amountIn: r.ev.amountIn, amountOut: r.ev.amountOut, workerFee: r.ev.workerFee } }, rec, bound.current)
        if (!cancelled) setResults((m) => ({ ...m, [rowKey(r)]: res }))
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry, keys])
  return results
}

export function History({ rows, views, now }: { rows: ExecutedRow[]; views: PlanView[]; now: number }) {
  const { registry, chain, workers, owner, settings, readOnly } = useApp()
  const [shown, setShown] = useState(PAGE)
  const [times, setTimes] = useState<Record<number, number>>({})
  const [claims, setClaims] = useState<Row[]>([])

  // Worker receipts are hints: rows the chain scan has not shown yet are listed as claims and verified.
  useEffect(() => {
    const w = workers[0]
    if (!w || !registry || !owner) return
    let cancelled = false
    const known = new Set(rows.map((r) => BigInt(r.txHash).toString()))
    void Promise.all(views.slice(0, 5).map((v) => askJobReceipts(w.ref, registry, v.plan.id).then((res) => res.receipts.map((rc): Row | null => {
      if (known.has(BigInt(rc.txHash).toString())) return null
      const g = (k: string) => { const x = rc.result[k]; return typeof x === 'string' || typeof x === 'number' ? BigInt(x) : 0n }
      return {
        source: 'worker',
        txHash: rc.txHash,
        block: rc.blockNumber,
        ev: { planId: v.plan.id, owner, executor: '0x0', amountIn: g('amount_in'), workerFee: g('worker_fee'), swapIn: g('swap_in'), amountOut: g('amount_out'), minOut: g('min_out'), oraclePrice: g('oracle_price'), oracleDecimals: Number(g('oracle_decimals')), oracleUpdatedAt: Number(g('oracle_updated_at')), usdcFallback: false, skipped: Number(g('skipped')), remaining: 0, nextAt: 0 },
      }
    }).filter((x): x is Row => x !== null)).catch(() => [] as Row[]))).then((all) => !cancelled && setClaims(all.flat()))
    return () => {
      cancelled = true
    }
  }, [workers, registry, owner, rows, views])

  const all: Row[] = useMemo(() => [...claims, ...rows.map((r) => ({ ...r, source: 'chain' as const }))], [claims, rows])
  const visible = all.slice(0, shown)
  const key = rowKey
  const results = useVerification(visible)

  // Block timestamps for the visible rows (one header per block).
  useEffect(() => {
    const blocks = [...new Set(visible.map((r) => r.block).filter((b): b is number => b !== undefined && times[b] === undefined))]
    if (!blocks.length) return
    let cancelled = false
    void Promise.all(blocks.map((b) => chain.any<{ timestamp: number }>('starknet_getBlockWithTxHashes', { block_id: { block_number: b } }).then((h) => [b, h.timestamp] as const).catch(() => null))).then((pairs) => {
      if (cancelled) return
      setTimes((t) => ({ ...t, ...Object.fromEntries(pairs.filter((p): p is readonly [number, number] => p !== null)) }))
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, visible.map((r) => r.block).join()])

  const capOf = (id: bigint) => views.find((v) => v.plan.id === id)?.plan.maxSlippageBps ?? 200
  const verified = all.filter((r) => { const x = results[key(r)]; return x && x !== 'checking' && x.state === 'verified' })
  const sum = (f: (r: Row) => bigint) => verified.reduce((s, r) => s + f(r), 0n)
  const deltas = verified.map((r) => vsOracle(r.ev)).filter((x): x is number => x !== undefined)

  if (all.length === 0) {
    return (
      <div className="subcard" style={{ marginTop: 16 }}>
        <div className="field-label" style={{ marginTop: 0 }}>History</div>
        <p className="muted small" style={{ margin: 0 }}>No buys yet. The first one runs when the slot opens and the allowed executor (or anyone, on a permissionless plan) calls execute.</p>
      </div>
    )
  }

  const date = (r: Row) => (r.block !== undefined && times[r.block] ? formatDateTime(times[r.block]) : r.block !== undefined ? `block ${r.block}` : 'pending')
  const price = (r: Row) => (r.ev.amountOut > 0n ? formatPrice((r.ev.swapIn * 10n ** 10n) / r.ev.amountOut, 8) : '—') // USD per BTC from swap_in / amount_out
  const oracle = (r: Row) => (r.ev.oraclePrice > 0n ? formatPrice(r.ev.oraclePrice, r.ev.oracleDecimals) : '—')
  const delta = (r: Row) => {
    const x = vsOracle(r.ev)
    const cls = deltaClass(x, capOf(r.ev.planId))
    return <span className={cls}>{x === undefined ? '—' : formatPct(x, true)}{cls === 'delta-danger' ? ' (close to your slippage cap)' : ''}</span>
  }
  const mismatch = (r: Row) => {
    const x = results[key(r)]
    return x && x !== 'checking' && x.state !== 'verified' ? <div className="faint">{x.reason}</div> : null
  }

  return (
    <div>
      <p className="small" style={{ marginTop: 0 }}>
        <strong>Totals (verified buys only):</strong>{' '}
        {verified.length === 0 ? '— (none verified yet)' : `${verified.length} buy${verified.length === 1 ? '' : 's'} · ${usdc(sum((r) => r.ev.amountIn))} → ${formatSats(sum((r) => r.ev.amountOut))} · fees ${usdc(sum((r) => r.ev.workerFee))}${deltas.length ? ` · avg ${formatPct(deltas.reduce((a, b) => a + b, 0) / deltas.length, true)} vs oracle` : ''}`}
      </p>
      <ol className="buy-cards">
        {visible.map((r) => (
          <li className="buy-card" key={key(r)}>
            <div className="row-between" style={{ alignItems: 'flex-start' }}>
              <div>
                <div className="buy-amount">{usdc(r.ev.amountIn)} → {formatSats(r.ev.amountOut)}</div>
                <div className="small muted">{date(r)} · plan #{r.ev.planId.toString()}{r.ev.skipped > 0 ? ` · ${r.ev.skipped} slot${r.ev.skipped === 1 ? '' : 's'} skipped before it` : ''}</div>
              </div>
              <Badge r={results[key(r)]} />
            </div>
            <div className="buy-facts small">
              <span>{price(r)}</span>
              <span>{delta(r)} vs oracle <span className="faint">({oracle(r)}{r.ev.usdcFallback ? ', USDC=1.0 fallback' : ''})</span></span>
              <span>fee {usdc(r.ev.workerFee)}</span>
              <span className="faint">min {formatSats(r.ev.minOut)}</span>
            </div>
            <div className="buy-facts small">
              <ExternalLink href={txUrl(r.txHash)}><span className="mono">{shortHex(r.txHash)}</span></ExternalLink>
              {r.source === 'chain' && <span className="faint" title={executorText(r.ev.executor, settings.customWorkers)}>run by {runBy(r.ev.executor, owner, readOnly, settings.customWorkers)}</span>}
            </div>
            {r.source === 'worker' && <div className="faint">Reported by the worker; proves nothing until verified.</div>}
            {mismatch(r)}
          </li>
        ))}
      </ol>
      {shown < all.length && <button type="button" className="btn btn-small" style={{ marginTop: 8 }} onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, all.length - shown)} more</button>}
      <p className="faint">
        Verified buys are decoded from the registry's Executed events in receipts fetched from {operators.size >= 2 ? `${operators.size} RPC operators (${[...operators].join(', ')})` : 'one RPC operator; two are needed, so nothing can be verified with this build'}, which must agree. Worker reports are what a worker told this page and prove nothing until verified. Updated at {formatDateTime(now)}.
      </p>
    </div>
  )
}
