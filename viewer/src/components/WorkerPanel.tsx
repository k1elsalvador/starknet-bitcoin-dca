import { useState } from 'react'
import { useApp, type WorkerView } from '../app/AppContext'
import { CHAIN_ID, CHAIN_NAME } from '../lib/config'
import { formatAgo, isStarknetAddress } from '../lib/units'
import { askInfo, classifyError, errorLead, isValidNpub, type AskState, type InfoResult, type WorkerRef } from '../lib/worker'
import { CopyButton, Modal, Pill, useNow } from './kit'
import { usdc, parseUsdc } from './planText'
import './status.css'

export type WorkerTone = 'ok' | 'warn' | 'neutral' | 'danger'
export interface WorkerLine {
  tone: WorkerTone
  /** One word for the pill. */
  word: string
  /** What is known, for the row under the worker's name. */
  text: string
  /** One plain sentence answering "will it run my buy?". */
  say: string
  pulse?: boolean
}

const OTHERS = 'Any other worker can still run the buy.'

/** Status line per DCA-UX §7.2. States what is known and nothing more; never "offline". */
export function statusLine(w: WorkerView, nowMs: number): WorkerLine {
  const s = w.status?.status ?? w.info
  if (s && s.chainId !== CHAIN_ID) return { tone: 'danger', word: 'wrong network', text: `serves ${s.chainId}, not ${CHAIN_ID}. It will not run your plans.`, say: `The worker this page follows is on another network. ${OTHERS}` }
  if (s && !s.adapters.some((a) => a.kind === 'dca')) return { tone: 'danger', word: 'unsupported', text: 'does not run DCA plans (no dca adapter)', say: `The worker this page follows does not run DCA plans. ${OTHERS}` }
  if (s?.paused) return { tone: 'warn', word: 'paused', text: 'paused by its owner: plans naming it wait; permissionless plans may be run by anyone else', say: `The worker this page follows is paused. ${OTHERS}` }
  if (w.status) {
    const age = nowMs / 1000 - w.status.createdAt
    if (!w.status.status.gasOk) return { tone: 'warn', word: 'low gas', text: `status ${formatAgo(age)} · low gas: buys may be delayed`, say: 'The worker is low on gas, so the buy may be delayed.' }
    return age <= 180
      ? { tone: 'ok', word: 'online', text: `status ${formatAgo(age)}`, say: 'A worker is online to run it.' }
      : { tone: 'warn', word: 'quiet', text: `last status ${formatAgo(age)}`, say: `The worker has been quiet for a while. ${OTHERS}` }
  }
  if (w.ask.kind === 'answered') return { tone: 'ok', word: 'online', text: `answered ${formatAgo((nowMs - w.ask.at) / 1000)}`, say: 'A worker is online to run it.' }
  if (w.ask.kind === 'asking') return { tone: 'neutral', word: 'checking', text: 'asking…', say: 'Checking the worker…', pulse: true }
  if (w.ask.kind === 'no_answer') return { tone: 'neutral', word: 'no answer', text: 'no answer yet · last status: never this session. The relay path is slow at times; silence is not evidence.', say: 'No answer from the worker yet. That is common, and any worker can run the buy.' }
  if (w.ask.kind === 'error') return { tone: 'danger', word: 'error', text: `${errorLead(w.ask.code)} ${w.ask.message}`, say: `The worker this page follows reported an error. ${OTHERS}` }
  return { tone: 'neutral', word: 'unknown', text: 'no status seen', say: 'No status from the worker yet. Any worker can run the buy.' }
}

const RANK: Record<WorkerTone, number> = { ok: 0, neutral: 1, warn: 2, danger: 3 }

/** The best-placed followed worker: one healthy worker is enough for a buy to run. Undefined when none is followed. */
export function workerHealth(workers: WorkerView[], nowMs: number): WorkerLine | undefined {
  return workers.map((w) => statusLine(w, nowMs)).sort((a, b) => RANK[a.tone] - RANK[b.tone])[0]
}

