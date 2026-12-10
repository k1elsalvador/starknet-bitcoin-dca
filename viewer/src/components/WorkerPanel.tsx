import { useState } from 'react'
import { useApp, type WorkerView } from '../app/AppContext'
import { CHAIN_ID, CHAIN_NAME } from '../lib/config'
import { formatAgo, isStarknetAddress } from '../lib/units'
import { askInfo, classifyError, errorLead, isValidNpub, type AskState, type InfoResult, type WorkerRef } from '../lib/worker'
import { CopyButton, Modal, Pill } from './kit'
import { usdc, parseUsdc } from './planText'

/** Status line per DCA-UX §7.2. States what is known and nothing more; never "offline". */
function statusLine(w: WorkerView, nowMs: number): { tone: 'ok' | 'warn' | 'neutral' | 'danger'; word: string; text: string; pulse?: boolean } {
  const s = w.status?.status ?? w.info
  if (s && s.chainId !== CHAIN_ID) return { tone: 'danger', word: 'wrong network', text: `serves ${s.chainId}, not ${CHAIN_ID}. It will not run your plans.` }
  if (s && !s.adapters.some((a) => a.kind === 'dca')) return { tone: 'danger', word: 'unsupported', text: 'does not run DCA plans (no dca adapter)' }
  if (s?.paused) return { tone: 'warn', word: 'paused', text: "paused by its owner: plans naming it wait; permissionless plans may be run by anyone else" }
  if (w.status) {
    const age = nowMs / 1000 - w.status.createdAt
    if (!w.status.status.gasOk) return { tone: 'warn', word: 'low gas', text: `status ${formatAgo(age)} · low gas: buys may be delayed` }
    return age <= 180 ? { tone: 'ok', word: 'online', text: `status ${formatAgo(age)}` } : { tone: 'warn', word: 'quiet', text: `last status ${formatAgo(age)}` }
  }
  if (w.ask.kind === 'answered') return { tone: 'ok', word: 'online', text: `answered ${formatAgo((nowMs - w.ask.at) / 1000)}` }
  if (w.ask.kind === 'asking') return { tone: 'neutral', word: 'checking', text: 'asking…', pulse: true }
  if (w.ask.kind === 'no_answer') return { tone: 'neutral', word: 'no answer', text: 'no answer yet · last status: never this session. The relay path is slow at times; silence is not evidence.' }
  if (w.ask.kind === 'error') return { tone: 'danger', word: 'error', text: `${errorLead(w.ask.code)} ${w.ask.message}` }
  return { tone: 'neutral', word: 'unknown', text: 'no status seen' }
}

export function WorkerPanel() {
  const { workers, askWorker, settings, updateSettings } = useApp()
  const [adding, setAdding] = useState(false)
  const [help, setHelp] = useState(false)
  const nowMs = Date.now()
  return (
    <div className="subcard" style={{ marginTop: 12 }} id="worker">
      <div className="row-between">
        <div className="field-label" style={{ marginTop: 0 }}>Who runs the buys</div>
        <button type="button" className="help-btn" aria-expanded={help} aria-label="About workers" title="About workers" onClick={() => setHelp(!help)}>?</button>
      </div>
      {workers.length === 0 && (
        <p className="small" style={{ marginTop: 0 }}>Any worker can run your buys. This page is not following one, so it cannot show a worker's status.</p>
      )}
      {workers.map((w) => {
        const line = statusLine(w, nowMs)
        const fp = w.status?.status.feePolicy ?? w.info?.feePolicy
        return (
          <div key={w.ref.npub} style={{ borderTop: '1px solid var(--border-soft)', padding: '8px 0' }}>
            <div className="row-between">
              <strong>{w.ref.label}</strong>
              <Pill tone={line.tone} dot pulse={line.pulse}>{line.word}</Pill>
            </div>
            <div className="small">{line.text}</div>
            <details className="worker-details">
            <summary>Worker details…</summary>
            <div className="faint row"><span className="mono">{w.ref.npub.slice(0, 12)}…{w.ref.npub.slice(-6)}</span><CopyButton text={w.ref.npub} /> relays: {w.ref.relays.join(', ')}</div>
            {(w.status || w.info) && (
              <div className="faint">
                {w.info && <>Version {w.info.version} · protocol {w.info.protocol} · </>}
                serves {(w.status?.status ?? w.info)!.adapters.map((a) => a.kind).join(', ') || 'nothing'} · chain {(w.status?.status ?? w.info)!.chainId}
                {fp && <> · fee per buy {usdc(parseUsdc(fp.feePerBuyUsdc) ?? 0n)} · min buy {usdc(parseUsdc(fp.minAmountInUsdc) ?? 0n)}</>}
              </div>
            )}
            {w.ref.executorAddress && <div className="faint">executor <span className="mono">{w.ref.executorAddress}</span>{w.ref.pinned ? ' (pinned in this build)' : ' (as you entered it)'}</div>}
            <div className="row" style={{ marginTop: 6 }}>
              <button type="button" className="btn btn-small" disabled={w.ask.kind === 'asking'} onClick={() => askWorker(w.ref.npub)}>Ask the worker now</button>
              {!w.ref.pinned && <button type="button" className="btn-link" onClick={() => updateSettings({ ...settings, customWorkers: settings.customWorkers.filter((x) => x.npub !== w.ref.npub) })}>Remove</button>}
            </div>
            </details>
          </div>
        )
      })}
      {help && (
      <div className="worker-help">
        {workers.length === 0 && <p className="faint">A buy happens when someone calls the registry's execute for a due plan; a worker is a service that does this on time. This build has no pinned K1 worker for {CHAIN_NAME} yet. To see a worker's status here, add it by npub (your own, or one you trust).</p>}
        <div className="row" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-small" onClick={() => setAdding(true)}>Add your own worker</button>
        </div>
      <p className="faint">A worker only spends its own gas. It cannot move your USDC beyond what the registry allows, change where strkBTC goes, or change the price floor. The worst a bad worker can do is buy up to your slippage cap worse than the oracle, take the max fee per buy, or do nothing.</p>
      </div>
      )}
      {adding && <AddWorkerDialog onClose={() => setAdding(false)} />}
    </div>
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
    <Modal title="Add your own worker" subtitle="Custom workers are always labelled custom. Their status and answers are hints; plans and history come from the chain." onClose={onClose}>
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
      <div className="row" style={{ marginTop: 10 }}>
        <button type="button" className="btn btn-small" disabled={!npubOk || !relaysOk || ask.kind === 'asking'} onClick={() => void test()}>{ask.kind === 'asking' ? 'Asking…' : 'Ask for info'}</button>
        {ask.kind === 'no_answer' && <span className="small">No answer yet. The worker may be busy or a relay slow; you can still save it.</span>}
        {ask.kind === 'error' && <span className="small error-text">{errorLead(ask.code)} {ask.message}</span>}
      </div>
      {info && (
        <div className="subcard" style={{ marginTop: 8 }}>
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
