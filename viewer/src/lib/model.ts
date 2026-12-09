/** On-chain types, decoders and the derived numbers the UI shows (Authorized / Eligible now / Funded). */
import { hash } from 'starknet'
import { POLICY } from './config'
import type { PlanDraft } from './calls'
import { formatInterval, formatUsdc, isStarknetAddress, isZero } from './units'

export interface Plan {
  id: bigint
  owner: string
  allowedExecutor: string
  generation: bigint
  amountIn: bigint
  interval: number
  nextAt: number
  window: number
  remaining: number
  maxSlippageBps: number
  maxWorkerFee: bigint
  epoch: bigint
  paused: boolean
  exists: boolean
}

export interface ExecutedEvent {
  planId: bigint
  owner: string
  executor: string
  amountIn: bigint
  workerFee: bigint
  swapIn: bigint
  amountOut: bigint
  minOut: bigint
  oraclePrice: bigint
  oracleDecimals: number
  oracleUpdatedAt: number
  usdcFallback: boolean
  skipped: number
  remaining: number
  nextAt: number
}

export interface PlanCreatedEvent {
  owner: string
  planId: bigint
  allowedExecutor: string
  generation: bigint
  amountIn: bigint
  interval: number
  firstAt: number
  window: number
  remaining: number
  maxSlippageBps: number
  maxWorkerFee: bigint
}

export const SEL = {
  PlanCreated: hash.getSelectorFromName('PlanCreated'),
  PlanCancelled: hash.getSelectorFromName('PlanCancelled'),
  AllRevoked: hash.getSelectorFromName('AllRevoked'),
  Executed: hash.getSelectorFromName('Executed'),
} as const

const b = (x: string | undefined): bigint => {
  if (x === undefined) throw new Error('short data')
  return BigInt(x)
}
const n = (x: string | undefined): number => Number(b(x))
const u256 = (lo: string | undefined, hi: string | undefined): bigint => b(lo) + (b(hi) << 128n)
const hex = (x: string | undefined): string => '0x' + b(x).toString(16)

/** `get_plan` -> Plan (13 felts, field order of `struct Plan`). */
export function decodePlan(id: bigint, r: string[]): Plan {
  if (r.length < 13) throw new Error(`get_plan returned ${r.length} felts`)
  return {
    id,
    owner: hex(r[0]),
    allowedExecutor: hex(r[1]),
    generation: b(r[2]),
    amountIn: b(r[3]),
    interval: n(r[4]),
    nextAt: n(r[5]),
    window: n(r[6]),
    remaining: n(r[7]),
    maxSlippageBps: n(r[8]),
    maxWorkerFee: b(r[9]),
    epoch: b(r[10]),
    paused: b(r[11]) === 1n,
    exists: b(r[12]) === 1n,
  }
}

/** `Executed`: keys [selector, plan_id, owner], data 15 felts (u256s as low, high). */
export function decodeExecuted(keys: string[], data: string[]): ExecutedEvent {
  if (keys.length !== 3 || BigInt(keys[0]) !== BigInt(SEL.Executed)) throw new Error('not an Executed event')
  if (data.length !== 15) throw new Error(`Executed has ${data.length} data felts, expected 15`)
  return {
    planId: b(keys[1]),
    owner: hex(keys[2]),
    executor: hex(data[0]),
    amountIn: b(data[1]),
    workerFee: b(data[2]),
    swapIn: b(data[3]),
    amountOut: u256(data[4], data[5]),
    minOut: u256(data[6], data[7]),
    oraclePrice: b(data[8]),
    oracleDecimals: n(data[9]),
    oracleUpdatedAt: n(data[10]),
    usdcFallback: b(data[11]) === 1n,
    skipped: n(data[12]),
    remaining: n(data[13]),
    nextAt: n(data[14]),
  }
}

