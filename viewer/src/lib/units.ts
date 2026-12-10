/** Formatting and parsing. Every number the UI shows has a unit (DCA-UX §0.4, §12). */
export const USDC_DECIMALS = 6
const ONE = 10n ** BigInt(USDC_DECIMALS)

/** "50", "50.5", "0.000001" -> base units. Returns undefined for anything else (never guesses). */
export function parseUsdc(input: string): bigint | undefined {
  const m = /^\s*(\d{1,12})(?:\.(\d{1,6}))?\s*$/.exec(input)
  if (!m) return undefined
  return BigInt(m[1]) * ONE + BigInt((m[2] ?? '').padEnd(USDC_DECIMALS, '0'))
}

/** Base units -> "1,250.00" (two decimals, more only when the value has them). */
export function formatUsdc(v: bigint): string {
  const neg = v < 0n
  const a = neg ? -v : v
  const whole = a / ONE
  const frac = (a % ONE).toString().padStart(USDC_DECIMALS, '0')
  const trimmed = frac.replace(/0+$/, '')
  const decimals = trimmed.length <= 2 ? frac.slice(0, 2) : trimmed
  return `${neg ? '−' : ''}${whole.toLocaleString('en-US')}.${decimals}`
}
export const usdc = (v: bigint): string => `${formatUsdc(v)} USDC`
/** Raw base units the way a wallet shows them: "25.000000". */
export function rawUsdc(v: bigint): string {
  return `${v / ONE}.${(v % ONE).toString().padStart(USDC_DECIMALS, '0')}`
}
/** For an input field: "25.5" (no separators, no trailing zeros). */
export function usdcInput(v: bigint): string {
  return rawUsdc(v).replace(/\.?0+$/, '')
}

export function formatSats(v: bigint): string {
  return `${v.toLocaleString('en-US')} sats`
}
export function formatBtc(sats: bigint): string {
  return `${sats / 100_000_000n}.${(sats % 100_000_000n).toString().padStart(8, '0')} BTC`
}
/** Sats, with BTC in parentheses for balances of 100,000 sats or more. */
export function satsWithBtc(v: bigint): string {
  return v >= 100_000n ? `${formatSats(v)} (${formatBtc(v)})` : formatSats(v)
}

export const formatBps = (bps: number): string => `${bps} bps (${(bps / 100).toFixed(2)} %)`

/** 0.0033 -> "0.33 %"; signed -> "−0.19 %" / "+0.10 %". */
export function formatPct(fraction: number, signed = false): string {
  const v = fraction * 100
  const s = Math.abs(v).toFixed(2)
  if (!signed) return `${v < 0 ? '−' : ''}${s} %`
  return `${v < 0 ? '−' : v > 0 ? '+' : ''}${s} %`
}

/** Oracle price (integer with `decimals`) -> "$97,412 / BTC". */
export function formatPrice(price: bigint, decimals: number): string {
  const whole = price / 10n ** BigInt(decimals)
  return `$${whole.toLocaleString('en-US')} / BTC`
}

const UNITS: [number, string, string][] = [
  [604800, 'week', 'weeks'],
  [86400, 'day', 'days'],
  [3600, 'h', 'h'],
  [60, 'min', 'min'],
]
/** Seconds -> "1 week", "2 days", "12 h", "90 min". Exact multiples only get the larger unit. */
export function formatInterval(seconds: number): string {
  for (const [n, one, many] of UNITS) {
    if (seconds >= n && seconds % n === 0) {
      const k = seconds / n
      return `${k} ${k === 1 ? one : many}`
    }
  }
  return `${seconds} s`
}

/** Seconds until -> "in 2 days 04 h", "in 3 h 05 min", "in 4 min", "now". */
export function formatCountdown(seconds: number): string {
  if (seconds <= 0) return 'now'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d >= 1) return `in ${d} ${d === 1 ? 'day' : 'days'} ${String(h).padStart(2, '0')} h`
  if (h >= 1) return `in ${h} h ${String(m).padStart(2, '0')} min`
  return `in ${Math.max(1, m)} min`
}

/** Seconds ago -> "12 s ago", "3 min ago", "2 h ago", "4 days ago". */
export function formatAgo(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.floor(seconds))} s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 172800) return `${Math.floor(seconds / 3600)} h ago`
  return `${Math.floor(seconds / 86400)} days ago`
}

/** Unix seconds -> local "YYYY-MM-DD HH:mm". */
export function formatDateTime(unix: number): string {
  const d = new Date(unix * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
export const formatDate = (unix: number): string => formatDateTime(unix).slice(0, 10)

export function shortHex(h: string): string {
  const f = /^0x[0-9a-fA-F]+$/.test(h) ? fullHex(h) : h
  return f.length > 12 ? `${f.slice(0, 6)}…${f.slice(-4)}` : f
}

/** 0x + 64 hex, padded (the form wallets show). */
export function fullHex(v: string | bigint): string {
  return `0x${BigInt(v).toString(16).padStart(64, '0')}`
}

/** "0x05c29e0f…" -> ["0x05c2", "9e0f", ...]: groups of 4 for reading by eye (DCA-UX §0.7). */
export function groupAddress(v: string | bigint): string[] {
  const hex = fullHex(v).slice(2)
  const groups: string[] = []
  for (let i = 0; i < hex.length; i += 4) groups.push(hex.slice(i, i + 4))
  groups[0] = `0x${groups[0]}`
  return groups
}

export const sameAddress = (a: string | bigint | null | undefined, b: string | bigint | null | undefined): boolean =>
  a !== null && a !== undefined && b !== null && b !== undefined && BigInt(a) === BigInt(b)

export function isZero(a: string | bigint | null | undefined): boolean {
  if (a === null || a === undefined) return true
  if (typeof a === 'bigint') return a === 0n
  return /^0x0*$/i.test(a.trim()) || a.trim() === '0'
}

const HEX_FELT = /^0x[0-9a-fA-F]{1,64}$/
/** A Starknet address: 0x + up to 64 hex, below the field prime, not zero. */
export function isStarknetAddress(s: string): boolean {
  const t = s.trim()
  if (!HEX_FELT.test(t)) return false
  const v = BigInt(t)
  return v > 0n && v < 2n ** 251n + 17n * 2n ** 192n + 1n
}

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/** sats × (price / 10^decimals USD per BTC) -> "$167.85" (rounded down to the cent). */
export function satsToUsd(sats: bigint, price: bigint, decimals: number): string {
  const cents = (sats * price * 100n) / (10n ** BigInt(decimals) * 100_000_000n)
  return (Number(cents) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}
