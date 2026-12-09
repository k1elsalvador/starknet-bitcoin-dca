/**
 * Calldata order for every write, pinned against contracts/src/interfaces.cairo. If a test here
 * changes, the wallet shows something different: review it like a contract change.
 */
import { describe, expect, it } from 'vitest'
import {
  addExecutionsCall, approveCall, cancelCalls, cancelPlanCall, createPlanCall, createPlansCalls, extendCalls, mintCall,
  pausePlanCall, resumePlanCall, revokeAllCall, setExactCalls, setExecutorCall, setLimitsCall, setRemainingCall, stopEverythingCalls,
  type PlanDraft,
} from './calls'

const REG = '0x05eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f'
const USDC = '0x68b083117163e154d73e7af8dace9c2eff5d907c21fdbb7992ac9a459162531'
const USDC_FULL = '0x068b083117163e154d73e7af8dace9c2eff5d907c21fdbb7992ac9a459162531'
const EXEC = '0x3d0b91074407f397ebb1358f2e905aac3c1c094a496ec7fdbef8251ce2b4d2b'
const EXEC_FULL = '0x03d0b91074407f397ebb1358f2e905aac3c1c094a496ec7fdbef8251ce2b4d2b'
const ZERO_FULL = '0x' + '0'.repeat(64)

const draft: PlanDraft = {
  amountIn: 25_000_000n, interval: 604_800, firstAt: 1_765_300_000, remaining: 12, window: 604_800,
  maxSlippageBps: 30, maxWorkerFee: 50_000n, allowedExecutor: EXEC,
}

describe('single calls', () => {
  it('approve(spender, amount: u256 low, high)', () => {
    expect(approveCall(USDC, REG, 300_000_000n)).toEqual({ contractAddress: USDC_FULL, entrypoint: 'approve', calldata: [REG, '300000000', '0'] })
    const big = (5n << 128n) + 7n
    expect(approveCall(USDC, REG, big).calldata).toEqual([REG, '7', '5'])
    expect(() => approveCall(USDC, REG, -1n)).toThrow()
  })
  it('create_plan(amount_in, interval, first_at, remaining, window, max_slippage_bps, max_worker_fee, allowed_executor)', () => {
    expect(createPlanCall(REG, draft)).toEqual({
      contractAddress: REG, entrypoint: 'create_plan',
      calldata: ['25000000', '604800', '1765300000', '12', '604800', '30', '50000', EXEC_FULL],
    })
    expect(createPlanCall(REG, { ...draft, allowedExecutor: '0x0' }).calldata[7]).toBe(ZERO_FULL)
  })
  it('plan owner functions', () => {
    expect(addExecutionsCall(REG, 7n, 4)).toEqual({ contractAddress: REG, entrypoint: 'add_executions', calldata: ['7', '4'] })
    expect(setRemainingCall(REG, 7n, 0)).toEqual({ contractAddress: REG, entrypoint: 'set_remaining', calldata: ['7', '0'] })
    expect(setLimitsCall(REG, 7n, 45, 80_000n, 3600)).toEqual({ contractAddress: REG, entrypoint: 'set_limits', calldata: ['7', '45', '80000', '3600'] })
    expect(setExecutorCall(REG, 7n, EXEC)).toEqual({ contractAddress: REG, entrypoint: 'set_executor', calldata: ['7', EXEC_FULL] })
    expect(pausePlanCall(REG, 7n)).toEqual({ contractAddress: REG, entrypoint: 'pause_plan', calldata: ['7'] })
    expect(resumePlanCall(REG, 7n)).toEqual({ contractAddress: REG, entrypoint: 'resume_plan', calldata: ['7'] })
    expect(cancelPlanCall(REG, 7n)).toEqual({ contractAddress: REG, entrypoint: 'cancel_plan', calldata: ['7'] })
    expect(revokeAllCall(REG)).toEqual({ contractAddress: REG, entrypoint: 'revoke_all', calldata: [] })
  })
  it('test-token mint(to, amount: u256)', () => {
    expect(mintCall(USDC, EXEC, 1_000_000_000n)).toEqual({ contractAddress: USDC_FULL, entrypoint: 'mint', calldata: [EXEC_FULL, '1000000000', '0'] })
  })
})

