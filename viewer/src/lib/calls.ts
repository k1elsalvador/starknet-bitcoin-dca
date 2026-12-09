/**
 * Every transaction the viewer can ask a wallet to sign. Calldata order is PINNED by
 * src/lib/calls.test.ts against the contract ABI (contracts/src/interfaces.cairo). Nothing here
 * holds a key; the viewer never calls signMessage / signTypedData (T21).
 */
/** A Starknet call with felt-string calldata (assignable to starknet.js `Call`). */
export interface Call {
  contractAddress: string
  entrypoint: string
  calldata: string[]
}
import { fullHex } from './units'

const U128_MASK = (1n << 128n) - 1n
const dec = (v: bigint | number): string => BigInt(v).toString()
const addr = (a: string | bigint): string => fullHex(a)

/** ERC-20 `approve(spender, amount: u256)`: SETS the allowance (it does not add). */
export const approveCall = (token: string, spender: string, amount: bigint): Call => {
  if (amount < 0n) throw new Error('negative allowance')
  return { contractAddress: addr(token), entrypoint: 'approve', calldata: [addr(spender), dec(amount & U128_MASK), dec(amount >> 128n)] }
}

export interface PlanDraft {
  amountIn: bigint
  interval: number
  firstAt: number
  remaining: number
  window: number
  maxSlippageBps: number
  maxWorkerFee: bigint
  /** 0 = anyone may execute. */
  allowedExecutor: string
}

/** `create_plan(amount_in, interval, first_at, remaining, window, max_slippage_bps, max_worker_fee, allowed_executor)` */
export const createPlanCall = (registry: string, d: PlanDraft): Call => ({
  contractAddress: addr(registry),
  entrypoint: 'create_plan',
  calldata: [dec(d.amountIn), dec(d.interval), dec(d.firstAt), dec(d.remaining), dec(d.window), dec(d.maxSlippageBps), dec(d.maxWorkerFee), addr(d.allowedExecutor)],
})

export const addExecutionsCall = (registry: string, planId: bigint, n: number): Call => ({
  contractAddress: addr(registry), entrypoint: 'add_executions', calldata: [dec(planId), dec(n)],
})
export const setRemainingCall = (registry: string, planId: bigint, n: number): Call => ({
  contractAddress: addr(registry), entrypoint: 'set_remaining', calldata: [dec(planId), dec(n)],
})
/** `set_limits(plan_id, max_slippage_bps, max_worker_fee, window)`: bumps the plan's epoch. */
export const setLimitsCall = (registry: string, planId: bigint, maxSlippageBps: number, maxWorkerFee: bigint, window: number): Call => ({
  contractAddress: addr(registry), entrypoint: 'set_limits', calldata: [dec(planId), dec(maxSlippageBps), dec(maxWorkerFee), dec(window)],
})
/** `set_executor(plan_id, allowed_executor)`: bumps the plan's epoch. */
export const setExecutorCall = (registry: string, planId: bigint, executor: string): Call => ({
  contractAddress: addr(registry), entrypoint: 'set_executor', calldata: [dec(planId), addr(executor)],
})
export const pausePlanCall = (registry: string, planId: bigint): Call => ({
  contractAddress: addr(registry), entrypoint: 'pause_plan', calldata: [dec(planId)],
})
export const resumePlanCall = (registry: string, planId: bigint): Call => ({
  contractAddress: addr(registry), entrypoint: 'resume_plan', calldata: [dec(planId)],
})
export const cancelPlanCall = (registry: string, planId: bigint): Call => ({
  contractAddress: addr(registry), entrypoint: 'cancel_plan', calldata: [dec(planId)],
})
export const revokeAllCall = (registry: string): Call => ({
  contractAddress: addr(registry), entrypoint: 'revoke_all', calldata: [],
})
/** Test tokens only (MockERC20 on Sepolia): `mint(to, amount: u256)`. */
export const mintCall = (token: string, to: string, amount: bigint): Call => ({
  contractAddress: addr(token), entrypoint: 'mint', calldata: [addr(to), dec(amount & U128_MASK), dec(amount >> 128n)],
})

// ------------------------------------------------------------------ composite flows

/** Total USDC a set of drafts may pull: Σ amount_in × remaining. */
export const draftsTotal = (drafts: PlanDraft[]): bigint => drafts.reduce((s, d) => s + d.amountIn * BigInt(d.remaining), 0n)

/**
 * Create one or more plans: `[approve(registry, current + Σ new), create_plan…]`. The approve is
 * CUMULATIVE (DCA-UX §16.1, T15): ERC-20 approve overwrites, so it adds the new total to the
 * allowance the user already has for their other plans.
 */
export function createPlansCalls(token: string, registry: string, drafts: PlanDraft[], currentAllowance: bigint): Call[] {
  if (drafts.length === 0) throw new Error('no plans')
  return [approveCall(token, registry, currentAllowance + draftsTotal(drafts)), ...drafts.map((d) => createPlanCall(registry, d))]
}

/** Extend: `[approve(current + n × amount_in), add_executions(n)]`. */
export function extendCalls(token: string, registry: string, planId: bigint, amountIn: bigint, n: number, currentAllowance: bigint): Call[] {
  if (n <= 0) throw new Error('n must be positive')
  return [approveCall(token, registry, currentAllowance + amountIn * BigInt(n)), addExecutionsCall(registry, planId, n)]
}

/** Set remaining to exactly `n`; the allowance moves by the same delta (never below 0). */
export function setExactCalls(token: string, registry: string, planId: bigint, amountIn: bigint, current: number, n: number, currentAllowance: bigint): Call[] {
  const delta = amountIn * BigInt(n - current)
  const next = currentAllowance + delta
  return [setRemainingCall(registry, planId, n), approveCall(token, registry, next < 0n ? 0n : next)]
}

/** Cancel: `[cancel_plan(id)]`, plus `approve(current − remaining × amount_in)` when the user keeps the reduction (T20). */
export function cancelCalls(token: string, registry: string, planId: bigint, amountIn: bigint, remaining: number, currentAllowance: bigint, reduceAllowance: boolean): Call[] {
  const calls = [cancelPlanCall(registry, planId)]
  if (reduceAllowance) calls.push(approveCall(token, registry, reducedAllowance(currentAllowance, amountIn * BigInt(remaining))))
  return calls
}

/** "Stop everything" (ARCHITECTURE.md §7): one multicall `revoke_all()` + `approve(registry, 0)`. */
export function stopEverythingCalls(token: string, registry: string): Call[] {
  return [revokeAllCall(registry), approveCall(token, registry, 0n)]
}

export const reducedAllowance = (current: bigint, by: bigint): bigint => (current > by ? current - by : 0n)