/** `PlanCreated`: keys [selector, owner, plan_id], data 9 felts. */
export function decodePlanCreated(keys: string[], data: string[]): PlanCreatedEvent {
  if (keys.length !== 3 || BigInt(keys[0]) !== BigInt(SEL.PlanCreated)) throw new Error('not a PlanCreated event')
  if (data.length !== 9) throw new Error(`PlanCreated has ${data.length} data felts, expected 9`)
  return {
    owner: hex(keys[1]),
    planId: b(keys[2]),
    allowedExecutor: hex(data[0]),
    generation: b(data[1]),
    amountIn: b(data[2]),
    interval: n(data[3]),
    firstAt: n(data[4]),
    window: n(data[5]),
    remaining: n(data[6]),
    maxSlippageBps: n(data[7]),
    maxWorkerFee: b(data[8]),
  }
}

// ------------------------------------------------------------------ schedule (mirrors `slot_at` in dca_registry.cairo)

/** `(open, slot_start_or_next, skipped)` exactly as the contract computes it. */
export function slotAt(p: Pick<Plan, 'nextAt' | 'interval' | 'window'>, now: number): { open: boolean; slot: number; skipped: number } {
  if (now < p.nextAt) return { open: false, slot: p.nextAt, skipped: 0 }
  const elapsed = now - p.nextAt
  const k = Math.floor(elapsed / p.interval)
  const start = p.nextAt + k * p.interval
  return elapsed - k * p.interval <= p.window ? { open: true, slot: start, skipped: k } : { open: false, slot: start + p.interval, skipped: k }
}

export interface PlanView {
  plan: Plan
  created?: { block: number; txHash: string; firstAt: number; remaining: number }
  cancelled: boolean
  revoked: boolean
  executions: number
}

export const isLive = (v: PlanView): boolean => v.plan.exists && !v.revoked && v.plan.remaining > 0

export type Tone = 'ok' | 'neutral' | 'danger' | 'blue' | 'warn'
export interface PlanStatus {
  label: string
  tone: Tone
  note?: string
  /** When the next buy may run (unix), or null when it never will. */
  nextBuy: number | null
  due: boolean
}

/** Pill for a plan (DCA-UX §4.4). `funded` = min(balance, allowance). */
export function planStatus(v: PlanView, now: number, funded: bigint | undefined): PlanStatus {
  const p = v.plan
  if (!p.exists) return { label: 'Unknown', tone: 'neutral', nextBuy: null, due: false }
  if (v.revoked) return { label: 'Revoked', tone: 'neutral', note: 'Stopped by "Stop everything". A revoked plan can never run again.', nextBuy: null, due: false }
  if (p.remaining === 0) {
    return v.cancelled || v.executions === 0
      ? { label: 'Cancelled', tone: 'neutral', nextBuy: null, due: false }
      : { label: 'Finished', tone: 'neutral', nextBuy: null, due: false }
  }
  const s = slotAt(p, now)
  if (p.paused) return { label: 'Paused', tone: 'neutral', note: 'Buys that fall in the pause are skipped, not saved up.', nextBuy: null, due: false }
  if (s.open) {
    if (funded !== undefined && funded < p.amountIn) return { label: 'Underfunded', tone: 'warn', note: 'Due now, but your USDC balance or allowance is below one buy.', nextBuy: s.slot, due: true }
    return { label: 'Due now', tone: 'blue', nextBuy: s.slot, due: true }
  }
  if (now >= p.nextAt) return { label: 'Missed slot', tone: 'warn', note: 'Skipped, not charged.', nextBuy: s.slot, due: false }
  if (funded !== undefined && funded < p.amountIn) return { label: 'Underfunded', tone: 'warn', note: 'Your USDC balance or allowance is below one buy.', nextBuy: s.slot, due: false }
  return { label: 'Active', tone: 'ok', nextBuy: s.slot, due: false }
}

// ------------------------------------------------------------------ the three numbers (DCA-UX §4.3)

/** Authorized = Σ over live plans of remaining × amount_in (paused plans included: resuming spends). */
export const authorizedTotal = (views: PlanView[]): bigint =>
  views.filter(isLive).reduce((s, v) => s + v.plan.amountIn * BigInt(v.plan.remaining), 0n)

