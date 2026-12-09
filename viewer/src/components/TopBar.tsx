import { useApp, walletChainName } from '../app/AppContext'
import { CHAIN_NAME, IS_MAINNET, PACKAGE_REGISTRY, REGISTRY } from '../lib/config'
import { formatAgo, shortHex } from '../lib/units'
import { AddressBlock, Modal } from './kit'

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

export function TopBar({ onWorker }: { onWorker: () => void }) {
  const { wallets, walletState, address, wrongChain, connect, workers } = useApp()
  const ws = workerSummary(workers)
  const walletLabel =
    walletState === 'connecting' ? 'Approve in wallet…'
    : address ? (wrongChain ? 'Wrong network' : shortHex(address))
    : wallets.length === 0 ? 'Install a wallet'
    : 'Connect wallet'
  return (
    <header className="topbar">
      <button type="button" className="topbar-title" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>Bitcoin DCA</button>
      <div className="topbar-spacer" />
      <button type="button" className="topbar-pill" onClick={onWorker} aria-live="polite">
        <span className={`dot ${ws.dot}`} aria-hidden="true" />
        {ws.text}
      </button>
      <button
        type="button"
        className={`topbar-pill${wrongChain ? ' danger' : ''}${address ? ' mono' : ''}`}
        onClick={() => (address ? document.getElementById('wallet')?.scrollIntoView({ behavior: 'smooth' }) : void connect())}
      >
        {walletLabel}
      </button>
    </header>
  )
}

export function Banners({ onSettings }: { onSettings: () => void }) {
  const { walletChain, wrongChain, switchChain, storageOk, infoError, tokenNote } = useApp()
  return (
    <div className="banners">
      {!IS_MAINNET && (
        <div className="banner-net">
          <strong>TESTNET</strong> · {CHAIN_NAME}. Test tokens only; nothing here has value. Registry{' '}
          <button type="button" className="btn-link" style={{ color: '#ffe9a8', minHeight: 0, padding: 0 }} onClick={onSettings}>
            <span className="mono">{REGISTRY ? shortHex(REGISTRY) : 'not set'}</span>
          </button>
        </div>
      )}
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
