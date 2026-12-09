import { useEffect, useRef, useState, type ReactNode } from 'react'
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
