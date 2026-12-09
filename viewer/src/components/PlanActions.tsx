import { useEffect, useState } from 'react'
import type { Call } from 'starknet'
import { useApp } from '../app/AppContext'
import { DEFAULT_WORKER, POLICY, REGISTRY } from '../lib/config'
import { cancelCalls, extendCalls, pausePlanCall, resumePlanCall, setExactCalls, setExecutorCall, setLimitsCall } from '../lib/calls'
import type { Plan } from '../lib/model'
import { formatInterval, formatUsdc, isStarknetAddress, isZero, parseUsdc, reducedLabel, usdc } from './planText'
import { AddressBlock, Modal, TwoPressButton } from './kit'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'

export type ActionKind = 'pause' | 'resume' | 'extend' | 'limits' | 'executor' | 'cancel' | 'raiseFee'

export function PlanActionDialog({ plan, kind, suggestedFee, onClose }: { plan: Plan; kind: ActionKind; suggestedFee?: bigint; onClose: () => void }) {
  const { send, tx, canSign, clearTx, balances, info } = useApp()
  useEffect(() => clearTx(), [clearTx])
  const allowance = balances?.allowance ?? 0n
  const token = info?.tokenIn ?? '0x0'
  const reg = REGISTRY ?? '0x0'

  const [nText, setNText] = useState('4')
  const [extendMode, setExtendMode] = useState<'add' | 'exact'>('add')
  const [slipText, setSlipText] = useState(String(plan.maxSlippageBps))
  const [feeText, setFeeText] = useState(formatUsdc(suggestedFee ?? plan.maxWorkerFee))
  const [winText, setWinText] = useState(String(plan.window / 60))
  const [execMode, setExecMode] = useState<'pinned' | 'anyone' | 'custom'>(isZero(plan.allowedExecutor) ? 'anyone' : DEFAULT_WORKER.executorAddress && BigInt(DEFAULT_WORKER.executorAddress) === BigInt(plan.allowedExecutor) ? 'pinned' : 'custom')
  const [execText, setExecText] = useState(isZero(plan.allowedExecutor) ? '' : plan.allowedExecutor)
  const [reduce, setReduce] = useState(true)

  const n = Number(nText)
  const nOk = Number.isInteger(n) && (extendMode === 'add' ? n >= 1 : n >= 0) && n <= POLICY.maxCount
  const slip = Number(slipText)
  const fee = parseUsdc(feeText)
  const win = Math.round(Number(winText) * 60)
  const feeCap = plan.amountIn / 10n < POLICY.maxWorkerFeeCap ? plan.amountIn / 10n : POLICY.maxWorkerFeeCap
  const limitsErr: string[] = []
  if (!Number.isInteger(slip) || slip < POLICY.slippageRange[0] || slip > POLICY.slippageRange[1]) limitsErr.push(`Max slippage must be ${POLICY.slippageRange[0]}–${POLICY.slippageRange[1]} bps.`)
  if (fee === undefined || fee > feeCap) limitsErr.push(`Max fee per buy must be at most ${formatUsdc(feeCap)} USDC.`)
  if (!Number.isInteger(win) || win < POLICY.minWindow || win > plan.interval) limitsErr.push(`Window must be between 5 min and ${formatInterval(plan.interval)}.`)
  const executor = execMode === 'pinned' && DEFAULT_WORKER.executorAddress ? DEFAULT_WORKER.executorAddress : execMode === 'anyone' ? '0x0' : execText.trim()
  const execOk = execMode !== 'custom' || isStarknetAddress(execText)

  let title = ''
  let body: React.ReactNode = null
  let calls: Call[] = []
  let valid = true
  switch (kind) {
    case 'pause':
    case 'resume':
      title = kind === 'pause' ? `Pause plan #${plan.id}` : `Resume plan #${plan.id}`
      body = <p>{kind === 'pause' ? 'Pausing stops buys immediately. The schedule keeps counting; buys that fall in the pause are skipped, not saved up.' : 'Buys resume at the next open slot. Slots that passed during the pause were skipped.'}</p>
      calls = [kind === 'pause' ? pausePlanCall(reg, plan.id) : resumePlanCall(reg, plan.id)]
      break
    case 'extend': {
      title = `More buys for plan #${plan.id}`
      valid = nOk
      const newRemaining = extendMode === 'add' ? plan.remaining + (nOk ? n : 0) : nOk ? n : plan.remaining
      calls = nOk ? (extendMode === 'add' ? extendCalls(token, reg, plan.id, plan.amountIn, n, allowance) : setExactCalls(token, reg, plan.id, plan.amountIn, plan.remaining, n, allowance)) : []
      const approveTo = calls.find((c) => c.entrypoint === 'approve')
      body = (
        <>
          <div className="segmented" role="group" aria-label="Mode">
            <button type="button" aria-pressed={extendMode === 'add'} onClick={() => setExtendMode('add')}>Add buys</button>
            <button type="button" aria-pressed={extendMode === 'exact'} onClick={() => setExtendMode('exact')}>Set exactly</button>
          </div>
          <label className="field-label" htmlFor="pa-n">{extendMode === 'add' ? 'Add' : 'Remaining buys'}</label>
          <div className="row"><input id="pa-n" className="input input-num" inputMode="numeric" value={nText} onChange={(e) => setNText(e.target.value)} /> <span className="unit">buys</span></div>
          {!nOk && <p className="error-text">Enter a whole number{extendMode === 'add' ? ' of 1 or more' : ''}.</p>}
          {nOk && (
            <p>Authorized becomes {newRemaining} × {usdc(plan.amountIn)} = {usdc(plan.amountIn * BigInt(newRemaining))}. {approveTo && <>Allowance after approving: {usdc(BigInt((approveTo.calldata as string[])[1]))} (current {usdc(allowance)}).</>}</p>
          )}
        </>
      )
      break
    }
    case 'limits':
    case 'raiseFee':
      title = kind === 'raiseFee' ? `Raise the max fee of plan #${plan.id}` : `Limits of plan #${plan.id}`
      valid = limitsErr.length === 0
      calls = valid && fee !== undefined ? [setLimitsCall(reg, plan.id, slip, fee, win)] : []
      body = (
        <>
          <label className="field-label" htmlFor="pa-slip">Max slippage vs oracle</label>
          <div className="row"><input id="pa-slip" className="input input-num" inputMode="numeric" value={slipText} onChange={(e) => setSlipText(e.target.value)} /> <span className="unit">bps</span></div>
          <label className="field-label" htmlFor="pa-fee">Max fee per buy</label>
          <div className="row"><input id="pa-fee" className="input input-num" inputMode="decimal" value={feeText} onChange={(e) => setFeeText(e.target.value)} /> <span className="unit">USDC</span></div>
          {fee === 0n && <div className="notice-warn">With 0, a worker that charges a fee will not run this plan.</div>}
          <label className="field-label" htmlFor="pa-win">Execution window</label>
          <div className="row"><input id="pa-win" className="input input-num" inputMode="numeric" value={winText} onChange={(e) => setWinText(e.target.value)} /> <span className="unit">min</span> <span className="muted small">({Number.isFinite(win) && win > 0 ? formatInterval(win) : '—'}; at most {formatInterval(plan.interval)})</span></div>
          {limitsErr.map((m) => <p key={m} className="error-text">{m}</p>)}
          <p className="field-hint">Changing limits bumps the plan's epoch; executors re-read it before the next buy.</p>
        </>
      )
      break
    case 'executor':
      title = `Executor of plan #${plan.id}`
      valid = execOk
      calls = execOk ? [setExecutorCall(reg, plan.id, executor)] : []
      body = (
        <fieldset>
          {DEFAULT_WORKER.executorAddress && <label className="radio"><input type="radio" checked={execMode === 'pinned'} onChange={() => setExecMode('pinned')} /> K1 worker (pinned)</label>}
          <label className="radio"><input type="radio" checked={execMode === 'anyone'} onChange={() => setExecMode('anyone')} /> Anyone (permissionless)</label>
          <label className="radio"><input type="radio" checked={execMode === 'custom'} onChange={() => setExecMode('custom')} /> Custom executor</label>
          {execMode === 'custom' && <input className="input input-block mono" placeholder="0x…" value={execText} onChange={(e) => setExecText(e.target.value)} aria-label="Executor address" />}
          {execMode === 'custom' && !execOk && <p className="error-text">Not a Starknet address (0x + up to 64 hex characters).</p>}
          {execMode === 'custom' && execOk && <AddressBlock value={execText} label="custom executor" />}
          <p className="field-hint">Bumps the plan's epoch. A worker that stops executing can be replaced here, or set to anyone.</p>
        </fieldset>
      )
      break
    case 'cancel': {
      title = `Cancel plan #${plan.id}`
      const freed = plan.amountIn * BigInt(plan.remaining)
      calls = cancelCalls(token, reg, plan.id, plan.amountIn, plan.remaining, allowance, reduce)
      body = (
        <>
          <p>Sets remaining buys to 0. Already-bought strkBTC is unaffected. One buy that is already in flight may still complete (T20).</p>
          <fieldset>
            <legend className="field-label">Also reduce the allowance by what this plan no longer needs ({usdc(freed)})?</legend>
            <label className="radio"><input type="radio" checked={reduce} onChange={() => setReduce(true)} /> Yes, approve {reducedLabel(allowance, freed)}</label>
            <label className="radio"><input type="radio" checked={!reduce} onChange={() => setReduce(false)} /> No, leave the allowance at {usdc(allowance)}</label>
          </fieldset>
        </>
      )
      break
    }
  }

  const close = () => (clearTx(), onClose())
  const busy = txBusy(tx)
  return (
    <Modal title={title} onClose={close}>
      {body}
      {calls.length > 0 && <WalletCallsPreview calls={calls} />}
      <TxOutcome tx={tx} />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>{tx.phase === 'accepted' ? 'Close' : 'Back'}</button>
        {tx.phase !== 'accepted' && (kind === 'cancel' ? (
          <TwoPressButton label="Cancel plan" confirmLabel={`Confirm: cancel plan #${plan.id}`} disabled={!canSign || busy} onConfirm={() => void send(calls, title)} />
        ) : (
          <button type="button" className="btn-primary" disabled={!canSign || !valid || calls.length === 0 || busy} onClick={() => void send(calls, title)}>
            {tx.phase === 'waiting' ? 'Waiting for wallet…' : 'Approve in wallet'}
          </button>
        ))}
      </div>
    </Modal>
  )
}
