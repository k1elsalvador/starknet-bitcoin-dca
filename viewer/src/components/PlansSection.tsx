import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useApp } from '../app/AppContext'
import { REGISTRY, txUrl } from '../lib/config'
import { stopEverythingCalls } from '../lib/calls'
import type { ExecutedRow } from '../lib/chain'
import { authorizedTotal, isLive, planStatus, slotAt, vsOracle, type PlanView } from '../lib/model'
import { formatAgo, formatCountdown, formatDate, formatDateTime, formatInterval, formatPct, formatPrice, formatSats, parseUsdc, shortHex, usdc } from '../lib/units'
import { askJobStatus, classifyError, errorLead, type AskState, type JobStatusResult } from '../lib/worker'
import { Badge, History, rowKey, useVerification } from './History'
import { ExternalLink, Menu, Modal, Pill, TwoPressButton, useNow } from './kit'
import { PlanActionDialog, type ActionKind } from './PlanActions'
import { executorText, runBy } from './planText'
import { PlanWizard, useWorkerFee } from './PlanWizard'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'
import { funding } from './WalletSection'
import { isPhone } from '../lib/wallet'

/** Middle column: the plans, what is approved, and a summary of the buys (UX v2 §4, middle). */
export function PlansSection() {
  const { owner, readOnly, address, ownerState, ownerError, ownerLoading, balances, canSign, connect, wrongChain, walletState } = useApp()
  const now = useNow(15_000)
  const [wizard, setWizard] = useState(false)
  const [stopOpen, setStopOpen] = useState(false)
  const views = useMemo(() => ownerState?.views ?? [], [ownerState])
  const funded = balances ? (balances.usdc < balances.allowance ? balances.usdc : balances.allowance) : undefined
  const live = views.filter(isLive)
  const past = views.filter((v) => !isLive(v))
  const f = funding(balances, views)
  const sorted = [...live].sort((a, b) => {
    const sa = planStatus(a, now, funded), sb = planStatus(b, now, funded)
    if (sa.due !== sb.due) return sa.due ? -1 : 1
    if (a.plan.paused !== b.plan.paused) return a.plan.paused ? 1 : -1
    return (sa.nextBuy ?? Infinity) - (sb.nextBuy ?? Infinity)
  })

  if (wizard) return <PlanWizard onClose={() => setWizard(false)} />

  // Funded buys per plan: the lower of balance and allowance, spent in the order buys come due.
  const fundedBuys = new Map<bigint, number>()
  let pool = funded
  for (const v of sorted) {
    if (pool === undefined) break
    const n = Number(pool / v.plan.amountIn) < v.plan.remaining ? Number(pool / v.plan.amountIn) : v.plan.remaining
    fundedBuys.set(v.plan.id, n)
    pool -= v.plan.amountIn * BigInt(n)
  }

  return (
    <>
      <div className="col-head">
        <h2 className="col-title" id="plans-h">Plans</h2>
        {owner && !readOnly && views.length > 0 && <button type="button" className="btn-primary btn-small" disabled={!canSign} onClick={() => setWizard(true)}>+ New plan</button>}
      </div>
      {ownerError && <p className="error-text">Could not read plans from the chain: {ownerError}</p>}
      {owner && !ownerState && ownerLoading && <p className="muted">Reading plans from the chain…</p>}

      {(!owner || (ownerState && views.length === 0)) && (
        <div>
          {readOnly && owner ? (
            <p className="muted">This address has no plans.</p>
          ) : (
            <>
              <p style={{ marginTop: 0 }}><strong>Buy bitcoin with USDC on a schedule.</strong></p>
              <p className="muted">A plan buys strkBTC with a fixed amount of your USDC, for example every week. The USDC stays in your wallet until each buy, and the bitcoin always goes to your own wallet. Pause or cancel any time.</p>
              {!address && walletState === 'none'
                ? <p className="small"><strong>{isPhone() ? 'Open this page in your wallet app to create a plan' : 'Install a Starknet wallet to create a plan'}</strong> (see the USDC area), or watch an address to look around.</p>
                : <button type="button" className="btn-primary" disabled={!!address && (wrongChain || !canSign)} onClick={() => (address ? setWizard(true) : void connect())}>{address ? 'Create your first plan' : 'Connect wallet to create a plan'}</button>}
              {address && wrongChain && <p className="field-hint">Switch your wallet to the app's network first.</p>}
              <p className="faint">Nothing is signed until the last step. Takes about a minute.</p>
            </>
          )}
        </div>
      )}

      {ownerState && views.length > 0 && (
        <>
          {live.length > 0 && (
            <p className="summary-line">
              <strong>{usdc(authorizedTotal(views))}</strong> approved · {live.reduce((s, v) => s + v.plan.remaining, 0)} buys left
              {f && (f.full ? <> · <span className="ok-text"><span className="dot dot-green" aria-hidden="true" /> fully funded</span></> : <> · <span className="warn-text"><span className="dot dot-gold" aria-hidden="true" /> covers {f.covered}</span></>)}
            </p>
          )}
          {live.length === 0 && <p className="muted">No active plan.{!readOnly && ' Start a new one any time.'}</p>}
          {live.length > 0 && <ProgressLegend />}

          <div className="plans">
            {sorted.map((v) => <PlanCard key={v.plan.id.toString()} v={v} now={now} funded={funded} fundedBuys={fundedBuys.get(v.plan.id)} executed={ownerState.executed} />)}
          </div>

          <BuysSummary rows={ownerState.executed} views={views} now={now} />

          {past.length > 0 && (
            <details className="past">
              <summary>Past plans ({past.length})</summary>
              <div className="plans" style={{ marginTop: 8 }}>
                {past.map((v) => <PlanCard key={v.plan.id.toString()} v={v} now={now} funded={funded} executed={ownerState.executed} />)}
              </div>
            </details>
          )}
          {!readOnly && live.length > 0 && <div style={{ marginTop: 12 }}><button type="button" className="btn-link danger-link" onClick={() => setStopOpen(true)}>Stop everything</button></div>}
        </>
      )}

      {stopOpen && <StopEverythingDialog onClose={() => setStopOpen(false)} views={live} />}
    </>
  )
}

/** Block timestamp for one row (the event carries a block number, not a time). */
function useBlockTime(block: number | undefined): number | undefined {
  const { chain } = useApp()
  const [t, setT] = useState<number>()
  useEffect(() => {
    if (block === undefined) return
    let cancelled = false
    chain.any<{ timestamp: number }>('starknet_getBlockWithTxHashes', { block_id: { block_number: block } }).then((h) => !cancelled && setT(h.timestamp)).catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [chain, block])
  return t
}

/** Buys: totals, the last buy with its on-chain verification, and the full history one click away. */
function BuysSummary({ rows, views, now }: { rows: ExecutedRow[]; views: PlanView[]; now: number }) {
  const [full, setFull] = useState(false)
  const last = rows[0]
  const lastRows = useMemo(() => (last ? [last] : []), [last])
  const results = useVerification(lastRows)
  const lastTime = useBlockTime(last?.block)
  const totIn = rows.reduce((s, r) => s + r.ev.amountIn, 0n)
  const totSwap = rows.reduce((s, r) => s + r.ev.swapIn, 0n)
  const totOut = rows.reduce((s, r) => s + r.ev.amountOut, 0n)
  const avg = totOut > 0n ? formatPrice((totSwap * 10n ** 10n) / totOut, 8) : undefined
  if (!last) {
    return (
      <div className="box">
        <div className="box-head"><strong>Buys</strong></div>
        <p className="muted small" style={{ margin: 0 }}>No buys yet. The first one runs when its slot opens.</p>
      </div>
    )
  }
  const delta = vsOracle(last.ev)
  return (
    <div className="box">
      <div className="box-head">
        <strong>Buys</strong>
        <button type="button" className="btn-link" onClick={() => setFull(true)}>Full history ({rows.length})</button>
      </div>
      <p className="small" style={{ margin: '2px 0 8px' }}>{rows.length} buy{rows.length === 1 ? '' : 's'} · {usdc(totIn)} → {formatSats(totOut)}{avg && <> · avg {avg}</>}</p>
      <div className="last-buy">
        <div className="row-between">
          <span className="small muted">Last buy · {lastTime ? formatDateTime(lastTime) : last.block !== undefined ? `block ${last.block}` : 'pending'}</span>
          <Badge r={results[rowKey(last)]} />
        </div>
        <div><strong>{usdc(last.ev.amountIn)} → {formatSats(last.ev.amountOut)}</strong></div>
        <div className="faint">
          {last.ev.amountOut > 0n && <>{formatPrice((last.ev.swapIn * 10n ** 10n) / last.ev.amountOut, 8)}</>}
          {delta !== undefined && <> · {formatPct(delta, true)} vs oracle</>} · fee {usdc(last.ev.workerFee)} · <ExternalLink href={txUrl(last.txHash)}><span className="mono">{shortHex(last.txHash)}</span></ExternalLink>
        </div>
      </div>
      {full && (
        <Modal title="Buy history" subtitle="Every buy, read from the registry's events and checked against receipts from two RPC operators." onClose={() => setFull(false)} wide>
          <History rows={rows} views={views} now={now} />
          <div className="dialog-actions"><button type="button" className="btn" onClick={() => setFull(false)}>Close</button></div>
        </Modal>
      )}
    </div>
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

function PlanCard({ v, now, funded, fundedBuys, executed }: { v: PlanView; now: number; funded?: bigint; fundedBuys?: number; executed: ExecutedRow[] }) {
  const { readOnly, settings, workers, registry, canSign, owner } = useApp()
  const params = useParams()
  const ref = useRef<HTMLDivElement>(null)
  const highlighted = params.id !== undefined && params.id === v.plan.id.toString()
  const [open, setOpen] = useState(highlighted)
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlighted])
  const [action, setAction] = useState<ActionKind>()
  const [hint, setHint] = useState<{ ask: AskState; result?: JobStatusResult; worker?: string }>({ ask: { kind: 'idle' } })
  const workerFee = useWorkerFee()
  const p = v.plan
  const st = planStatus(v, now, funded)
  const last = executed.find((r) => r.ev.planId === p.id)
  const live = isLive(v)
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

  const when = !live ? null
    : p.paused ? 'Paused'
    : st.due ? `Due now · window closes ${formatCountdown(slot.slot + p.window - now)}`
    : st.nextBuy !== null ? `Next buy ${formatCountdown(st.nextBuy - now)}`
    : null

  return (
    <div ref={ref} className={`plan-card${highlighted ? ' highlight' : ''}`} id={`plan-${p.id}`}>
      <div className="row-between">
        <span className="plan-title">{usdc(p.amountIn)} every {formatInterval(p.interval)}</span>
        <Pill tone={st.tone} dot>{st.label}</Pill>
      </div>
      <PlanProgress done={v.executions} funded={live ? fundedBuys ?? 0 : 0} approved={live ? p.remaining - (fundedBuys ?? 0) : 0} unknownFunding={live && fundedBuys === undefined} />
      {when && <div className="small">{when}</div>}
      {st.note && st.label !== 'Paused' && <div className="small muted">{st.note}{st.label === 'Missed slot' && st.nextBuy ? ` Next: ${formatDateTime(st.nextBuy)}.` : ''}</div>}
      {last && <div className="small">Last: {usdc(last.ev.amountIn)} → {formatSats(last.ev.amountOut)}</div>}
      <div className="small muted">Run by {runBy(p.allowedExecutor, owner, readOnly, settings.customWorkers)}</div>

      {p.maxWorkerFee === 0n && live && <p className="warn-text small">Max fee per buy is 0: a worker that charges a fee will not run this plan.</p>}
      {st.due && dueFor > 3600 && <div className="notice-warn">A buy has been due for {formatAgo(dueFor).replace(' ago', '')} and nothing ran. Anyone allowed can execute a due plan; your USDC stays in your wallet meanwhile.</div>}
      {blockedFee && !readOnly && (
        <div className="notice-warn">
          {hint.worker} wants {suggested !== undefined ? `at least ${usdc(suggested)}` : 'a higher fee'} per buy; this plan allows {usdc(p.maxWorkerFee)}. Nothing is charged while the plan is blocked.
          <div style={{ marginTop: 6 }}><button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction('raiseFee')}>Raise max fee to {usdc(suggested ?? 100_000n)}</button></div>
        </div>
      )}

      <div className="plan-actions">
        {live && !readOnly && (
          <>
            <button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction(p.paused ? 'resume' : 'pause')}>{p.paused ? 'Resume' : 'Pause'}</button>
            <button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setAction('extend')}>Add buys</button>
          </>
        )}
        <button type="button" className="btn-link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
        <span style={{ flex: 1 }} />
        {live && !readOnly && (
          <Menu label={`Plan #${p.id} options`} items={[
            { label: 'Limits (slippage, fee, window)', onClick: () => setAction('limits'), disabled: !canSign },
            { label: 'Who runs it (executor)', onClick: () => setAction('executor'), disabled: !canSign },
            { label: 'Set number of buys', onClick: () => setAction('extend'), disabled: !canSign },
            { label: 'Cancel plan', onClick: () => setAction('cancel'), disabled: !canSign, danger: true },
          ]} />
        )}
      </div>

      {open && (
        <dl className="facts small plan-details">
          <div className="fact-row"><dt>Plan</dt><dd>#{p.id.toString()}{v.created?.firstAt ? ` · first slot ${formatDate(v.created.firstAt)}` : ''}</dd></div>
          {live && st.nextBuy !== null && !p.paused && <div className="fact-row"><dt>{st.due ? 'Due since' : 'Next buy'}</dt><dd>{formatDateTime(st.due ? slot.slot : st.nextBuy)}</dd></div>}
          {live && <div className="fact-row"><dt>Window</dt><dd>{formatInterval(p.window)} after each slot</dd></div>}
          <div className="fact-row"><dt>Limits</dt><dd>slippage ≤ {p.maxSlippageBps} bps · max fee per buy {usdc(p.maxWorkerFee)}{workerFee.fee !== undefined && <span className="faint"> (worker asks {usdc(workerFee.fee)})</span>}</dd></div>
          <div className="fact-row"><dt>Executor</dt><dd className="small">{executorText(p.allowedExecutor, settings.customWorkers)}</dd></div>
          {last && <div className="fact-row"><dt>Last buy</dt><dd>{usdc(last.ev.amountIn)} → {formatSats(last.ev.amountOut)} · fee {usdc(last.ev.workerFee)}</dd></div>}
          {live && workers.length > 0 && (
            <div className="fact-row"><dt>Worker says</dt><dd>
              {hint.ask.kind === 'idle' && <button type="button" className="btn-link" onClick={() => void askWorker()}>Ask {workers[0].ref.label}</button>}
              {hint.ask.kind === 'asking' && <span><span className="dot dot-gold dot-pulse" aria-hidden="true" /> Asking…</span>}
              {hint.ask.kind === 'no_answer' && <span>No answer yet; this says nothing about the plan, which lives on the chain. <button type="button" className="btn-link" onClick={() => void askWorker()}>Ask again</button></span>}
              {hint.ask.kind === 'error' && <span className="warn-text">{errorLead(hint.ask.code)} <span className="faint">{hint.ask.message}</span></span>}
              {hint.result && <span>{hint.result.state}{hint.result.nextAt ? `, next ${formatDateTime(hint.result.nextAt)}` : ''}{hint.result.blockedReason ? ` · blocked: ${hint.result.blockedReason}` : ''}</span>}
            </dd></div>
          )}
        </dl>
      )}
      {action && <PlanActionDialog plan={p} kind={action} suggestedFee={action === 'raiseFee' ? suggested ?? 100_000n : undefined} onClose={() => setAction(undefined)} />}
    </div>
  )
}

