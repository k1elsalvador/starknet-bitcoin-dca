import { useApp, walletChainName } from '../app/AppContext'
import { CHAIN_NAME, IS_MAINNET, PACKAGE_REGISTRY, REGISTRY } from '../lib/config'
import { isLive, planStatus, slotAt, type PlanView } from '../lib/model'
import { isBraavosApp, isPhone } from '../lib/wallet'
import { formatAgo, formatCountdown, shortHex } from '../lib/units'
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
export function outcome(views: PlanView[], now: number, funded: bigint | undefined): { text: string; dot: string } {
  const live = views.filter(isLive)
  if (live.length === 0) return { text: 'No active plan', dot: 'dot-idle' }
  const running = live.filter((v) => !v.plan.paused)
  if (running.length === 0) return { text: 'Plans paused', dot: 'dot-idle' }
  const st = running.map((v) => ({ v, s: planStatus(v, now, funded) }))
  const due = st.filter((x) => x.s.due)
  if (due.length) {
    const since = Math.min(...due.map((x) => slotAt(x.v.plan, now).slot))
    return now - since > 3600 ? { text: 'Buy due, not run yet', dot: 'dot-red' } : { text: 'Buy due now', dot: 'dot-gold dot-pulse' }
  }
  const next = Math.min(...st.map((x) => x.s.nextBuy ?? Infinity))
  if (!Number.isFinite(next)) return { text: 'No buy scheduled', dot: 'dot-idle' }
  return { text: `Next buy ${formatCountdown(next - now)}`, dot: st.some((x) => x.s.tone === 'warn') ? 'dot-gold' : 'dot-green' }
}

export function TopBar({ onWorker, onInstall }: { onWorker: () => void; onInstall: () => void }) {
  const { wallets, walletState, address, wrongChain, connect, owner, readOnly, ownerState, balances } = useApp()
  const now = useNow(15_000)
  const funded = balances ? (balances.usdc < balances.allowance ? balances.usdc : balances.allowance) : undefined
  const o = ownerState ? outcome(ownerState.views, now, funded) : undefined
  const walletLabel =
    walletState === 'connecting' ? 'Approve in wallet…'
    : address ? (wrongChain ? 'Wrong network' : shortHex(address))
    : readOnly && owner ? `Watching ${shortHex(owner)}`
    : wallets.length === 0 ? (isBraavosApp() ? 'Wallet not found' : isPhone() ? 'Open in wallet app' : 'Install a wallet')
    : 'Connect wallet'
  return (
    <header className="topbar">
      <span className="topbar-title">Bitcoin DCA</span>
      <div className="topbar-spacer" />
      {o && (
        <button type="button" className="topbar-pill" onClick={onWorker} aria-live="polite" title="Who runs the buys">
          <span className={`dot ${o.dot}`} aria-hidden="true" />
          {o.text}
        </button>
      )}
      <button
        type="button"
        className={`topbar-pill${wrongChain ? ' danger' : ''}${address || owner ? ' mono' : ''}`}
        onClick={() => (address || owner ? document.getElementById('usdc')?.scrollIntoView({ behavior: 'smooth' }) : wallets.length === 0 ? onInstall() : void connect())}
      >
        {walletLabel}
      </button>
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
