import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../app/AppContext'
import { POLICY, REGISTRY } from '../lib/config'
import { createPlansCalls, draftsTotal, type PlanDraft } from '../lib/calls'
import { readQuote, type OracleQuote } from '../lib/chain'
import { costFraction, validateDraft } from '../lib/model'
import { errorText, formatDateTime, formatInterval, formatPct, formatPrice, formatSats, formatUsdc, fullHex, parseUsdc, usdc } from '../lib/units'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'

type Unit = 3600 | 86400 | 604800
const UNIT_NAMES: Record<Unit, string> = { 3600: 'hours', 86400: 'days', 604800: 'weeks' }

/** The worker's advertised fee per buy (39930 or info), as base units; undefined when no worker said. */
export function useWorkerFee(): { fee?: bigint; label?: string } {
  const { workers } = useApp()
  for (const w of workers) {
    const s = w.status?.status.feePolicy.feePerBuyUsdc ?? w.info?.feePolicy.feePerBuyUsdc
    const v = s !== undefined ? parseUsdc(s) : undefined
    if (v !== undefined) return { fee: v, label: w.ref.label }
  }
  return {}
}

const toLocalInput = (unix: number): string => {
  const d = new Date(unix * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const fromLocalInput = (s: string): number | undefined => {
  const t = new Date(s).getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : undefined
}

/**
 * New plan, two screens: the plan (amount, how often, how many; everything else folded under
 * "Options" with defaults) and a review with one wallet approval. Every plan is open to any executor
 * (allowed_executor = 0): the user never picks a worker. Transaction details stay one click away.
 */
export function PlanWizard({ onClose }: { onClose: () => void }) {
  const { address, balances, chain, send, tx, canSign, clearTx, info } = useApp()
  const workerFee = useWorkerFee()
  const [review, setReview] = useState(false)
  const [amountText, setAmountText] = useState('25')
  const [mode, setMode] = useState<'interval' | 'dates'>('interval')
  const [every, setEvery] = useState('1')
  const [unit, setUnit] = useState<Unit>(604800)
  const [countText, setCountText] = useState('12')
  const [firstMode, setFirstMode] = useState<'asap' | 'at'>('asap')
  const [firstAtText, setFirstAtText] = useState(() => toLocalInput(Math.floor(Date.now() / 1000) + 86400))
  const [dates, setDates] = useState<string[]>(() => [toLocalInput(Math.floor(Date.now() / 1000) + 86400)])
  const [slippageText, setSlippageText] = useState(String(POLICY.defaultSlippageBps))
  // Default max fee: the policy default, or what the worker asks if that is more (else it would refuse the plan).
  const [feeText, setFeeText] = useState<string | null>(null)
  const defaultFee = workerFee.fee !== undefined && workerFee.fee > POLICY.defaultMaxWorkerFee ? workerFee.fee : POLICY.defaultMaxWorkerFee
  const [windowEvery, setWindowEvery] = useState<string | null>(null)
  const [windowUnit, setWindowUnit] = useState<Unit>(604800)
  const [batch, setBatch] = useState(0)
  const [quote, setQuote] = useState<{ q?: OracleQuote; error?: string; loading: boolean }>({ loading: false })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => clearTx(), [])
  // The wizard takes the Plans column's place; on a phone, bring it into view. Escape closes it.
  useEffect(() => {
    document.getElementById('plans')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (clearTx(), onClose())
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const now = Math.floor(Date.now() / 1000)
  // "As soon as possible" is frozen when the review opens, so the review shows exactly what is signed.
  const [asapAt, setAsapAt] = useState(() => Math.floor(Date.now() / 1000) + 300)
  const openReview = () => (setAsapAt(Math.floor(Date.now() / 1000) + 300), setReview(true))
  const amountIn = parseUsdc(amountText)
  const maxFee = feeText === null ? defaultFee : parseUsdc(feeText)
  const slippage = Number(slippageText)
  const interval = Math.round(Number(every) * unit)
  const count = Number(countText)
  const windowSec = windowEvery === null ? interval : Math.round(Number(windowEvery) * windowUnit)

  const drafts: PlanDraft[] = useMemo(() => {
    if (amountIn === undefined || maxFee === undefined) return []
    const base = { amountIn, maxSlippageBps: slippage, maxWorkerFee: maxFee, allowedExecutor: '0x0' }
    if (mode === 'interval') {
      const firstAt = firstMode === 'asap' ? asapAt : fromLocalInput(firstAtText) ?? 0
      return [{ ...base, interval, firstAt, remaining: count, window: windowSec }]
    }
    return dates.map((d) => ({ ...base, interval: POLICY.datesPlan.interval, window: POLICY.datesPlan.window, remaining: 1, firstAt: fromLocalInput(d) ?? 0 }))
  }, [amountIn, maxFee, slippage, mode, firstMode, firstAtText, interval, count, windowSec, dates, asapAt])

  const errors = useMemo(() => {
    const e = new Set<string>()
    if (amountIn === undefined) e.add('Enter an amount in USDC, up to 6 decimals.')
    if (maxFee === undefined) e.add('Enter the max fee per buy in USDC, up to 6 decimals.')
    if (mode === 'dates' && dates.some((d) => (fromLocalInput(d) ?? 0) < now + 600)) e.add('A date is in the past (dates must be at least 10 min from now).')
    if (mode === 'dates' && dates.length === 0) e.add('Add at least one date.')
    for (const d of drafts) for (const m of validateDraft(d, now)) e.add(m)
    return [...e]
  }, [amountIn, maxFee, mode, dates, drafts, now])

  const batches: PlanDraft[][] = []
  for (let i = 0; i < drafts.length; i += POLICY.maxCallsPerTx - 1) batches.push(drafts.slice(i, i + POLICY.maxCallsPerTx - 1))
  const current = balances?.allowance ?? 0n
  const thisBatch = batches[batch] ?? []
  const calls = REGISTRY && info && thisBatch.length ? createPlansCalls(info.tokenIn, REGISTRY, thisBatch, current) : []
  const total = draftsTotal(drafts)
  const cost = amountIn !== undefined && maxFee !== undefined ? costFraction(amountIn, maxFee) : 0
  const approveTo = current + draftsTotal(thisBatch)
  const short = balances && balances.usdc < total ? total - balances.usdc : 0n

  // Oracle floor for the review: quote_min_out on the registry (the price the contract will enforce).
  useEffect(() => {
    if (!review || !REGISTRY || amountIn === undefined || maxFee === undefined || amountIn <= maxFee) return
    let cancelled = false
    setQuote({ loading: true })
    readQuote(chain, REGISTRY, amountIn - maxFee, slippage)
      .then((q) => !cancelled && setQuote({ q, loading: false }))
      .catch((e) => !cancelled && setQuote({ error: errorText(e), loading: false }))
    return () => {
      cancelled = true
    }
  }, [review, chain, amountIn, maxFee, slippage])

  async function sign() {
    const ok = await send(calls, batches.length > 1 ? `Create plans (transaction ${batch + 1} of ${batches.length})` : 'Create plan')
    if (ok && batch + 1 < batches.length) setBatch(batch + 1)
  }
  const done = tx.phase === 'accepted' && batch + 1 >= batches.length
  const close = () => (clearTx(), onClose())
  const first = drafts[0]?.firstAt ?? now
  const sentence = amountIn === undefined ? '' : mode === 'interval'
    ? `${usdc(amountIn)} every ${formatInterval(interval).replace(/^1 /, '')}, ${count || 0} time${count === 1 ? '' : 's'}`
    : `${usdc(amountIn)} on ${dates.length} date${dates.length === 1 ? '' : 's'}`

  return (
    <section className="wizard" aria-labelledby="wizard-h">
      <div className="col-head">
        <h2 className="col-title" id="wizard-h">{review ? 'Review' : 'New plan'}</h2>
        <button type="button" className="menu-btn" aria-label="Close the new plan" title="Close" onClick={close}>✕</button>
      </div>

      {!review && (
        <>
          <label className="field-label" htmlFor="w-amount">Buy with</label>
          <div className="row"><input id="w-amount" className="input input-num" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} /> <span className="unit">USDC each time</span></div>

          {mode === 'interval' && (
            <>
              <label className="field-label" htmlFor="w-every">Every</label>
              <div className="row">
                <input id="w-every" className="input input-num" inputMode="numeric" value={every} onChange={(e) => setEvery(e.target.value)} />
                <select className="input" value={unit} onChange={(e) => setUnit(Number(e.target.value) as Unit)} aria-label="Unit">
                  {([3600, 86400, 604800] as Unit[]).map((u) => <option key={u} value={u}>{UNIT_NAMES[u]}</option>)}
                </select>
              </div>
              <label className="field-label" htmlFor="w-count">Number of buys</label>
              <input id="w-count" className="input input-num" inputMode="numeric" value={countText} onChange={(e) => setCountText(e.target.value)} />
            </>
          )}

          {amountIn !== undefined && errors.length === 0 && (
            <p className="wizard-summary">
              <strong>{usdc(total)}</strong> in total{mode === 'interval' && <> over {formatInterval(Math.max(1, interval) * Math.max(1, count))}</>}.
              <span className="muted"> First buy {mode === 'interval' && firstMode === 'asap' ? 'in about 5 minutes' : formatDateTime(first)}. Fees about {formatPct(cost)} per buy.</span>
            </p>
          )}
          {errors.map((m) => <p key={m} className="error-text">{m}</p>)}

          <details className="wizard-options">
            <summary>Options</summary>
            <div className="segmented" role="group" aria-label="Schedule type" style={{ marginTop: 8 }}>
              <button type="button" aria-pressed={mode === 'interval'} onClick={() => setMode('interval')}>Repeat</button>
              <button type="button" aria-pressed={mode === 'dates'} onClick={() => setMode('dates')}>Specific dates</button>
            </div>
            {mode === 'interval' ? (
              <>
                <label className="field-label">First buy</label>
                <label className="radio"><input type="radio" checked={firstMode === 'asap'} onChange={() => setFirstMode('asap')} /> As soon as possible</label>
                <label className="radio"><input type="radio" checked={firstMode === 'at'} onChange={() => setFirstMode('at')} /> At a date and time</label>
                {firstMode === 'at' && <input type="datetime-local" className="input" value={firstAtText} onChange={(e) => setFirstAtText(e.target.value)} aria-label="First buy date" />}
                <label className="field-label" htmlFor="w-win">A late buy may still run up to</label>
                <div className="row">
                  <input id="w-win" className="input input-num" inputMode="decimal" value={windowEvery ?? String(Number(every))} onChange={(e) => setWindowEvery(e.target.value)} />
                  <select className="input" value={windowEvery === null ? unit : windowUnit} onChange={(e) => { setWindowEvery(windowEvery ?? String(Number(every))); setWindowUnit(Number(e.target.value) as Unit) }} aria-label="Window unit">
                    {([3600, 86400, 604800] as Unit[]).map((u) => <option key={u} value={u}>{UNIT_NAMES[u]}</option>)}
                  </select>
                  <span className="muted small">after its time</span>
                </div>
              </>
            ) : (
              <>
                <label className="field-label">Dates (one buy each)</label>
                {dates.map((d, i) => (
                  <div className="row" key={i} style={{ marginBottom: 6 }}>
                    <input type="datetime-local" className="input" value={d} onChange={(e) => setDates(dates.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Date ${i + 1}`} />
                    <button type="button" className="btn btn-small" onClick={() => setDates(dates.filter((_, j) => j !== i))} aria-label={`Remove date ${i + 1}`}>✕</button>
                  </div>
                ))}
                <div className="row">
                  <button type="button" className="btn btn-small" onClick={() => setDates([...dates, toLocalInput((fromLocalInput(dates.at(-1) ?? '') ?? now) + 7 * 86400)])}>+ Add a date</button>
                  <button type="button" className="btn btn-small" onClick={() => {
                    const start = new Date(dates[0] ?? toLocalInput(now + 86400))
                    setDates(Array.from({ length: 12 }, (_, k) => { const d = new Date(start); d.setMonth(start.getMonth() + k); return toLocalInput(Math.floor(d.getTime() / 1000)) }))
                  }}>Monthly, 12 times</button>
                </div>
              </>
            )}
            <label className="field-label" htmlFor="w-slip">Price protection</label>
            <div className="row"><input id="w-slip" className="input input-num" inputMode="numeric" value={slippageText} onChange={(e) => setSlippageText(e.target.value)} /> <span className="unit">bps</span> <span className="muted small">{Number.isFinite(slippage) ? `at most ${(slippage / 100).toFixed(2)} % below the oracle price` : ''}</span></div>
            <label className="field-label" htmlFor="w-fee">Max fee per buy</label>
            <div className="row"><input id="w-fee" className="input input-num" inputMode="decimal" value={feeText ?? formatUsdc(defaultFee)} onChange={(e) => setFeeText(e.target.value)} /> <span className="unit">USDC</span>
              {workerFee.fee !== undefined && <span className="muted small">the worker charges {usdc(workerFee.fee)}</span>}</div>
            {maxFee !== undefined && workerFee.fee !== undefined && maxFee < workerFee.fee && <div className="notice-warn">Below the worker's fee: it will not run this plan.</div>}
          </details>
        </>
      )}

      {review && amountIn !== undefined && maxFee !== undefined && (
        <>
          <p className="wizard-sentence">Buy bitcoin with <strong>{sentence}</strong>.</p>
          <p className="muted" style={{ marginTop: 0 }}>First buy {mode === 'interval' && firstMode === 'asap' ? `around ${formatDateTime(first)}` : formatDateTime(first)}. Your wallet asks you to approve <strong>{usdc(total)}</strong>; the USDC stays in your wallet until each buy, and the bitcoin goes to your own wallet.</p>
          <dl className="facts">
            <div className="fact-row"><dt>Fees per buy</dt><dd>about {usdc((amountIn * 13n) / 10_000n + maxFee)} ({formatPct(cost)})</dd></div>
            <div className="fact-row"><dt>Each buy gets at least</dt><dd>
              {quote.loading ? '…' : quote.q ? <>{formatSats(quote.q.minOut)} <span className="faint">at {formatPrice(quote.q.btcPrice, quote.q.btcDecimals)}</span></> : quote.error ? <span className="warn-text">no oracle price right now</span> : '—'}
            </dd></div>
          </dl>
          {short > 0n && <div className="notice-warn">Your wallet has {usdc(balances!.usdc)}: {usdc(short)} short of all buys. Buys run while the USDC lasts; add more any time.</div>}
          {batches.length > 1 && <div className="notice-queued">Transaction {batch + 1} of {batches.length}: {thisBatch.length} plan{thisBatch.length > 1 ? 's' : ''}.</div>}
          <details className="wizard-options">
            <summary>Transaction details</summary>
            <dl className="facts small">
              <div className="fact-row"><dt>Price protection</dt><dd>{(slippage / 100).toFixed(2)} % · max fee {usdc(maxFee)}{mode === 'interval' && <> · late buys up to {formatInterval(windowSec)}</>}</dd></div>
              <div className="fact-row"><dt>Allowance after</dt><dd>{usdc(approveTo)} <span className="faint">(now {usdc(current)})</span></dd></div>
              <div className="fact-row"><dt>Who runs the buys</dt><dd>anyone; the contract enforces the price, the amount and that the bitcoin goes to you</dd></div>
            </dl>
            {calls.length > 0 && <WalletCallsPreview calls={calls} />}
            <p className="small">In the wallet, check: {calls.length} calls; the approve "spender" and the create_plan contract both end in …{REGISTRY ? fullHex(REGISTRY).slice(-4) : ''}; the approve amount is {usdc(approveTo)}.</p>
          </details>
          <TxOutcome tx={tx} />
          {done && <div className="notice-info"><span className="ok-text">Done.</span> The plan shows up in Plans in a few seconds.</div>}
        </>
      )}

      <div className="dialog-actions">
        {review && !done && <button type="button" className="btn" disabled={txBusy(tx)} onClick={() => setReview(false)}>Back</button>}
        {!review && <button type="button" className="btn-primary" disabled={errors.length > 0} onClick={openReview}>Review</button>}
        {review && !done && (
          <button type="button" className="btn-primary" disabled={!canSign || errors.length > 0 || calls.length === 0 || txBusy(tx)} onClick={() => void sign()}>
            {!address ? 'Connect wallet first' : tx.phase === 'waiting' ? 'Waiting for wallet…' : batches.length > 1 ? `Approve in wallet (${batch + 1} of ${batches.length})` : 'Approve in wallet'}
          </button>
        )}
        {done && <button type="button" className="btn-primary" onClick={close}>Close</button>}
      </div>
    </section>
  )
}
