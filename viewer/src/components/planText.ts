/** Small text helpers shared by plan components (re-exports keep imports short). */
import { DEFAULT_WORKER } from '../lib/config'
import { reducedAllowance } from '../lib/calls'
import { formatInterval, formatUsdc, fullHex, isStarknetAddress, isZero, parseUsdc, sameAddress, shortHex, usdc } from '../lib/units'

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

/** "you", "anyone", "K1 worker", a custom worker's label, or a short address (full text in Details). */
export function runBy(executor: string, owner: string | undefined, readOnly: boolean, customs: { label: string; executorAddress: string | null }[]): string {
  if (isZero(executor)) return 'anyone'
  if (owner && sameAddress(executor, owner)) return readOnly ? "the owner's own account" : 'you (this wallet)'
  if (DEFAULT_WORKER.executorAddress && sameAddress(executor, DEFAULT_WORKER.executorAddress)) return 'K1 worker'
  const c = customs.find((w) => w.executorAddress && sameAddress(w.executorAddress, executor))
  return c ? c.label : `executor ${shortHex(fullHex(executor))}`
}

