import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../app/AppContext'
import { DEFAULT_WORKER, POLICY, REGISTRY } from '../lib/config'
import { createPlansCalls, draftsTotal, type PlanDraft } from '../lib/calls'
import { readQuote, type OracleQuote } from '../lib/chain'
import { costFraction, validateDraft } from '../lib/model'
import { errorText, formatBps, formatDateTime, formatInterval, formatPct, formatPrice, formatSats, formatUsdc, fullHex, isStarknetAddress, parseUsdc, sameAddress, usdc } from '../lib/units'
import { AddressBlock } from './kit'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'

type Unit = 3600 | 86400 | 604800
const UNIT_NAMES: Record<Unit, string> = { 3600: 'hours', 86400: 'days', 604800: 'weeks' }
type Step = 1 | 2 | 3 | 4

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

export function PlanWizard({ onClose }: { onClose: () => void }) {
  const { address, balances, chain, send, tx, canSign, clearTx, settings, info } = useApp()
  const workerFee = useWorkerFee()
  const [step, setStep] = useState<Step>(1)
  const [amountText, setAmountText] = useState('25')
  const [mode, setMode] = useState<'interval' | 'dates'>('interval')
  const [every, setEvery] = useState('1')
  const [unit, setUnit] = useState<Unit>(604800)
  const [countText, setCountText] = useState('12')
  const [firstMode, setFirstMode] = useState<'asap' | 'at'>('asap')
  const [firstAtText, setFirstAtText] = useState(() => toLocalInput(Math.floor(Date.now() / 1000) + 86400))
  const [dates, setDates] = useState<string[]>(() => [toLocalInput(Math.floor(Date.now() / 1000) + 86400)])
  const [slippageText, setSlippageText] = useState(String(POLICY.defaultSlippageBps))
  const [feeText, setFeeText] = useState(formatUsdc(POLICY.defaultMaxWorkerFee))
  const [windowEvery, setWindowEvery] = useState<string | null>(null)
  const [windowUnit, setWindowUnit] = useState<Unit>(604800)
  const pinned = DEFAULT_WORKER.executorAddress
  const [executorMode, setExecutorMode] = useState<'pinned' | 'anyone' | 'custom'>(pinned ? 'pinned' : 'anyone')
  const [customExecutor, setCustomExecutor] = useState('')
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
  // 'As soon as possible' is frozen when the preview opens, so the preview shows exactly what is signed.
  const [asapAt, setAsapAt] = useState(() => Math.floor(Date.now() / 1000) + 300)
  const goto = (s: Step) => {
    if (s === 4) setAsapAt(Math.floor(Date.now() / 1000) + 300)
    setStep(s)
  }
  const amountIn = parseUsdc(amountText)
  const maxFee = parseUsdc(feeText)
  const slippage = Number(slippageText)
  const interval = Math.round(Number(every) * unit)
  const count = Number(countText)
  const windowSec = windowEvery === null ? interval : Math.round(Number(windowEvery) * windowUnit)
  const executor = executorMode === 'pinned' && pinned ? pinned : executorMode === 'custom' ? customExecutor.trim() : '0x0'

  const drafts: PlanDraft[] = useMemo(() => {
    if (amountIn === undefined || maxFee === undefined) return []
    const base = { amountIn, maxSlippageBps: slippage, maxWorkerFee: maxFee, allowedExecutor: executor || '0x0' }
    if (mode === 'interval') {
      const firstAt = firstMode === 'asap' ? asapAt : fromLocalInput(firstAtText) ?? 0
      return [{ ...base, interval, firstAt, remaining: count, window: windowSec }]
    }
    return dates.map((d) => ({ ...base, interval: POLICY.datesPlan.interval, window: POLICY.datesPlan.window, remaining: 1, firstAt: fromLocalInput(d) ?? 0 }))

  }, [amountIn, maxFee, slippage, executor, mode, firstMode, firstAtText, interval, count, windowSec, dates, asapAt])

  const errors = useMemo(() => {
    const e = new Set<string>()
    if (amountIn === undefined) e.add('Enter an amount in USDC, up to 6 decimals.')
    if (maxFee === undefined) e.add('Enter the max fee per buy in USDC, up to 6 decimals.')
    if (executorMode === 'custom' && !isStarknetAddress(customExecutor)) e.add('Not a Starknet address (0x + up to 64 hex characters).')
    if (mode === 'dates' && dates.some((d) => (fromLocalInput(d) ?? 0) < now + 600)) e.add('A date is in the past (dates must be at least 10 min from now).')
    if (mode === 'dates' && dates.length === 0) e.add('Add at least one date.')
    for (const d of drafts) for (const m of validateDraft(d, now)) e.add(m)
    return [...e]
  }, [amountIn, maxFee, executorMode, customExecutor, mode, dates, drafts, now])

  const stepErrors = (s: Step): string[] => {
    if (s === 1) return errors.filter((m) => /amount|minimum|USDC, up to/i.test(m) && !/fee/i.test(m))
    if (s === 2) return errors.filter((m) => /Interval|Number of buys|date|past|366/i.test(m))
    return errors
  }

  const batches: PlanDraft[][] = []
  for (let i = 0; i < drafts.length; i += POLICY.maxCallsPerTx - 1) batches.push(drafts.slice(i, i + POLICY.maxCallsPerTx - 1))
  const current = balances?.allowance ?? 0n
  const thisBatch = batches[batch] ?? []
  const calls = REGISTRY && info && thisBatch.length ? createPlansCalls(info.tokenIn, REGISTRY, thisBatch, current) : []
  const total = draftsTotal(drafts)
  const cost = amountIn !== undefined && maxFee !== undefined ? costFraction(amountIn, maxFee) : 0
  const approveTo = current + draftsTotal(thisBatch)

  // Oracle floor for the preview: quote_min_out on the registry (the price the contract will enforce).
  useEffect(() => {
    if (step !== 4 || !REGISTRY || amountIn === undefined || maxFee === undefined || amountIn <= maxFee) return
    let cancelled = false
    setQuote({ loading: true })
    readQuote(chain, REGISTRY, amountIn - maxFee, slippage)
      .then((q) => !cancelled && setQuote({ q, loading: false }))
      .catch((e) => !cancelled && setQuote({ error: errorText(e), loading: false }))
    return () => {
      cancelled = true
    }
  }, [step, chain, amountIn, maxFee, slippage])

  async function sign() {
    const ok = await send(calls, batches.length > 1 ? `Create plans (transaction ${batch + 1} of ${batches.length})` : 'Create plan')
    if (ok && batch + 1 < batches.length) setBatch(batch + 1)
  }
  const done = tx.phase === 'accepted' && batch + 1 >= batches.length

  const executorLabel = executorMode === 'pinned' ? 'K1 worker (pinned)' : executorMode === 'anyone' ? 'anyone (permissionless)' : `custom executor: ${customExecutor.trim()}`
  const nav = (
    <div className="steps" aria-label="Steps">
      {(['Amount', 'When', 'Advanced', 'Preview'] as const).map((s, i) => (
        <span key={s} className={step === i + 1 ? 'on' : ''}>{i + 1} · {s}{i < 3 ? '  ›' : ''}</span>
      ))}
    </div>
  )

  return (
    <section className="wizard" aria-labelledby="wizard-h">
      <div className="col-head">
        <h2 className="col-title" id="wizard-h">New plan</h2>
        <button type="button" className="menu-btn" aria-label="Close the new plan" title="Close" onClick={() => (clearTx(), onClose())}>✕</button>
      </div>
      <p className="dialog-sub" style={{ marginTop: 0 }}>Nothing is signed until the last step. Your USDC stays visible on the left.</p>
      {nav}
      {step === 1 && (
        <>
          <label className="field-label" htmlFor="w-amount">Amount per buy</label>
          <div className="row"><input id="w-amount" className="input input-num" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} /> <span className="unit">USDC</span></div>
          <p className="field-hint">Minimum {formatUsdc(POLICY.minBuyUsdc)} USDC (this viewer and the K1 worker; the contract's own floor is 1 USDC).</p>
          {stepErrors(1).map((m) => <p key={m} className="error-text">{m}</p>)}
          {amountIn !== undefined && maxFee !== undefined && (
            <div className="subcard" style={{ marginTop: 12 }}>
              <div className="field-label" style={{ marginTop: 0 }}>Cost per buy at this amount</div>
              <dl className="facts">
                <div className="fact-row"><dt>AVNU swap fee</dt><dd>0.13 % ≈ {usdc((amountIn * 13n) / 10_000n)}</dd></div>
                <div className="fact-row"><dt>Max fee per buy (worker)</dt><dd>≤ {usdc(maxFee)}</dd></div>
                <div className="fact-row"><dt>Bitcoin miner fee</dt><dd>none (paid once per sweep)</dd></div>
              </dl>
              <p className={cost > 0.01 ? 'notice-warn' : 'muted small'}>
                ≈ {formatPct(cost)} of each buy.{cost > 0.01 && ' At this amount fees would exceed 1 % of each buy. Larger buys keep fees lower.'}
              </p>
            </div>
          )}
        </>
      )}

      {step === 2 && (
        <>
          <div className="segmented" role="group" aria-label="Schedule type">
            <button type="button" aria-pressed={mode === 'interval'} onClick={() => setMode('interval')}>Every interval</button>
            <button type="button" aria-pressed={mode === 'dates'} onClick={() => setMode('dates')}>On specific dates</button>
          </div>
          {mode === 'interval' ? (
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
              <fieldset>
                <legend className="field-label">First buy</legend>
                <label className="radio"><input type="radio" checked={firstMode === 'asap'} onChange={() => setFirstMode('asap')} /> As soon as an executor picks it up (slot opens in 5 min)</label>
                <label className="radio"><input type="radio" checked={firstMode === 'at'} onChange={() => setFirstMode('at')} /> At a date and time (local)</label>
                {firstMode === 'at' && <input type="datetime-local" className="input" value={firstAtText} onChange={(e) => setFirstAtText(e.target.value)} aria-label="First buy date" />}
              </fieldset>
            </>
          ) : (
            <>
              <div className="field-label">Dates (one buy each)</div>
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
                }}>Monthly for 12 months from the first date</button>
              </div>
              <p className="field-hint">Each date becomes its own plan with one buy (interval 1 day, window 6 h, by convention). Your wallet will show 1 approve + {dates.length} create_plan calls{dates.length > POLICY.maxCallsPerTx - 1 ? `, split into ${Math.ceil(dates.length / (POLICY.maxCallsPerTx - 1))} transactions` : ''}.</p>
              {dates.length > POLICY.maxCallsPerTx - 1 && <div className="notice-warn">Wallets handle about a dozen calls per transaction. The first {POLICY.maxCallsPerTx - 1} dates are signed in transaction 1; the rest in further transactions.</div>}
            </>
          )}
          {stepErrors(2).map((m) => <p key={m} className="error-text">{m}</p>)}
          {amountIn !== undefined && (
            <div className="subcard" style={{ marginTop: 12 }}>
              <div className="field-label" style={{ marginTop: 0 }}>Summary</div>
              {mode === 'interval' ? (
                <p style={{ margin: 0 }}>{count || 0} buys × {usdc(amountIn)} = <strong>{usdc(total)}</strong> over {formatInterval(Math.max(1, interval) * Math.max(1, count))}<br />
                  <span className="muted small">First: {firstMode === 'asap' ? 'within ' + formatInterval(windowSec || interval) + ' of now' : formatDateTime(fromLocalInput(firstAtText) ?? now)} · Last: about {formatDateTime((drafts[0]?.firstAt ?? now) + interval * Math.max(0, count - 1)).slice(0, 10)}</span></p>
              ) : (
                <p style={{ margin: 0 }}>{dates.length} buys × {usdc(amountIn)} = <strong>{usdc(total)}</strong></p>
              )}
            </div>
          )}
        </>
      )}

      {step === 3 && (
        <>
          <label className="field-label" htmlFor="w-slip">Max slippage vs oracle</label>
          <div className="row"><input id="w-slip" className="input input-num" inputMode="numeric" value={slippageText} onChange={(e) => setSlippageText(e.target.value)} /> <span className="unit">bps</span> <span className="muted">{Number.isFinite(slippage) ? `(${(slippage / 100).toFixed(2)} %)` : ''}</span></div>
          <p className="field-hint">Each buy must deliver at least the oracle price minus this. Lower is stricter; below ~20 bps buys start failing in volatile hours. Range {POLICY.slippageRange[0]}–{POLICY.slippageRange[1]} bps. Default {POLICY.defaultSlippageBps}. Whoever executes may take up to this much from each buy.</p>

          <label className="field-label" htmlFor="w-fee">Max fee per buy</label>
          <div className="row"><input id="w-fee" className="input input-num" inputMode="decimal" value={feeText} onChange={(e) => setFeeText(e.target.value)} /> <span className="unit">USDC</span>
            <span className="muted small">{workerFee.fee !== undefined ? `${workerFee.label} charges ${usdc(workerFee.fee)} per buy` : 'no worker has stated its fee yet'}</span></div>
          <p className="field-hint">Paid from each buy to whoever executes it, never more than this. At most 1 USDC and a tenth of the buy. Raise it later with one call (set_limits) if a worker reports "fee too low".</p>
          {maxFee === 0n && <div className="notice-warn">With 0, a worker that charges a fee will not run this plan. Only free executors (or you, calling execute yourself) will.</div>}
          {maxFee !== undefined && workerFee.fee !== undefined && maxFee > 0n && maxFee < workerFee.fee && <div className="notice-warn">Below the fee {workerFee.label} asks ({usdc(workerFee.fee)}). It will report "fee too low" and not run this plan.</div>}

          {mode === 'interval' && (
            <>
              <label className="field-label" htmlFor="w-win">Execution window</label>
              <div className="row">
                <input id="w-win" className="input input-num" inputMode="decimal" value={windowEvery ?? String(Number(every))} onChange={(e) => setWindowEvery(e.target.value)} />
                <select className="input" value={windowEvery === null ? unit : windowUnit} onChange={(e) => { setWindowEvery(windowEvery ?? String(Number(every))); setWindowUnit(Number(e.target.value) as Unit) }} aria-label="Window unit">
                  {([3600, 86400, 604800] as Unit[]).map((u) => <option key={u} value={u}>{UNIT_NAMES[u]}</option>)}
                </select>
                {windowEvery !== null && <button type="button" className="btn-link" onClick={() => setWindowEvery(null)}>Same as interval</button>}
              </div>
              <p className="field-hint">How long after the scheduled time a buy may still run (5 min up to the interval). Shorter gives an executor less room to pick a bad moment; longer means fewer missed buys. A missed buy is skipped, not lost.</p>
            </>
          )}

          <fieldset>
            <legend className="field-label">Who may execute</legend>
            {pinned && <label className="radio"><input type="radio" checked={executorMode === 'pinned'} onChange={() => setExecutorMode('pinned')} /> <span>K1 worker (pinned)<br /><span className="faint mono">{fullHex(pinned)}</span></span></label>}
            <label className="radio"><input type="radio" checked={executorMode === 'anyone'} onChange={() => setExecutorMode('anyone')} /> <span>Anyone (permissionless){!pinned && <><br /><span className="faint">This build has no pinned K1 worker yet, so this is the default.</span></>}</span></label>
            <label className="radio"><input type="radio" checked={executorMode === 'custom'} onChange={() => setExecutorMode('custom')} /> Custom executor address</label>
            {executorMode === 'custom' && (
              <>
                {settings.customWorkers.filter((w) => w.executorAddress).map((w) => (
                  <button key={w.npub} type="button" className="btn btn-small" style={{ margin: '0 6px 6px 0' }} onClick={() => setCustomExecutor(w.executorAddress!)}>{w.label} (custom)</button>
                ))}
                <input className="input input-block mono" placeholder="0x…" value={customExecutor} onChange={(e) => setCustomExecutor(e.target.value)} aria-label="Custom executor address" />
                {isStarknetAddress(customExecutor) && <AddressBlock value={customExecutor} label="custom executor" />}
              </>
            )}
            <p className="field-hint">Only this address may run the plan's buys. You can change it later with set_executor. strkBTC always goes to your own wallet: there is no recipient field.</p>
          </fieldset>
          {errors.filter((m) => /slippage|fee|Window|Executor|address/i.test(m)).map((m) => <p key={m} className="error-text">{m}</p>)}
        </>
      )}

      {step === 4 && amountIn !== undefined && maxFee !== undefined && (
        <>
          <p className="muted" style={{ marginTop: 0 }}>Preview · nothing is signed yet</p>
          <div className="subcard">
            <div className="field-label" style={{ marginTop: 0 }}>Plan</div>
            {mode === 'interval' ? (
              <p style={{ margin: 0 }}>{usdc(amountIn)} every {formatInterval(interval)}, {count} times<br /><span className="muted small">First slot opens {formatDateTime(drafts[0].firstAt)}{firstMode === 'asap' ? ' (5 min after you opened this preview)' : ''} · window {formatInterval(windowSec)}</span></p>
            ) : (
              <p style={{ margin: 0 }}>{usdc(amountIn)} on {dates.length} dates: {drafts.map((d) => formatDateTime(d.firstAt)).join(', ')}</p>
            )}
            <p className="small" style={{ marginBottom: 0 }}>Max slippage {formatBps(slippage)} · Max fee per buy {usdc(maxFee)} · Executor: {executorLabel}</p>
          </div>
          <div className="subcard">
            <div className="field-label" style={{ marginTop: 0 }}>Totals</div>
            <dl className="facts">
              <div className="fact-row"><dt>Total USDC approved</dt><dd>{usdc(total)}</dd></div>
              <div className="fact-row"><dt>Allowance after approving</dt><dd>{usdc(approveTo)}<div className="faint">current {usdc(current)} + new {usdc(draftsTotal(thisBatch))}</div></dd></div>
              <div className="fact-row"><dt>Estimated cost per buy</dt><dd>≈ {usdc((amountIn * 13n) / 10_000n + maxFee)} ({formatPct(cost)})</dd></div>
              <div className="fact-row"><dt>Bitcoin miner fee</dt><dd>none now; once per sweep later</dd></div>
              <div className="fact-row"><dt>Oracle floor (from the registry)</dt><dd>
                {quote.loading ? 'Asking the registry…' : quote.q ? <>1 buy ≥ {formatSats(quote.q.minOut)} at {formatPrice(quote.q.btcPrice, quote.q.btcDecimals)}<div className="faint">fair {formatSats(quote.q.fairOut)}; the contract enforces this floor on every buy</div></> : quote.error ? <span className="warn-text">No oracle quote: {quote.error}</span> : '—'}
              </dd></div>
            </dl>
            {approveTo > POLICY.allowanceWarnAbove && <div className="notice-warn">The allowance after this transaction is above {formatUsdc(POLICY.allowanceWarnAbove)} USDC. The registry pulls only amount_in per due buy, but you may prefer fewer buys per plan and extending later.</div>}
          </div>
          {batches.length > 1 && <div className="notice-queued">Transaction {batch + 1} of {batches.length}: {thisBatch.length} plan{thisBatch.length > 1 ? 's' : ''}.</div>}
          {calls.length > 0 && <WalletCallsPreview calls={calls} />}
          <div className="subcard">
            <div className="field-label" style={{ marginTop: 0 }}>Before you confirm in the wallet, check that</div>
            <ul className="checklist">
              <li><label><input type="checkbox" /> call 1 "spender" and call 2 "to" are the same address and end in …{REGISTRY ? fullHex(REGISTRY).slice(-4) : ''}</label></li>
              <li><label><input type="checkbox" /> the approve amount is {usdc(approveTo)}</label></li>
              <li><label><input type="checkbox" /> there are exactly {calls.length} calls</label></li>
            </ul>
            <p className="small" style={{ margin: 0 }}>If anything differs, reject in the wallet. These boxes are a reading aid, not a safeguard: only your wallet shows what will really be signed.</p>
          </div>
          {address && executorMode === 'custom' && sameAddress(customExecutor, address) && <p className="faint">You named your own wallet as executor: only you can run these buys.</p>}
          {errors.map((m) => <p key={m} className="error-text">{m}</p>)}
          <TxOutcome tx={tx} />
          {done && <div className="notice-info"><span className="ok-text">Done.</span> The plan appears in the list once its PlanCreated event is read from the chain.</div>}
        </>
      )}

      <div className="dialog-actions">
        {step > 1 && !done && <button type="button" className="btn" disabled={txBusy(tx)} onClick={() => setStep((step - 1) as Step)}>Back</button>}
        {step < 4 && <button type="button" className="btn-primary" disabled={stepErrors(step).length > 0} onClick={() => goto((step + 1) as Step)}>{step === 3 ? 'Preview' : 'Next'}</button>}
        {step === 2 && <button type="button" className="btn" disabled={errors.length > 0} onClick={() => goto(4)}>Skip advanced</button>}
        {step === 4 && !done && (
          <button type="button" className="btn-primary" disabled={!canSign || errors.length > 0 || calls.length === 0 || txBusy(tx)} onClick={() => void sign()}>
            {!address ? 'Connect wallet first' : tx.phase === 'waiting' ? 'Waiting for wallet…' : batches.length > 1 ? `Approve in wallet (${batch + 1} of ${batches.length})` : 'Approve in wallet'}
          </button>
        )}
        {done && <button type="button" className="btn-primary" onClick={() => (clearTx(), onClose())}>Close</button>}
      </div>
    </section>
  )
}
