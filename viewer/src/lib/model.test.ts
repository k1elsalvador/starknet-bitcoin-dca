import { describe, expect, it } from 'vitest'
import {
  authorizedTotal, buysCovered, costFraction, decodePlan, eligibleNow, fundedAmount, planStatus, slotAt, validateDraft, vsOracle,
  type Plan, type PlanView,
} from './model'
import type { PlanDraft } from './calls'
import { formatCountdown, formatInterval, formatPct, formatUsdc, groupAddress, parseUsdc, shortHex } from './units'

const plan = (o: Partial<Plan> = {}): Plan => ({
  id: 1n, owner: '0x1', allowedExecutor: '0x0', generation: 0n, amountIn: 25_000_000n, interval: 3600, nextAt: 10_000,
  window: 600, remaining: 5, maxSlippageBps: 30, maxWorkerFee: 50_000n, epoch: 0n, paused: false, exists: true, ...o,
})
const view = (p: Partial<Plan> = {}, o: Partial<PlanView> = {}): PlanView => ({ plan: plan(p), cancelled: false, revoked: false, executions: 0, ...o })

describe('decodePlan', () => {
  it('follows struct Plan field order', () => {
    const p = decodePlan(3n, ['0xa', '0xb', '0x1', '0x1312d00', '0xe10', '0x64', '0x258', '0x5', '0x1e', '0xc350', '0x2', '0x1', '0x1'])
    expect(p).toMatchObject({ id: 3n, owner: '0xa', allowedExecutor: '0xb', generation: 1n, amountIn: 20_000_000n, interval: 3600, nextAt: 100, window: 600, remaining: 5, maxSlippageBps: 30, maxWorkerFee: 50_000n, epoch: 2n, paused: true, exists: true })
    expect(() => decodePlan(1n, ['0x1'])).toThrow()
  })
})

describe('slotAt mirrors the contract', () => {
  const p = { nextAt: 10_000, interval: 3600, window: 600 }
  it('before next_at: closed, slot = next_at', () => expect(slotAt(p, 9_999)).toEqual({ open: false, slot: 10_000, skipped: 0 }))
  it('inside the window: open', () => expect(slotAt(p, 10_600)).toEqual({ open: true, slot: 10_000, skipped: 0 }))
  it('after the window: closed, next slot', () => expect(slotAt(p, 10_601)).toEqual({ open: false, slot: 13_600, skipped: 0 }))
  it('missed slots are skipped', () => expect(slotAt(p, 10_000 + 3 * 3600 + 5)).toEqual({ open: true, slot: 20_800, skipped: 3 }))
})

describe('plan status pills', () => {
  it('covers each state', () => {
    expect(planStatus(view(), 9_000, 100_000_000n).label).toBe('Active')
    expect(planStatus(view(), 10_100, 100_000_000n).label).toBe('Due now')
    expect(planStatus(view(), 10_100, 1n).label).toBe('Underfunded')
    expect(planStatus(view(), 11_000, 100_000_000n).label).toBe('Missed slot')
    expect(planStatus(view({ paused: true }), 10_100, 100_000_000n).label).toBe('Paused')
    expect(planStatus(view({}, { revoked: true }), 10_100, 100_000_000n).label).toBe('Revoked')
    expect(planStatus(view({ remaining: 0 }, { executions: 3 }), 0, 0n).label).toBe('Finished')
    expect(planStatus(view({ remaining: 0 }, { cancelled: true, executions: 3 }), 0, 0n).label).toBe('Cancelled')
  })
})

describe('the three numbers', () => {
  const vs = [
    view({ id: 1n, amountIn: 25_000_000n, remaining: 4 }),
    view({ id: 2n, amountIn: 20_000_000n, remaining: 2, paused: true }),
    view({ id: 3n, amountIn: 50_000_000n, remaining: 3 }, { revoked: true }),
    view({ id: 4n, amountIn: 30_000_000n, remaining: 0 }),
  ]
  it('authorized = Σ remaining × amount_in over live plans (paused included, revoked/finished excluded)', () => {
    expect(authorizedTotal(vs)).toBe(140_000_000n)
  })
  it('eligible now = Σ amount_in of open, unpaused plans', () => {
    expect(eligibleNow(vs, 10_100)).toBe(25_000_000n)
    expect(eligibleNow(vs, 9_000)).toBe(0n)
  })
  it('funded = min(balance, allowance); buys covered uses the smallest live amount', () => {
    expect(fundedAmount(5n, 9n)).toBe(5n)
    expect(fundedAmount(9n, 5n)).toBe(5n)
    expect(buysCovered(100_000_000n, vs)).toBe(5)
    expect(buysCovered(1n, [])).toBeUndefined()
  })
})

