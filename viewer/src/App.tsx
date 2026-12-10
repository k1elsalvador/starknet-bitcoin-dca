import { useEffect, useState } from 'react'
import { Navigate, type RouteObject, useParams, useRoutes } from 'react-router-dom'
import { useApp } from './app/AppContext'
import { useBitcoin } from './app/useBitcoin'
import { BitcoinSection, btcTotal } from './components/BitcoinSection'
import { FooterBar, FooterDialogs, type FooterDlg } from './components/Footer'
import { Modal, WalletHelpDialog } from './components/kit'
import { PlansSection } from './components/PlansSection'
import { Banners, TopBar, WalletChooser } from './components/TopBar'
import { UsdcColumn } from './components/WalletSection'
import { WorkerPanel } from './components/WorkerPanel'
import { authorizedTotal } from './lib/model'
import { formatSats, formatUsdc, fullHex, isStarknetAddress, sameAddress } from './lib/units'

const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

/** Phone only: the three answers before any scrolling (UX v2 §3.3). Each tile jumps to its card. */
function SummaryTiles({ btcTotalSats }: { btcTotalSats?: bigint }) {
  const { owner, balances, ownerState } = useApp()
  if (!owner) return null
  return (
    <div className="tiles">
      <button type="button" className="tile" onClick={() => jump('usdc')}><span className="tile-label">USDC</span><span className="tile-value">{balances ? formatUsdc(balances.usdc) : '—'}</span></button>
      <button type="button" className="tile" onClick={() => jump('plans')}><span className="tile-label">Approved</span><span className="tile-value">{ownerState ? formatUsdc(authorizedTotal(ownerState.views)) : '—'}</span></button>
      <button type="button" className="tile" onClick={() => jump('bitcoin')}><span className="tile-label">Bitcoin</span><span className="tile-value">{btcTotalSats !== undefined ? formatSats(btcTotalSats) : '—'}</span></button>
    </div>
  )
}

/** `#/watch/<address>`: read-only view of any address (no key, nothing to sign). */
function useWatchRoute(): string | undefined {
  const { addr } = useParams()
  const { address, owner, setViewOnly } = useApp()
  const valid = addr && isStarknetAddress(addr) ? fullHex(addr) : undefined
  useEffect(() => {
    if (valid && !address && !sameAddress(owner, valid)) setViewOnly(valid)
  }, [valid, address, owner, setViewOnly])
  return valid && address && !sameAddress(address, valid) ? valid : undefined
}

function Home() {
  const [dlg, setDlg] = useState<FooterDlg | 'worker' | 'install'>()
  const btc = useBitcoin()
  const { balances } = useApp()
  const shadowed = useWatchRoute()
  const t = btcTotal(balances?.btc, btc)
  return (
    <div className="app">
      <TopBar onWorker={() => setDlg('worker')} onInstall={() => setDlg('install')} />
      <Banners />
      {shadowed && <div className="notice-info banner-strip">A wallet is connected, so this shows it instead of <span className="mono">{shadowed}</span>. Disconnect (USDC ⋯) to watch that address.</div>}
      <SummaryTiles btcTotalSats={t.total} />
      <main className="dash">
        <section className="col col-usdc" id="usdc" aria-labelledby="usdc-h"><UsdcColumn /></section>
        <section className="col col-plans" id="plans" aria-labelledby="plans-h"><PlansSection /></section>
        <section className="col col-btc" id="bitcoin" aria-labelledby="btc-h"><BitcoinSection btc={btc} onSettings={() => setDlg('settings')} /></section>
      </main>
      <FooterBar open={setDlg} />
      {dlg === 'install' ? <WalletHelpDialog onClose={() => setDlg(undefined)} /> : dlg === 'worker' ? (
        <Modal title="Who runs the buys" onClose={() => setDlg(undefined)}>
          <WorkerPanel />
          <div className="dialog-actions"><button type="button" className="btn" onClick={() => setDlg(undefined)}>Close</button></div>
        </Modal>
      ) : <FooterDialogs dlg={dlg} onClose={() => setDlg(undefined)} />}
    </div>
  )
}

/** Hash routes (ARCHITECTURE.md §6.1): `#/`, `#/plan/<id>` and `#/watch/<address>`; anything else goes home. */
export const routes: RouteObject[] = [
  { path: '/', element: <Home /> },
  { path: '/plan/:id', element: <Home /> },
  { path: '/watch/:addr', element: <Home /> },
  { path: '*', element: <Navigate to="/" replace /> },
]

export default function App() {
  useApp()
  const element = useRoutes(routes)
  return (
    <>
      <WalletChooser />
      {element}
    </>
  )
}
