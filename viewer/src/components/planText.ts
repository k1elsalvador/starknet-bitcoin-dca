/** Small text helpers shared by plan components (re-exports keep imports short). */
import { DEFAULT_WORKER } from '../lib/config'
import { reducedAllowance } from '../lib/calls'
import { formatInterval, formatUsdc, fullHex, isStarknetAddress, isZero, parseUsdc, sameAddress, usdc } from '../lib/units'

export { formatInterval, formatUsdc, isStarknetAddress, isZero, parseUsdc, usdc }

export const reducedLabel = (allowance: bigint, by: bigint): string =>
  `${usdc(reducedAllowance(allowance, by))} (current ${usdc(allowance)} − ${usdc(by)})`

/** "K1 worker (pinned)" / "anyone" / "custom executor: 0x…" (handoff: never ambiguous). */
export function executorText(addr: string, customs: { label: string; executorAddress: string | null }[] = []): string {
  if (isZero(addr)) return 'anyone (permissionless)'
  if (DEFAULT_WORKER.executorAddress && sameAddress(addr, DEFAULT_WORKER.executorAddress)) return 'K1 worker (pinned)'
  const c = customs.find((w) => w.executorAddress && sameAddress(w.executorAddress, addr))
  return `custom executor${c ? ` "${c.label}"` : ''}: ${fullHex(addr)}`
}
