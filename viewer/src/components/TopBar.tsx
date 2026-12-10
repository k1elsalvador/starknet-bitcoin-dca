import { useApp, walletChainName } from '../app/AppContext'
import { CHAIN_NAME, IS_MAINNET, PACKAGE_REGISTRY, REGISTRY } from '../lib/config'
import { isLive, planStatus, slotAt, type PlanView } from '../lib/model'
import { formatCountdown, formatDateTime, usdc } from '../lib/units'
import { AddressBlock, Modal, useNow } from './kit'
import { workerHealth, type WorkerLine } from './WorkerPanel'
import './status.css'

/**
 * What happens next, for the user (UX v2 §3.1). `next` = a buy is coming up; `now` = due and waiting for a
 * worker; `late` = due for over an hour; `unfunded` = due but the wallet cannot pay for it.
 */
export type OutcomeKind = 'next' | 'now' | 'late' | 'unfunded' | 'no-plan' | 'paused' | 'no-buy'
export interface Outcome {
  kind: OutcomeKind
  /** A full phrase, for screen readers and the tooltip. */
  text: string
  /** The few characters the title-bar trigger shows. */
  short: string
  plan?: PlanView
  /** When the buy is (or was) due, unix seconds. */
  at?: number
  /** The wallet's USDC balance or allowance is below this buy. */
  underfunded: boolean
}

const p2 = (n: number): string => String(n).padStart(2, '0')