/** Eligible now = Σ amount_in over plans whose slot is open and that are not paused. */
export const eligibleNow = (views: PlanView[], now: number): bigint =>
  views.filter((v) => isLive(v) && !v.plan.paused && slotAt(v.plan, now).open).reduce((s, v) => s + v.plan.amountIn, 0n)

/** Funded = min(USDC balance, allowance to the registry). */
export const fundedAmount = (balance: bigint, allowance: bigint): bigint => (balance < allowance ? balance : allowance)

/** How many more buys the allowance covers at the smallest live amount_in (undefined without plans). */
export function buysCovered(allowance: bigint, views: PlanView[]): number | undefined {
  const live = views.filter(isLive)
  if (live.length === 0) return undefined
  const min = live.reduce((m, v) => (v.plan.amountIn < m ? v.plan.amountIn : m), live[0].plan.amountIn)
  return Number(allowance / min)
}

// ------------------------------------------------------------------ draft validation (mirrors create_plan's asserts + viewer policy)

export function validateDraft(d: PlanDraft, now: number): string[] {
  const e: string[] = []
  if (d.amountIn < POLICY.contractMinAmountIn) e.push('Below the contract minimum of 1.00 USDC.')
  else if (d.amountIn < POLICY.minBuyUsdc) e.push(`Below this viewer's minimum of ${formatUsdc(POLICY.minBuyUsdc)} USDC per buy.`)
  const [imin, imax] = POLICY.intervalRange
  if (!Number.isInteger(d.interval) || d.interval < imin || d.interval > imax) e.push('Interval must be between 1 hour and 366 days.')
  if (!Number.isInteger(d.remaining) || d.remaining < 1 || d.remaining > POLICY.maxCount) e.push(`Number of buys must be 1 to ${POLICY.maxCount.toLocaleString('en-US')}.`)
  if (!Number.isInteger(d.window) || d.window < POLICY.minWindow || d.window > d.interval) e.push(`Window must be between 5 min and the interval (${formatInterval(d.interval)}).`)
  const [smin, smax] = POLICY.slippageRange
  if (!Number.isInteger(d.maxSlippageBps) || d.maxSlippageBps < smin || d.maxSlippageBps > smax) e.push(`Max slippage must be ${smin}–${smax} bps.`)
  const feeCap = d.amountIn / 10n < POLICY.maxWorkerFeeCap ? d.amountIn / 10n : POLICY.maxWorkerFeeCap
  if (d.maxWorkerFee < 0n || d.maxWorkerFee > feeCap) e.push(`Max fee per buy must be at most ${formatUsdc(feeCap)} USDC (1 USDC or a tenth of the buy, whichever is lower).`)
  if (d.firstAt < now - POLICY.firstAtGrace) e.push('This date is in the past.')
  if (d.firstAt > now + 366 * 86400) e.push('First buy must be within 366 days.')
  if (!isZero(d.allowedExecutor) && !isStarknetAddress(d.allowedExecutor)) e.push('Executor is not a Starknet address.')
  return e
}

/** Cost of one buy as a fraction: (AVNU fee × amount + max worker fee) / amount (DCA-UX §4.2 step 1). */
export function costFraction(amountIn: bigint, maxWorkerFee: bigint): number {
  if (amountIn <= 0n) return 0
  const a = Number(amountIn)
  return (POLICY.avnuFeePct * a + Number(maxWorkerFee)) / a
}

/**
 * "vs oracle" for a history row: amount_out / fair − 1, fair = swap_in × 10^(dec+2) / price
 * (BTC/USD only, USDC assumed 1.0, DCA-UX §5.1). Negative = fewer sats than the oracle fair value.
 */
export function vsOracle(e: Pick<ExecutedEvent, 'swapIn' | 'amountOut' | 'oraclePrice' | 'oracleDecimals'>): number | undefined {
  if (e.oraclePrice === 0n) return undefined
  const fair = (e.swapIn * 10n ** BigInt(e.oracleDecimals + 2)) / e.oraclePrice
  if (fair === 0n) return undefined
  return Number(e.amountOut * 1_000_000n / fair) / 1_000_000 - 1
}
