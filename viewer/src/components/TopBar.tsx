import { useApp, walletChainName } from '../app/AppContext'
import { CHAIN_NAME, IS_MAINNET, PACKAGE_REGISTRY, REGISTRY } from '../lib/config'
import { isLive, planStatus, slotAt, type PlanView } from '../lib/model'
import { formatAgo, formatCountdown, formatDateTime, usdc } from '../lib/units'
import { AddressBlock, Modal, useNow } from './kit'

/** One line for the worker pill (DCA-UX §1.1, §7.2). Never "offline". */
export function workerSummary(workers: ReturnType<typeof useApp>['workers'], nowMs = Date.now()): { text: string; dot: string } {
  if (workers.length === 0) return { text: 'No worker', dot: 'dot-idle' }
  const w = workers[0]
  if (w.status) {
    const age = nowMs / 1000 - w.status.createdAt
    if (w.status.status.paused) return { text: `Worker: paused · ${formatAgo(age)}`, dot: 'dot-gold' }
    return age <= 180 ? { text: `Worker: status ${formatAgo(age)}`, dot: 'dot-green' } : { text: `Worker: last status ${formatAgo(age)}`, dot: 'dot-gold' }
  }
  if (w.ask.kind === 'answered') return { text: `Worker: answered ${formatAgo((nowMs - w.ask.at) / 1000)}`, dot: 'dot-green' }
  if (w.ask.kind === 'asking') return { text: 'Worker: asking…', dot: 'dot-gold dot-pulse' }
  if (w.ask.kind === 'no_answer') return { text: 'Worker: no answer yet', dot: 'dot-idle' }
  if (w.ask.kind === 'error') return { text: 'Worker: error', dot: 'dot-red' }
  return { text: 'Worker: no status seen', dot: 'dot-idle' }
}

/** The top-bar pill states the outcome for the user, not the worker (UX v2 §3.1). */
export interface Outcome { text: string; short: string; dot: string; plan?: PlanView; at?: number }

export function outcome(views: PlanView[], now: number, funded: bigint | undefined): Outcome {
  const live = views.filter(isLive)
  if (live.length === 0) return { text: 'No active plan', short: 'No plan', dot: 'dot-idle' }
  const running = live.filter((v) => !v.plan.paused)
  if (running.length === 0) return { text: 'Plans paused', short: 'Paused', dot: 'dot-idle' }
  const st = running.map((v) => ({ v, s: planStatus(v, now, funded) }))
  const due = st.filter((x) => x.s.due)
  if (due.length) {
    const first = due.reduce((a, x) => (slotAt(x.v.plan, now).slot < slotAt(a.v.plan, now).slot ? x : a))
    const since = slotAt(first.v.plan, now).slot
    return now - since > 3600
      ? { text: 'Buy due, not run yet', short: '⏳ late', dot: 'dot-red', plan: first.v, at: since }
      : { text: 'Buying now', short: '⏳ now', dot: 'dot-gold dot-pulse', plan: first.v, at: since }
  }
  const nextOf = st.filter((x) => x.s.nextBuy !== null).sort((a, c) => (a.s.nextBuy ?? 0) - (c.s.nextBuy ?? 0))[0]
  if (!nextOf || nextOf.s.nextBuy === null) return { text: 'No buy scheduled', short: 'No buy', dot: 'dot-idle' }
  const next = nextOf.s.nextBuy
  const left = formatCountdown(next - now)
  return { text: `Next buy ${left}`, short: `⏳ ${left.replace(/^in /, '')}`, dot: st.some((x) => x.s.tone === 'warn') ? 'dot-gold' : 'dot-green', plan: nextOf.v, at: next }
}

/** The row at the top of the status pane: what happens next, in words. */
export function NextBuyInfo() {
  const { ownerState, balances } = useApp()
  const now = useNow(15_000)
  const funded = balances ? (balances.usdc < balances.allowance ? balances.usdc : balances.allowance) : undefined
  const o = ownerState ? outcome(ownerState.views, now, funded) : undefined
  if (!o) return null
  return (
    <div className="next-info">
      <div className="next-info-main"><span className={`dot ${o.dot}`} aria-hidden="true" />{o.text}</div>
      {o.plan && o.at !== undefined && (
        <div className="small muted">
          {usdc(o.plan.plan.amountIn)} of bitcoin · {formatDateTime(o.at)}
        </div>
      )}
    </div>
  )
}

export function TopBar({ onWorker }: { onWorker: () => void }) {
  const { ownerState, balances } = useApp()
  const now = useNow(15_000)
  const funded = balances ? (balances.usdc < balances.allowance ? balances.usdc : balances.allowance) : undefined
  const o = ownerState ? outcome(ownerState.views, now, funded) : undefined
  return (
    <header className="topbar">
      <span className="topbar-title">Bitcoin DCA on Starknet</span>
      <div className="topbar-spacer" />
      {o && (
        <button type="button" className="topbar-pill" onClick={onWorker} aria-live="polite" title={o.text} aria-label={o.text}>
          <span className={`dot ${o.dot}`} aria-hidden="true" />
          {o.short}
        </button>
      )}
    </header>
  )
}

export function Banners() {
  const { walletChain, wrongChain, switchChain, storageOk, infoError, tokenNote } = useApp()
  return (
    <div className="banners">
      {!IS_MAINNET && <div className="banner-net"><strong>TESTNET</strong> · {CHAIN_NAME} · test tokens only, nothing here has value</div>}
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
