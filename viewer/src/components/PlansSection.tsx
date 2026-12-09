import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useApp } from '../app/AppContext'
import { REGISTRY } from '../lib/config'
import { stopEverythingCalls } from '../lib/calls'
import type { ExecutedRow } from '../lib/chain'
import { authorizedTotal, eligibleNow, fundedAmount, isLive, planStatus, slotAt, vsOracle, type PlanView } from '../lib/model'
import { formatAgo, formatCountdown, formatDate, formatDateTime, formatInterval, formatPct, formatSats, isStarknetAddress, usdc } from '../lib/units'
import { askJobStatus, classifyError, errorLead, type AskState, type JobStatusResult } from '../lib/worker'
import { History } from './History'
import { Modal, Pill, TwoPressButton, useNow } from './kit'
import { PlanActionDialog, type ActionKind } from './PlanActions'
import { executorText } from './planText'
import { PlanWizard, useWorkerFee } from './PlanWizard'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'
import { WorkerPanel } from './WorkerPanel'
import { parseUsdc } from '../lib/units'

export function PlansSection() {
  const { owner, readOnly, address, ownerState, ownerError, ownerLoading, balances, canSign, connect, wrongChain, setViewOnly } = useApp()
  const now = useNow(15_000)
  const [wizard, setWizard] = useState(false)
  const [stopOpen, setStopOpen] = useState(false)
  const [viewInput, setViewInput] = useState<string>()
  const views = useMemo(() => ownerState?.views ?? [], [ownerState])
  const funded = balances ? fundedAmount(balances.usdc, balances.allowance) : undefined
  const live = views.filter(isLive)
  const past = views.filter((v) => !isLive(v))
  const authorized = authorizedTotal(views)
  const eligible = eligibleNow(views, now)
  const dueCount = live.filter((v) => !v.plan.paused && slotAt(v.plan, now).open).length
  const sorted = [...live].sort((a, b) => {
    const sa = planStatus(a, now, funded), sb = planStatus(b, now, funded)
    if (sa.due !== sb.due) return sa.due ? -1 : 1
    if (a.plan.paused !== b.plan.paused) return a.plan.paused ? 1 : -1
    return (sa.nextBuy ?? Infinity) - (sb.nextBuy ?? Infinity)
  })
  const startLabel = !address ? 'Connect wallet to start' : 'Create your first authorization'

  return (
    <section className="card" id="plans" aria-labelledby="plans-h">
      <h2 className="section-title" id="plans-h"><span className="section-tag">(b)</span> Authorizations</h2>
      {ownerError && <p className="error-text">Could not read plans from the chain: {ownerError}</p>}
      {owner && !ownerState && ownerLoading && <p className="muted">Reading plans from the chain…</p>}

      {(!owner || (ownerState && views.length === 0)) && (
        <div>
          <p style={{ marginTop: 0 }}><strong>No authorizations yet</strong></p>
          <p className="muted">An authorization lets the registry buy strkBTC with a fixed amount of your USDC on a schedule. You can pause or cancel it at any time; your USDC stays in your wallet until each buy, and the strkBTC always goes to your own wallet.</p>
          {!readOnly || !owner ? (
            <button type="button" className="btn-primary" disabled={!!address && (wrongChain || !canSign)} onClick={() => (address ? setWizard(true) : void connect())}>{startLabel}</button>
          ) : null}
          {address && wrongChain && <p className="field-hint">Switch your wallet to the app's network first.</p>}
          <p className="faint">Nothing is signed until the last step. Takes about a minute.</p>
        </div>
      )}

      {ownerState && views.length > 0 && (
        <>
          <div className="stat-grid">
            <div className="stat"><div className="stat-label">Authorized</div><div className="stat-value">{usdc(authorized)}</div><div className="stat-note">{live.reduce((s, v) => s + v.plan.remaining, 0)} buys left in live plans</div></div>
            <div className="stat"><div className="stat-label">Eligible now</div><div className="stat-value">{usdc(eligible)}</div><div className="stat-note">{dueCount} buy{dueCount === 1 ? '' : 's'} due</div></div>
            <div className="stat"><div className="stat-label">Funded</div><div className="stat-value">{funded !== undefined ? usdc(funded) : '—'}</div><div className="stat-note">lower of balance and allowance</div></div>
          </div>
          {funded !== undefined && authorized > funded && (
            <div className="notice-warn">Authorized exceeds funded by {usdc(authorized - funded)}. Buys beyond that will be skipped until you add USDC or raise the allowance. Nothing is lost.</div>
          )}
          {!readOnly && (
            <div className="row-between" style={{ marginTop: 12 }}>
              <button type="button" className="btn-primary" disabled={!canSign} onClick={() => setWizard(true)}>+ New authorization</button>
              {live.length > 0 && <button type="button" className="btn-outline-danger" onClick={() => setStopOpen(true)}>Stop everything</button>}
            </div>
          )}
          {readOnly && <p className="faint">Read-only view. Connect this wallet to manage these plans.</p>}

          <div className="plans" style={{ marginTop: 16 }}>
            {sorted.map((v) => <PlanCard key={v.plan.id.toString()} v={v} now={now} funded={funded} executed={ownerState.executed} />)}
          </div>
          {past.length > 0 && (
            <details style={{ marginTop: 16 }}>
              <summary>Past plans ({past.length})</summary>
              <div className="plans" style={{ marginTop: 8 }}>
                {past.map((v) => <PlanCard key={v.plan.id.toString()} v={v} now={now} funded={funded} executed={ownerState.executed} />)}
              </div>
            </details>
          )}
        </>
      )}

      {!address && (
        <p className="small" style={{ marginTop: 16 }}>
          Have plans on another device?{' '}
          {viewInput === undefined ? (
            <button type="button" className="btn-link" onClick={() => setViewInput('')}>View plans for an address</button>
          ) : (
            <span className="row" style={{ marginTop: 6 }}>
              <input className="input mono" style={{ flex: 1, minWidth: 220 }} placeholder="0x… owner address" value={viewInput} onChange={(e) => setViewInput(e.target.value)} aria-label="Owner address" />
              <button type="button" className="btn btn-small" disabled={!isStarknetAddress(viewInput)} onClick={() => (setViewOnly(viewInput.trim()), setViewInput(undefined))}>View</button>
            </span>
          )}
        </p>
      )}

      {ownerState && views.length > 0 && <History rows={ownerState.executed} views={views} now={now} />}
      <WorkerPanel />

      {wizard && <PlanWizard onClose={() => setWizard(false)} />}
      {stopOpen && <StopEverythingDialog onClose={() => setStopOpen(false)} views={live} />}
    </section>
  )
}

function StopEverythingDialog({ views, onClose }: { views: PlanView[]; onClose: () => void }) {
  const { info, send, tx, canSign, clearTx } = useApp()
  useEffect(() => clearTx(), [clearTx])
  const calls = info && REGISTRY ? stopEverythingCalls(info.tokenIn, REGISTRY) : []
  const close = () => (clearTx(), onClose())
  return (
    <Modal title="Stop everything" subtitle="One transaction: revoke_all() makes every plan of this wallet unusable for ever, and approve(registry, 0) removes the USDC allowance. Use it if anything looks wrong." onClose={close}>
      <p>Affects {views.length} live plan{views.length === 1 ? '' : 's'}. Already-bought strkBTC stays in your wallet. Revoked plans cannot be resumed; create new ones if you want to continue later. A buy already in flight may still complete.</p>
      <WalletCallsPreview calls={calls} />
      <TxOutcome tx={tx} />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>{tx.phase === 'accepted' ? 'Close' : 'Back'}</button>
        {tx.phase !== 'accepted' && <TwoPressButton label="Stop everything" confirmLabel="Confirm: revoke all and set allowance to 0" disabled={!canSign || txBusy(tx) || calls.length === 0} onConfirm={() => void send(calls, 'Stop everything')} />}
      </div>
    </Modal>
  )
}

function PlanCard({ v, now, funded, executed }: { v: PlanView; now: number; funded?: bigint; executed: ExecutedRow[] }) {
  const { readOnly, settings, workers, registry, canSign } = useApp()
  const params = useParams()
  const ref = useRef<HTMLDivElement>(null)
  const highlighted = params.id !== undefined && params.id === v.plan.id.toString()
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlighted])
  const [action, setAction] = useState<ActionKind>()
  const [hint, setHint] = useState<{ ask: AskState; result?: JobStatusResult; worker?: string }>({ ask: { kind: 'idle' } })
  const workerFee = useWorkerFee()
  const p = v.plan
  const st = planStatus(v, now, funded)
  const last = executed.find((r) => r.ev.planId === p.id)
  const delta = last ? vsOracle(last.ev) : undefined
  const live = isLive(v)
  const fullCount = v.created?.remaining
  const slot = slotAt(p, now)
  const dueFor = st.due ? now - slot.slot : 0

  async function askWorker() {
    const w = workers[0]
    if (!w || !registry) return
    setHint({ ask: { kind: 'asking', since: Date.now() }, worker: w.ref.label })
    try {
      const result = await askJobStatus(w.ref, registry, p.id)
      setHint({ ask: { kind: 'answered', at: Date.now() }, result, worker: w.ref.label })
    } catch (e) {
      setHint({ ask: classifyError(e), worker: w.ref.label })
    }
  }
  const blockedFee = hint.result?.blockedReason?.includes('fee_too_low') || (hint.ask.kind === 'error' && hint.ask.code === 'fee_too_low')
  const askedFee = hint.result?.blockedReason ? parseUsdc((/(\d+(?:\.\d{1,6})?)\s*USDC/.exec(hint.result.blockedReason) ?? [])[1] ?? '') : undefined
  const suggested = askedFee ?? workerFee.fee

  return (
    <div ref={ref} className={`plan-card${highlighted ? ' highlight' : ''}`} id={`plan-${p.id}`}>
      <div className="row-between">
        <span className="plan-title">{usdc(p.amountIn)} every {formatInterval(p.interval)}</span>
        <Pill tone={st.tone} dot>{st.label}</Pill>
      </div>
      <div className="muted small">
        Plan #{p.id.toString()} · {p.remaining} {fullCount ? `of ${fullCount} ` : ''}left{v.created?.firstAt ? ` · first slot ${formatDate(v.created.firstAt)}` : ''}
      </div>
      {st.note && <p className="small" style={{ margin: '6px 0' }}>{st.note}{st.label === 'Missed slot' && st.nextBuy ? ` Next: ${formatDateTime(st.nextBuy)}.` : ''}</p>}
      <dl className="facts small">
        {live && st.nextBuy !== null && !p.paused && <div className="fact-row"><dt>{st.due ? 'Due since' : 'Next buy'}</dt><dd>{st.due ? `${formatDateTime(slot.slot)} (window closes ${formatCountdown(slot.slot + p.window - now)})` : `${formatCountdown(st.nextBuy - now)} (${formatDateTime(st.nextBuy)})`}</dd></div>}
        {live && <div className="fact-row"><dt>Window</dt><dd>{formatInterval(p.window)} after each slot</dd></div>}
        <div className="fact-row"><dt>Limits</dt><dd>slippage ≤ {p.maxSlippageBps} bps · max fee per buy {usdc(p.maxWorkerFee)}{workerFee.fee !== undefined && <span className="faint"> (worker asks {usdc(workerFee.fee)})</span>}</dd></div>
        <div className="fact-row"><dt>Executor</dt><dd className="small">{executorText(p.allowedExecutor, settings.customWorkers)}</dd></div>
        {last && (
          <div className="fact-row"><dt>Last buy</dt><dd>{usdc(last.ev.amountIn)} → {formatSats(last.ev.amountOut)}{delta !== undefined && <span className="faint"> · {formatPct(delta, true)} vs oracle</span>}<span className="faint"> · fee {usdc(last.ev.workerFee)}</span></dd></div>
        )}
      </dl>
      {p.maxWorkerFee === 0n && live && <p className="warn-text small">Max fee per buy is 0: a worker that charges a fee will not run this plan.</p>}
      {st.due && dueFor > 3600 && <div className="notice-warn">A buy has been due for {formatAgo(dueFor).replace(' ago', '')} and nothing ran. Anyone allowed can execute a due plan; your USDC stays in your wallet meanwhile.</div>}

      {live && workers.length > 0 && (
        <div className="small" style={{ marginTop: 6 }}>
          <span className="muted">Worker (worker says): </span>
          {hint.ask.kind === 'idle' && <button type="button" className="btn-link" onClick={() => void askWorker()}>Ask {workers[0].ref.label}</button>}
          {hint.ask.kind === 'asking' && <span><span className="dot dot-gold dot-pulse" aria-hidden="true" /> Asking…</span>}
          {hint.ask.kind === 'no_answer' && <span>No answer yet. This says nothing about your plan, which lives on the chain. <button type="button" className="btn-link" onClick={() => void askWorker()}>Ask again</button></span>}
          {hint.ask.kind === 'error' && <span className="warn-text">{errorLead(hint.ask.code)} <span className="faint">{hint.ask.message}</span></span>}
          {hint.result && <span>{hint.result.state}{hint.result.nextAt ? `, next ${formatDateTime(hint.result.nextAt)}` : ''}{hint.result.blockedReason ? ` · blocked: ${hint.result.blockedReason}` : ''}</span>}
        </div>
      )}
      {blockedFee && !readOnly && (
        <div className="notice-warn">
          {hint.worker} wants {suggested !== undefined ? `at least ${usdc(suggested)}` : 'a higher fee'} per buy; this plan allows {usdc(p.maxWorkerFee)}. Nothing is charged while the plan is blocked. Missed slots are skipped, not lost. Anyone allowed may still execute at the current cap.
          <div style={{ marginTop: 6 }}><button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction('raiseFee')}>Raise max fee to {usdc(suggested ?? 100_000n)}</button></div>
        </div>
      )}

      {live && !readOnly && (
        <div className="plan-actions">
          <button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction(p.paused ? 'resume' : 'pause')}>{p.paused ? 'Resume' : 'Pause'}</button>
          <button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction('extend')}>Extend</button>
          <button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction('limits')}>Limits</button>
          <button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction('executor')}>Executor</button>
          <button type="button" className="btn-outline-danger btn-small" disabled={!canSign} onClick={() => setAction('cancel')}>Cancel</button>
        </div>
      )}
      {action && <PlanActionDialog plan={p} kind={action} suggestedFee={action === 'raiseFee' ? suggested ?? 100_000n : undefined} onClose={() => setAction(undefined)} />}
    </div>
  )
}