describe('composite flows and allowance arithmetic', () => {
  it('create: approve(current + amount × remaining) comes first, then create_plan', () => {
    const calls = createPlansCalls(USDC, REG, [draft], 275_000_000n)
    expect(calls.map((c) => c.entrypoint)).toEqual(['approve', 'create_plan'])
    expect(calls[0].calldata).toEqual([REG, String(275_000_000 + 25_000_000 * 12), '0'])
    expect(calls[0].contractAddress).toBe(USDC_FULL)
    expect(calls[1].contractAddress).toBe(REG)
  })
  it('create from zero allowance approves exactly the plan total', () => {
    expect(createPlansCalls(USDC, REG, [draft], 0n)[0].calldata[1]).toBe('300000000')
  })
  it('dates-as-plans: one approve for the sum, one create_plan per date (remaining = 1)', () => {
    const dates = [1_765_400_000, 1_768_000_000, 1_770_600_000].map((firstAt) => ({ ...draft, firstAt, remaining: 1, interval: 86400, window: 21600 }))
    const calls = createPlansCalls(USDC, REG, dates, 10_000_000n)
    expect(calls.map((c) => c.entrypoint)).toEqual(['approve', 'create_plan', 'create_plan', 'create_plan'])
    expect(calls[0].calldata[1]).toBe(String(10_000_000 + 3 * 25_000_000))
    expect(calls[2].calldata).toEqual(['25000000', '86400', '1768000000', '1', '21600', '30', '50000', EXEC_FULL])
    expect(() => createPlansCalls(USDC, REG, [], 0n)).toThrow()
  })
  it('extend: approve(current + n × amount_in), add_executions(n)', () => {
    const calls = extendCalls(USDC, REG, 17n, 25_000_000n, 4, 575_000_000n)
    expect(calls.map((c) => c.entrypoint)).toEqual(['approve', 'add_executions'])
    expect(calls[0].calldata[1]).toBe('675000000')
    expect(calls[1].calldata).toEqual(['17', '4'])
    expect(() => extendCalls(USDC, REG, 17n, 1n, 0, 0n)).toThrow()
  })
  it('set exactly: set_remaining then approve moved by the delta, never below 0', () => {
    expect(setExactCalls(USDC, REG, 17n, 25_000_000n, 9, 12, 100_000_000n).map((c) => c.calldata)).toEqual([['17', '12'], [REG, '175000000', '0']])
    expect(setExactCalls(USDC, REG, 17n, 25_000_000n, 9, 3, 200_000_000n)[1].calldata[1]).toBe('50000000')
    expect(setExactCalls(USDC, REG, 17n, 25_000_000n, 9, 0, 100_000_000n)[1].calldata[1]).toBe('0')
  })
  it('cancel: cancel_plan, then (optionally) approve(current − remaining × amount_in) floored at 0', () => {
    const withReduce = cancelCalls(USDC, REG, 17n, 25_000_000n, 11, 575_000_000n, true)
    expect(withReduce.map((c) => c.entrypoint)).toEqual(['cancel_plan', 'approve'])
    expect(withReduce[1].calldata[1]).toBe('300000000')
    expect(cancelCalls(USDC, REG, 17n, 25_000_000n, 11, 100_000_000n, true)[1].calldata[1]).toBe('0')
    expect(cancelCalls(USDC, REG, 17n, 25_000_000n, 11, 575_000_000n, false).map((c) => c.entrypoint)).toEqual(['cancel_plan'])
  })
  it('stop everything: revoke_all() then approve(registry, 0), in one multicall', () => {
    expect(stopEverythingCalls(USDC, REG)).toEqual([
      { contractAddress: REG, entrypoint: 'revoke_all', calldata: [] },
      { contractAddress: USDC_FULL, entrypoint: 'approve', calldata: [REG, '0', '0'] },
    ])
  })
})