describe('draft validation', () => {
  const now = 1_765_000_000
  const d: PlanDraft = { amountIn: 25_000_000n, interval: 86400, firstAt: now + 300, remaining: 12, window: 86400, maxSlippageBps: 30, maxWorkerFee: 50_000n, allowedExecutor: '0x0' }
  it('accepts the defaults', () => expect(validateDraft(d, now)).toEqual([]))
  it('rejects each contract range and the 20 USDC viewer minimum', () => {
    expect(validateDraft({ ...d, amountIn: 19_999_999n }, now)[0]).toMatch(/viewer's minimum/)
    expect(validateDraft({ ...d, amountIn: 999_999n }, now)[0]).toMatch(/contract minimum/)
    expect(validateDraft({ ...d, interval: 3599, window: 300 }, now)[0]).toMatch(/Interval/)
    expect(validateDraft({ ...d, window: 299 }, now)[0]).toMatch(/Window/)
    expect(validateDraft({ ...d, window: 86401 }, now)[0]).toMatch(/Window/)
    expect(validateDraft({ ...d, maxSlippageBps: 9 }, now)[0]).toMatch(/slippage/)
    expect(validateDraft({ ...d, maxSlippageBps: 201 }, now)[0]).toMatch(/slippage/)
    expect(validateDraft({ ...d, maxWorkerFee: 2_500_001n }, now)[0]).toMatch(/fee/)
    expect(validateDraft({ ...d, amountIn: 100_000_000n, maxWorkerFee: 1_000_001n }, now)[0]).toMatch(/fee/)
    expect(validateDraft({ ...d, firstAt: now - 601 }, now)[0]).toMatch(/past/)
    expect(validateDraft({ ...d, remaining: 0 }, now)[0]).toMatch(/Number of buys/)
    expect(validateDraft({ ...d, allowedExecutor: '0xzz' }, now)[0]).toMatch(/Executor/)
  })
})

describe('costs and units', () => {
  it('cost fraction: (0.13 % × amount + max fee) / amount', () => {
    expect(costFraction(25_000_000n, 50_000n)).toBeCloseTo(0.0033, 6)
    expect(costFraction(5_000_000n, 50_000n)).toBeCloseTo(0.0113, 6)
  })
  it('vs oracle for the Sepolia smoke buy', () => {
    // swap_in 19.95 USDC at $90,000 -> fair 22,166 sats; delivered 22,166
    expect(vsOracle({ swapIn: 19_950_000n, amountOut: 22_166n, oraclePrice: 9_000_000_000_000n, oracleDecimals: 8 })).toBeCloseTo(0, 4)
    expect(vsOracle({ swapIn: 19_950_000n, amountOut: 22_000n, oraclePrice: 9_000_000_000_000n, oracleDecimals: 8 })!).toBeLessThan(0)
  })
  it('formatters', () => {
    expect(parseUsdc('25')).toBe(25_000_000n)
    expect(parseUsdc('0.0000001')).toBeUndefined()
    expect(parseUsdc('1e3')).toBeUndefined()
    expect(formatUsdc(1_250_000_000n)).toBe('1,250.00')
    expect(formatUsdc(45_000n)).toBe('0.045')
    expect(formatInterval(604800)).toBe('1 week')
    expect(formatInterval(7200)).toBe('2 h')
    expect(formatInterval(86400 * 3)).toBe('3 days')
    expect(formatCountdown(2 * 86400 + 4 * 3600)).toBe('in 2 days 04 h')
    expect(formatPct(-0.0019, true)).toBe('−0.19 %')
    expect(groupAddress('0x5c2')).toHaveLength(16)
    expect(groupAddress('0x5c2')[0]).toBe('0x0000')
    expect(shortHex('0x5eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f')).toBe('0x05ee…1f0f')
  })
})
