import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import qrcode from 'qrcode-generator'
import { braavosDappLink, braavosPageUrl, isBraavosApp, isPhone, walletDiagnostics } from '../lib/wallet'
import type { Tone } from '../lib/model'
import { fullHex, groupAddress, shortHex } from '../lib/units'

export function Pill({ tone, dot, pulse, children }: { tone: Tone; dot?: boolean; pulse?: boolean; children: ReactNode }) {
  const d = tone === 'ok' ? 'dot-green' : tone === 'warn' ? 'dot-gold' : tone === 'danger' ? 'dot-red' : 'dot-idle'
  return (
    <span className={`pill pill-${tone}`}>
      {dot && <span className={`dot ${d}${pulse ? ' dot-pulse' : ''}`} aria-hidden="true" />}
      {children}
    </span>
  )
}

export function Modal({ title, subtitle, onClose, children, wide }: { title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    ref.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} tabIndex={-1} className="dialog" role="dialog" aria-modal="true" aria-label={title} style={wide ? { maxWidth: 760 } : undefined}>
        <h2>{title}</h2>
        {subtitle && <p className="dialog-sub">{subtitle}</p>}
        {children}
      </div>
    </div>
  )
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="copy-btn"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        })
      }}
    >
      {done ? 'Copied' : label}
    </button>
  )
}

/**
 * The only way an address the user may act on is rendered: full, grouped by 4, monospaced,
 * wrapping, with a copy button that copies the ungrouped value (DCA-UX §0.7, §13).
 */
export function AddressBlock({ value, label, short }: { value: string; label?: string; short?: boolean }) {
  if (short) return <span className="mono" title={fullHex(value)}>{shortHex(value)}</span>
  return (
    <div>
      {label && <div className="address-label">{label}</div>}
      <div className="address-block">
        {groupAddress(value).map((g, i) => (
          <span key={i} className="grp">{g}</span>
        ))}
        <CopyButton text={fullHex(value)} />
      </div>
    </div>
  )
}

/** Two-press confirmation (the portal's `armed` pattern), never `window.confirm`. */
export function TwoPressButton({ label, confirmLabel, onConfirm, disabled, className = 'btn-outline-danger' }: {
  label: string
  confirmLabel: string
  onConfirm: () => void
  disabled?: boolean
  className?: string
}) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 8000)
    return () => clearTimeout(t)
  }, [armed])
  return (
    <button type="button" className={armed ? 'btn-danger' : className} disabled={disabled} onClick={() => (armed ? (setArmed(false), onConfirm()) : setArmed(true))}>
      {armed ? confirmLabel : label}
    </button>
  )
}

export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="fact-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children} <span aria-hidden="true">↗</span>
    </a>
  )
}

/** Ticks every `ms` so relative times stay honest. */
export function useNow(ms = 15_000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

export interface MenuItem {
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
}

/** The "⋯" menu that holds each area's secondary actions (UX v2 §4). */
export function Menu({ label, items }: { label: string; items: (MenuItem | false | null | undefined)[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('keydown', onKey)
    return () => (document.removeEventListener('mousedown', onDoc), window.removeEventListener('keydown', onKey))
  }, [open])
  const list = items.filter((i): i is MenuItem => !!i)
  if (!list.length) return null
  return (
    <div className="menu" ref={ref}>
      <button type="button" className="menu-btn" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <div className="menu-list" role="menu">
          {list.map((i) => (
            <button key={i.label} type="button" role="menuitem" className={`menu-item${i.danger ? ' danger' : ''}`} disabled={i.disabled} onClick={() => (setOpen(false), i.onClick())}>{i.label}</button>
          ))}
        </div>
      )}
    </div>
  )
}

