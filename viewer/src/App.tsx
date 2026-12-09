import { useState } from 'react'
import { Navigate, type RouteObject, useRoutes } from 'react-router-dom'
import { useApp } from './app/AppContext'
import { Footer } from './components/Footer'
import { PlansSection } from './components/PlansSection'
import { Banners, TopBar, WalletChooser } from './components/TopBar'
import { WalletSection } from './components/WalletSection'

function BitcoinSection() {
  return (
    <section className="card" id="bitcoin" aria-labelledby="btc-h">
      <h2 className="section-title" id="btc-h"><span className="section-tag">(c)</span> Bitcoin wallet</h2>
      <p className="muted" style={{ margin: 0 }}>
        Sweeping strkBTC to your own Bitcoin address (through Garden, checked against your own Bitcoin wallet) arrives in the next release. Until then your strkBTC stays in your Starknet wallet, where every buy delivers it.
      </p>
    </section>
  )
}

function CostPanel() {
  return (
    <details className="card">
      <summary>Why buys are cheap and sweeps are batched</summary>
      <dl className="facts small">
        <div className="fact-row"><dt>Each buy: AVNU swap fee</dt><dd>0.13–0.14 % (measured)</dd></div>
        <div className="fact-row"><dt>Each buy: worker fee</dt><dd>up to the max fee per buy you set (K1 reference: 0.05 USDC)</dd></div>
        <div className="fact-row"><dt>Each buy: Bitcoin miner fee</dt><dd>none</dd></div>
        <div className="fact-row"><dt>Each sweep: Garden fee</dt><dd>30 bps</dd></div>
        <div className="fact-row"><dt>Each sweep: Bitcoin miner fee</dt><dd>142–154 sats at 1 sat/vB, once per sweep</dd></div>
      </dl>
      <p className="small">A direct on-chain conversion measured 0.99 % at 20 USDC, 0.66 % at 50 USDC and 0.55 % at 100 USDC. Batching buys into one sweep (default at 50,000 sats) pays the miner fee once instead of every time. The buy leg is enforced by a contract (oracle price floor, output always to your wallet); the Bitcoin leg goes through Garden, which you check yourself at sweep time.</p>
    </details>
  )
}

function Home() {
  const [settingsOpen, setSettingsOpen] = useState(false)
  return (
    <>
      <Banners onSettings={() => setSettingsOpen(true)} />
      <main className="page">
        <h1 style={{ margin: '4px 0 0' }}>Bitcoin DCA</h1>
        <p className="lede">Scheduled USDC → strkBTC buys on Starknet, enforced by an immutable contract, swept to your own Bitcoin address when you choose.</p>
        <div className="two-col">
          <WalletSection />
          <div className="stack" style={{ marginTop: 0 }}>
            <BitcoinSection />
            <CostPanel />
          </div>
        </div>
        <div style={{ marginTop: 16 }}>
          <PlansSection />
        </div>
        <Footer settingsOpen={settingsOpen} setSettingsOpen={setSettingsOpen} />
      </main>
    </>
  )
}

/** Hash routes (ARCHITECTURE.md §6.1): `#/` and `#/plan/<id>`; anything else goes home. */
export const routes: RouteObject[] = [
  { path: '/', element: <Home /> },
  { path: '/plan/:id', element: <Home /> },
  { path: '*', element: <Navigate to="/" replace /> },
]

export default function App() {
  useApp()
  const element = useRoutes(routes)
  return (
    <>
      <TopBar onWorker={() => document.getElementById('worker')?.scrollIntoView({ behavior: 'smooth', block: 'center' })} />
      <WalletChooser />
      {element}
    </>
  )
}