/** A countdown short enough for the title bar: "04:59" under an hour, then "2h 05m", then "3d 04h". */
export function compactCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 3600) return `${p2(Math.floor(s / 60))}:${p2(s % 60)}`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${p2(Math.floor((s % 3600) / 60))}m`
  return `${Math.floor(s / 86400)}d ${p2(Math.floor((s % 86400) / 3600))}h`
}

export function outcome(views: PlanView[], now: number, funded: bigint | undefined): Outcome {
  const live = views.filter(isLive)
  if (live.length === 0) return { kind: 'no-plan', text: 'No active plan', short: 'No plan', underfunded: false }
  const running = live.filter((v) => !v.plan.paused)
  if (running.length === 0) return { kind: 'paused', text: 'Plans paused', short: 'Paused', underfunded: false }
  const short = (v: PlanView) => funded !== undefined && funded < v.plan.amountIn
  const st = running.map((v) => ({ v, s: planStatus(v, now, funded) }))
  const due = st.filter((x) => x.s.due)
  if (due.length) {
    // A due buy the wallet can pay for comes first: that is the one a worker can run.
    const payable = due.filter((x) => !short(x.v))
    const pool = payable.length ? payable : due
    const first = pool.reduce((a, x) => (slotAt(x.v.plan, now).slot < slotAt(a.v.plan, now).slot ? x : a))
    const since = slotAt(first.v.plan, now).slot
    if (!payable.length) return { kind: 'unfunded', text: 'Buy due, waiting for USDC', short: 'Low USDC', plan: first.v, at: since, underfunded: true }
    return now - since > 3600
      ? { kind: 'late', text: 'Buy due, not run yet', short: 'Late', plan: first.v, at: since, underfunded: false }
      : { kind: 'now', text: 'Buying now', short: 'Buying…', plan: first.v, at: since, underfunded: false }
  }
  const nextOf = st.filter((x) => x.s.nextBuy !== null).sort((a, c) => (a.s.nextBuy ?? 0) - (c.s.nextBuy ?? 0))[0]
  if (!nextOf || nextOf.s.nextBuy === null) return { kind: 'no-buy', text: 'No buy scheduled', short: 'No buy', underfunded: false }
  const next = nextOf.s.nextBuy
  return { kind: 'next', text: `Next buy ${formatCountdown(next - now)}`, short: compactCountdown(next - now), plan: nextOf.v, at: next, underfunded: short(nextOf.v) }
}

type Tone = 'ok' | 'busy' | 'warn' | 'danger' | 'idle'
const DOT: Record<Tone, string> = { ok: 'dot-green', busy: 'dot-blue dot-pulse', warn: 'dot-gold', danger: 'dot-red', idle: 'dot-idle' }

/** One colour for "will my buy happen?": the plan's own state first, then the followed worker's. */
function toneOf(o: Outcome | undefined, worker: WorkerLine | undefined): Tone {
  if (!o || o.kind === 'no-plan' || o.kind === 'paused' || o.kind === 'no-buy') return 'idle'
  if (o.kind === 'late') return 'danger'
  if (o.underfunded) return 'warn'
  // A followed worker in trouble is a warning, never an alarm: any other worker can still run the buy.
  if (worker && (worker.tone === 'warn' || worker.tone === 'danger')) return 'warn'
  return o.kind === 'now' ? 'busy' : 'ok'
}

/** Ticks every second, so the countdown is live. */
function useStatus() {
  const { owner, ownerState, ownerError, balances, workers } = useApp()
  const now = useNow(1000)
  const funded = balances ? (balances.usdc < balances.allowance ? balances.usdc : balances.allowance) : undefined
  const o = ownerState ? outcome(ownerState.views, now, funded) : undefined
  const worker = workerHealth(workers, now * 1000)
  return { owner, ownerError, o, worker, now, tone: toneOf(o, worker) }
}

/** "today 14:00", "tomorrow 09:30", otherwise the full local date and time. */
function friendlyTime(unix: number, now: number): string {
  const day = (u: number) => { const d = new Date(u * 1000); return Math.round(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 86_400_000) }
  const diff = day(unix) - day(now)
  const hm = formatDateTime(unix).slice(11)
  return diff === 0 ? `today ${hm}` : diff === 1 ? `tomorrow ${hm}` : diff === -1 ? `yesterday ${hm}` : formatDateTime(unix)
}

const NO_WORKER = 'Any worker can run it.'

/** The top of the Status pane: when the next buy is, then whether someone will run it. */
export function NextBuyInfo() {
  const { owner, ownerError, o, worker, now, tone } = useStatus()
  let label = 'Next buy'
  let big: string
  let words = true
  let sub: string | undefined
  let verdict: string | undefined
  if (!o) {
    big = !owner ? 'Not connected' : ownerError ? 'Plans not loaded' : 'Reading your plans…'
    sub = !owner ? 'Connect a wallet to see your next buy.' : ownerError ? 'Could not read your plans from the chain. It is tried again by itself.' : undefined
  } else if (!o.plan || o.at === undefined) {
    big = o.kind === 'no-plan' ? 'No plan yet' : o.kind === 'paused' ? 'Paused' : 'Nothing scheduled'
    sub = o.kind === 'no-plan' ? 'Create a plan and its countdown shows here.' : o.kind === 'paused' ? 'Resume a plan to continue buying.' : undefined
  } else {
    const amount = `${usdc(o.plan.plan.amountIn)} of bitcoin`
    const lowUsdc = 'Your USDC balance or allowance is below this buy.'
    const workerSay = worker ? worker.say : NO_WORKER
    if (o.kind === 'next') {
      label = 'Next buy in'
      big = compactCountdown(o.at - now)
      words = false
      sub = `${amount} · ${friendlyTime(o.at, now)}`
      verdict = o.underfunded ? `${lowUsdc} Add USDC before then, or the buy is skipped.` : workerSay
    } else if (o.kind === 'unfunded') {
      big = 'Waiting for USDC'
      sub = `${amount} · due since ${friendlyTime(o.at, now)}`
      verdict = `${lowUsdc} No worker can run it until you add USDC.`
    } else if (o.kind === 'late') {
      big = 'Late'
      sub = `${amount} · due since ${friendlyTime(o.at, now)}`
      verdict = `No worker has run this buy yet. ${workerSay}`
    } else {
      big = 'Buying now'
      sub = `${amount} · due since ${friendlyTime(o.at, now)}`
      verdict = workerSay
    }
  }
  const vTone = tone === 'busy' || tone === 'idle' ? (worker?.tone === 'ok' ? 'ok' : 'neutral') : tone === 'ok' && worker?.tone !== 'ok' ? 'neutral' : tone
  return (
    <section className="st-hero" aria-label="Next buy">
      <div className="st-label">{label}</div>
      <div className={words ? 'st-big st-big-words' : 'st-big'}>{big}</div>
      {sub && <div className="st-sub">{sub}</div>}
      {verdict && (
        <p className={`st-verdict st-verdict-${vTone}`}>
          <span className="st-robot" aria-hidden="true">🤖</span>
          <span>{verdict}</span>
        </p>
      )}
    </section>
  )
}

/** The title bar. The trigger on the right is the robot that runs the buys, with the live countdown to the next one. */
export function TopBar({ onWorker }: { onWorker: () => void }) {
  const { o, worker, tone } = useStatus()
  const value = o ? o.short : 'Status'
  const spoken = o ? `${o.text}${o.underfunded && o.kind === 'next' ? ', not enough USDC' : ''}${worker ? `. Worker: ${worker.word}` : ''}` : 'Status'
  const cls = tone === 'warn' ? ' st-trigger-warn' : tone === 'danger' ? ' st-trigger-danger' : ''
  return (
    <header className="st-bar">
      <span className="st-logo" aria-hidden="true" />
      <span className="st-title">Bitcoin DCA on Starknet</span>
      <div className="st-spacer" />
      <button type="button" className={`st-trigger${cls}`} onClick={onWorker} aria-haspopup="dialog" title={`${spoken}. Open status.`} aria-label={`${spoken}. Open status.`}>
        <span className={`dot ${DOT[tone]}`} aria-hidden="true" />
        <span className="st-robot" aria-hidden="true">🤖</span>
        {o?.kind === 'next' && <span className="st-trigger-label">Next buy</span>}
        <span className="st-trigger-value">{value}</span>
        <span className="st-caret" aria-hidden="true" />
      </button>
    </header>
  )
}
export function Banners() {
  const { walletChain, wrongChain, switchChain, storageOk, infoError, tokenNote } = useApp()
  return (
    <div className="banners">
      {!IS_MAINNET && <div className="st-net"><strong>TESTNET</strong> · {CHAIN_NAME}</div>}
      {!REGISTRY && <div className="notice-danger">This build has no DCA registry for {CHAIN_NAME} (the protocol package has not pinned one yet). Plans cannot be shown or created.</div>}
      {IS_MAINNET && REGISTRY && PACKAGE_REGISTRY && REGISTRY !== PACKAGE_REGISTRY && <div className="notice-danger">The registry in this build differs from the protocol package constant. Do not sign anything.</div>}
      {tokenNote === 'mismatch' && <div className="notice-danger">The registry's tokens are not the pinned USDC and strkBTC. This page refuses to sign.</div>}
      {infoError && <div className="notice-warn">Could not read the registry: {infoError}</div>}
      {wrongChain && (
        <div className="notice-warn">
          Your wallet is on <strong>{walletChainName(walletChain)}</strong>; this page is set to <strong>{CHAIN_NAME}</strong>. Switch the network in your wallet.{' '}
          <button type="button" className="btn btn-small" onClick={() => void switchChain()}>Switch to {CHAIN_NAME}</button>
        </div>
      )}
      {storageOk === false && (
        <div className="notice-warn">This browser is not keeping local data (private window or blocked storage). Plans and balances still load from the chain; settings and bookkeeping will be lost when you close the tab.</div>
      )}
    </div>
  )
}

export function WalletChooser() {
  const { wallets, walletState, connect, cancelChoose } = useApp()
  if (walletState !== 'choosing') return null
  return (
    <Modal title="Choose a wallet" subtitle="Connecting signs nothing and moves nothing." onClose={cancelChoose}>
      <div className="stack">
        {wallets.map((w) => (
          <button key={w.id} type="button" className="btn btn-block" onClick={() => void connect(w)}>
            {w.icon && <img src={w.icon} alt="" width={24} height={24} />}
            {w.name}
          </button>
        ))}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={cancelChoose}>Cancel</button>
      </div>
    </Modal>
  )
}

export function RegistryBlock() {
  if (!REGISTRY) return <p className="error-text">No registry pinned for {CHAIN_NAME}.</p>
  return <AddressBlock value={REGISTRY} label="DCA registry · pinned in this build" />
}