/** A QR code drawn as SVG paths (no canvas, no images, no HTML strings). */
export function QrCode({ text, size = 180 }: { text: string; size?: number }) {
  const { n, d } = useMemo(() => {
    const q = qrcode(0, 'M')
    q.addData(text)
    q.make()
    const n = q.getModuleCount()
    let d = ''
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 3} ${r + 3}h1v1h-1z`
    return { n, d }
  }, [text])
  return (
    <svg viewBox={`0 0 ${n + 6} ${n + 6}`} width={size} height={size} role="img" aria-label={`QR code for ${text}`} shapeRendering="crispEdges">
      <rect width={n + 6} height={n + 6} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}

/** The page's own address, without the hash: a QR of it reveals no wallet address. */
export const pageUrl = (): string => location.origin + location.pathname

export function PhoneDialog({ onClose }: { onClose: () => void }) {
  const url = pageUrl()
  return (
    <Modal title="Open on your phone" subtitle="Scan it, then open the link inside your wallet app's browser (Ready or Braavos) so the wallet can connect there." onClose={onClose}>
      <div style={{ display: 'flex', justifyContent: 'center', margin: '8px 0' }}><QrCode text={url} /></div>
      <div className="row" style={{ justifyContent: 'center' }}><span className="mono small">{url}</span><CopyButton text={url} label="Copy link" /></div>
      <p className="faint">The code holds only this page's address: no wallet address, nothing private.</p>
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  )
}

export function Big({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="big">
      <div className="big-value">{children}</div>
      {sub && <div className="big-sub">{sub}</div>}
    </div>
  )
}

/**
 * "Install a wallet" help. Desktop: the two extensions and a QR to continue on a phone.
 * Phone: open this page inside the wallet app's browser (that is where the wallet connects).
 */
export function WalletHelpDialog({ onClose }: { onClose: () => void }) {
  const url = pageUrl()
  if (isBraavosApp()) {
    return (
      <Modal title="Braavos wallet not visible yet" onClose={onClose}>
        <BraavosNotFound />
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
      </Modal>
    )
  }
  if (isPhone()) {
    return (
      <Modal title="Use your wallet app" subtitle="On a phone, the wallet connects only inside its own app browser. A normal browser (Safari, Chrome) cannot see it." onClose={onClose}>
        <a className="btn-primary btn-block" href={braavosDappLink(braavosPageUrl())}>Open in Braavos</a>
        <p className="faint">Opens this page inside the Braavos app, if it is installed.</p>
        <div className="subcard" style={{ marginTop: 12 }}>
          <div className="field-label" style={{ marginTop: 0 }}>Ready (Argent) or any other wallet app</div>
          <p className="small" style={{ margin: '0 0 8px' }}>Copy the link, open the wallet app, go to its browser (Ready: Discover / Browser; Braavos: Browser) and paste it.</p>
          <div className="row"><span className="mono small" style={{ overflowWrap: 'anywhere' }}>{url}</span><CopyButton text={url} label="Copy link" /></div>
        </div>
        <p className="faint">No wallet app yet? Install Braavos or Ready from your app store, then come back to this link.</p>
        <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
      </Modal>
    )
  }
  return (
    <Modal title="Install a Starknet wallet" subtitle="This page needs a browser wallet to sign. Watching an address needs none." onClose={onClose}>
      <div className="stack">
        <div><ExternalLink href="https://www.ready.co/">Ready (formerly Argent X): browser extension</ExternalLink></div>
        <div><ExternalLink href="https://braavos.app/">Braavos: browser extension</ExternalLink></div>
      </div>
      <p className="small">After installing, reload this page. Your wallet asks before connecting; connecting signs nothing.</p>
      <div className="subcard" style={{ marginTop: 12 }}>
        <div className="field-label" style={{ marginTop: 0 }}>Or continue on your phone</div>
        <div style={{ display: 'flex', justifyContent: 'center', margin: '4px 0' }}><QrCode text={url} size={150} /></div>
        <p className="faint" style={{ marginBottom: 0 }}>Scan it, then open the link inside the Braavos or Ready app's browser. The code holds only this page's address.</p>
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={() => location.reload()}>Reload</button>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </div>
    </Modal>
  )
}

/** Shown inside the Braavos app browser when no wallet object is found: retry, and what the page sees. */
export function BraavosNotFound() {
  const [lines, setLines] = useState(() => walletDiagnostics())
  useEffect(() => {
    const t = setInterval(() => setLines(walletDiagnostics()), 2000)
    return () => clearInterval(t)
  }, [])
  const text = lines.join('\n')
  return (
    <>
      <p style={{ marginTop: 0 }}>This is the Braavos app browser, but its wallet has not shown up on this page. Make sure Braavos is on <strong>Starknet Sepolia</strong> (testnet) and try reloading.</p>
      <button type="button" className="btn-primary btn-block" onClick={() => location.reload()}>Reload</button>
      <details style={{ marginTop: 10 }}>
        <summary>What this page sees (for support)</summary>
        <pre className="diag">{text}</pre>
        <CopyButton text={text} label="Copy diagnostics" />
      </details>
    </>
  )
}