const PI = { done: '✓', funded: '', approved: '' } as const

export function ProgressLegend() {
  return (
    <div className="progress-legend" aria-hidden="true">
      <span><span className="pi pi-done">{PI.done}</span>bought</span>
      <span><span className="pi pi-funded" />funded (your USDC covers it)</span>
      <span><span className="pi pi-approved" />approved, not funded yet</span>
    </div>
  )
}

/**
 * One icon per buy: bought, funded (balance and allowance cover it) or only approved. Shape and fill
 * differ, not just colour; a text line says the same. Long plans show the last 8 bought and up to 16 ahead.
 */
export function PlanProgress({ done, funded, approved, unknownFunding }: { done: number; funded: number; approved: number; unknownFunding?: boolean }) {
  const doneShown = Math.min(done, 8)
  const ahead = Math.max(0, Math.min(funded + approved, 24 - doneShown))
  const icons: ('done' | 'funded' | 'approved')[] = [
    ...Array<'done'>(doneShown).fill('done'),
    ...Array.from({ length: ahead }, (_, i) => (i < funded ? 'funded' : 'approved') as 'funded' | 'approved'),
  ]
  const moreAhead = funded + approved - ahead
  const label = `${done} bought${funded + approved > 0 ? unknownFunding ? `, ${funded + approved} to go` : `, ${funded} funded, ${approved} not funded yet` : ''}`
  if (done + funded + approved === 0) return null
  return (
    <div>
      <div className="progress" role="img" aria-label={label} title={label}>
        {done > doneShown && <span className="pi pi-more">+{done - doneShown} ✓</span>}
        {icons.map((k, i) => <span key={i} className={`pi pi-${unknownFunding && k !== 'done' ? 'approved' : k}`}>{k === 'done' ? PI.done : ''}</span>)}
        {moreAhead > 0 && <span className="pi pi-more">+{moreAhead}</span>}
      </div>
      <div className="small muted">{label}</div>
    </div>
  )
}