/** The lower half of the Status pane: the workers this page follows, their details, and how to follow one. */
export function WorkerPanel() {
  const { workers, askWorker, settings, updateSettings } = useApp()
  const [adding, setAdding] = useState(false)
  const [help, setHelp] = useState(false)
  const nowMs = useNow(15_000) * 1000
  return (
    <section className="st-section" id="worker" aria-labelledby="st-workers-h">
      <div className="st-label" id="st-workers-h">Who runs the buys</div>
      {workers.length === 0 && <p className="st-lead">Follow a worker to see its status here.</p>}
      {workers.map((w) => {
        const line = statusLine(w, nowMs)
        const s = w.status?.status ?? w.info
        const fp = w.status?.status.feePolicy ?? w.info?.feePolicy
        return (
          <div key={w.ref.npub} className="st-worker">
            <div className="st-worker-head">
              <span className="st-worker-name">{w.ref.label}</span>
              <Pill tone={line.tone} dot pulse={line.pulse}>{line.word}</Pill>
            </div>
            <div className="st-worker-line">{line.text}</div>
            <details className="st-details">
              <summary>Details</summary>
              <div className="st-details-body">
                <div className="st-kv"><span>npub</span><span><span className="mono">{w.ref.npub.slice(0, 12)}…{w.ref.npub.slice(-6)}</span> <CopyButton text={w.ref.npub} /></span></div>
                <div className="st-kv"><span>Relays</span><span>{w.ref.relays.join(', ')}</span></div>
                {s && (
                  <div className="st-kv">
                    <span>Serves</span>
                    <span>{s.adapters.map((a) => a.kind).join(', ') || 'nothing'} · chain {s.chainId}{w.info && <> · version {w.info.version} · protocol {w.info.protocol}</>}</span>
                  </div>
                )}
                {fp && <div className="st-kv"><span>Fees</span><span>{usdc(parseUsdc(fp.feePerBuyUsdc) ?? 0n)} per buy · min buy {usdc(parseUsdc(fp.minAmountInUsdc) ?? 0n)}</span></div>}
                {w.ref.executorAddress && <div className="st-kv"><span>Executor</span><span><span className="mono">{w.ref.executorAddress}</span>{w.ref.pinned ? ' (pinned in this build)' : ' (as you entered it)'}</span></div>}
                <div className="st-actions">
                  <button type="button" className="btn btn-small" disabled={w.ask.kind === 'asking'} onClick={() => askWorker(w.ref.npub)}>Ask the worker now</button>
                  {!w.ref.pinned && <button type="button" className="st-link" onClick={() => updateSettings({ ...settings, customWorkers: settings.customWorkers.filter((x) => x.npub !== w.ref.npub) })}>Remove</button>}
                </div>
              </div>
            </details>
          </div>
        )
      })}
      <div className="st-actions">
        <button type="button" className="st-link" aria-expanded={help} aria-controls="st-help" onClick={() => setHelp(!help)}>What is a worker?</button>
        <button type="button" className="st-link" onClick={() => setAdding(true)}>Follow a worker</button>
      </div>
      {help && (
        <div className="st-help" id="st-help">
          <p>A buy happens when someone calls the registry's execute for a due plan. A worker is a service that does this on time and pays the gas. Your plans are open to any worker.</p>
          <p>A worker only spends its own gas. It cannot move your USDC beyond what the registry allows, change where strkBTC goes, or change the price floor. The worst a bad worker can do is buy up to your slippage cap worse than the oracle, take the max fee per buy, or do nothing.</p>
          {workers.length === 0 && <p>This build has no pinned K1 worker for {CHAIN_NAME} yet. To see a worker's status here, follow it by npub (your own, or one you trust).</p>}
        </div>
      )}
      {adding && <AddWorkerDialog onClose={() => setAdding(false)} />}
    </section>
  )
}

function AddWorkerDialog({ onClose }: { onClose: () => void }) {
  const { settings, updateSettings } = useApp()
  const [npub, setNpub] = useState('')
  const [relays, setRelays] = useState(settings.relays.join('\n'))
  const [label, setLabel] = useState('My worker')
  const [executor, setExecutor] = useState('')
  const [ask, setAsk] = useState<AskState>({ kind: 'idle' })
  const [info, setInfo] = useState<InfoResult>()
  const relayList = relays.split(/\s+/).map((r) => r.trim()).filter(Boolean)
  const relaysOk = relayList.length > 0 && relayList.every((r) => /^wss:\/\/[^\s/]+/.test(r))
  const npubOk = isValidNpub(npub)
  const execOk = executor.trim() === '' || isStarknetAddress(executor)
  const ref: WorkerRef = { npub: npub.trim(), relays: relayList, label, executorAddress: null, pinned: false }

  async function test() {
    setAsk({ kind: 'asking', since: Date.now() })
    setInfo(undefined)
    try {
      setInfo(await askInfo(ref))
      setAsk({ kind: 'answered', at: Date.now() })
    } catch (e) {
      setAsk(classifyError(e))
    }
  }
  function save() {
    const w = { npub: npub.trim(), relays: relayList, label: label.trim() || 'Custom worker', executorAddress: executor.trim() || info?.executorAddress || null }
    updateSettings({ ...settings, customWorkers: [...settings.customWorkers.filter((x) => x.npub !== w.npub), w] })
    onClose()
  }
  return (
    <Modal title="Follow a worker" subtitle="Custom workers are always labelled custom. Their status and answers are hints; plans and history come from the chain." onClose={onClose}>
      <label className="field-label" htmlFor="aw-npub">Worker npub</label>
      <input id="aw-npub" className="input input-block mono" value={npub} onChange={(e) => setNpub(e.target.value)} placeholder="npub1…" />
      {npub && !npubOk && <p className="error-text">Not an npub.</p>}
      <label className="field-label" htmlFor="aw-relays">Relays (one per line)</label>
      <textarea id="aw-relays" className="input input-block mono" value={relays} onChange={(e) => setRelays(e.target.value)} />
      {!relaysOk && <p className="error-text">Each relay must be a wss:// URL.</p>}
      <label className="field-label" htmlFor="aw-label">Label</label>
      <input id="aw-label" className="input input-block" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
      <label className="field-label" htmlFor="aw-exec">Executor address (optional)</label>
      <input id="aw-exec" className="input input-block mono" value={executor} onChange={(e) => setExecutor(e.target.value)} placeholder="0x… (filled from the worker's info if left empty)" />
      {!execOk && <p className="error-text">Not a Starknet address.</p>}
      <div className="row st-mt">
        <button type="button" className="btn btn-small" disabled={!npubOk || !relaysOk || ask.kind === 'asking'} onClick={() => void test()}>{ask.kind === 'asking' ? 'Asking…' : 'Ask for info'}</button>
        {ask.kind === 'no_answer' && <span className="small">No answer yet. The worker may be busy or a relay slow; you can still save it.</span>}
        {ask.kind === 'error' && <span className="small error-text">{errorLead(ask.code)} {ask.message}</span>}
      </div>
      {info && (
        <div className="subcard st-mt">
          <div className="small">{info.name} {info.version} · chain {info.chainId} · {info.methods.length} methods · adapters {info.adapters.map((a) => a.kind).join(', ')} · fee per buy {info.feePolicy.feePerBuyUsdc} USDC</div>
          {info.chainId !== CHAIN_ID && <p className="error-text">This worker serves {info.chainId}; this page is on {CHAIN_ID}. It will not run your plans.</p>}
          {!info.adapters.some((a) => a.kind === 'dca') && <p className="error-text">This worker does not run DCA plans.</p>}
          {info.executorAddress && <p className="faint">Executor it reports: <span className="mono">{info.executorAddress}</span>. A custom worker's own claim; check it before naming it in a plan.</p>}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={!npubOk || !relaysOk || !execOk} onClick={save}>Save</button>
      </div>
    </Modal>
  )
}
