/**
 * Receipt verification (ARCHITECTURE.md §4.4, M5). A history row is "Verified on-chain" only if:
 *  1. receipts from at least TWO RPCs run by DIFFERENT operators were fetched and agree;
 *  2. the transaction SUCCEEDED and contains an event with `from_address == registry`,
 *     selector `Executed`, and keys `plan_id` and `owner` equal to the row's;
 *  3. the tx hash is not already bound to another row (no reuse across plans);
 *  4. the decoded amounts equal what the row claims (when the row came from the worker).
 * Anything else is a worker claim (unverified) or a mismatch. Pure: no I/O here.
 */
import { decodeExecuted, SEL, type ExecutedEvent } from './model'
import type { RpcReceipt } from './chain'
import { fullHex } from './units'

export type VerificationState = 'verified' | 'checking' | 'claim' | 'mismatch' | 'not_found'

export interface Candidate {
  txHash: string
  planId: bigint
  owner: string
  /** What the row says (from the worker's job.receipts or from an event read on one RPC). */
  claimed?: Partial<Pick<ExecutedEvent, 'amountIn' | 'amountOut' | 'workerFee'>>
}

export interface OperatorReceipt {
  operator: string
  receipt: RpcReceipt | null
}

export interface VerificationResult {
  state: VerificationState
  reason: string
  event?: ExecutedEvent
}

/** Row identity for the uniqueness rule: one tx hash may back exactly one (plan, owner) row. */
export const rowKey = (c: Pick<Candidate, 'planId' | 'owner'>): string => `${c.planId}:${fullHex(c.owner)}`

function matchingEvents(r: RpcReceipt, registry: string, c: Candidate): ExecutedEvent[] {
  const out: ExecutedEvent[] = []
  for (const e of r.events ?? []) {
    if (BigInt(e.from_address) !== BigInt(registry)) continue
    if (e.keys.length === 0 || BigInt(e.keys[0]) !== BigInt(SEL.Executed)) continue
    let ev: ExecutedEvent
    try {
      ev = decodeExecuted(e.keys, e.data)
    } catch {
      continue
    }
    if (ev.planId === c.planId && BigInt(ev.owner) === BigInt(c.owner)) out.push(ev)
  }
  return out
}

const sameEvent = (a: ExecutedEvent, b: ExecutedEvent): boolean =>
  (Object.keys(a) as (keyof ExecutedEvent)[]).every((k) => String(a[k]) === String(b[k]))

/**
 * @param bound tx hash (full hex) -> rowKey of the row it already verified. Updated on success.
 */
export function verifyReceipt(registry: string, c: Candidate, receipts: OperatorReceipt[], bound: Map<string, string>): VerificationResult {
  const tx = fullHex(c.txHash)
  const prior = bound.get(tx)
  if (prior !== undefined && prior !== rowKey(c)) return { state: 'mismatch', reason: `This transaction already backs another row (${prior}).` }

  const got = receipts.filter((r) => r.receipt !== null)
  const operators = new Set(got.map((r) => r.operator))
  if (got.length === 0) return { state: 'not_found', reason: 'No bundled RPC knows this transaction.' }
  for (const r of got) {
    if (fullHex(r.receipt!.transaction_hash) !== tx) return { state: 'mismatch', reason: `${r.operator} returned a receipt for another transaction.` }
    if (r.receipt!.execution_status !== 'SUCCEEDED') return { state: 'mismatch', reason: `The transaction ${r.receipt!.execution_status === 'REVERTED' ? 'reverted' : 'did not succeed'} (${r.operator}).` }
  }

  const perOp = got.map((r) => ({ op: r.operator, evs: matchingEvents(r.receipt!, registry, c) }))
  const missing = perOp.find((p) => p.evs.length !== 1)
  if (missing) {
    return { state: 'mismatch', reason: missing.evs.length === 0 ? `No Executed event of this registry for plan #${c.planId} and this owner in the transaction (${missing.op}).` : `More than one matching Executed event (${missing.op}).` }
  }
  const ev = perOp[0].evs[0]
  if (perOp.some((p) => !sameEvent(p.evs[0], ev))) return { state: 'mismatch', reason: 'The RPC endpoints disagree about this transaction.' }

  if (c.claimed) {
    const diffs: string[] = []
    if (c.claimed.amountIn !== undefined && c.claimed.amountIn !== ev.amountIn) diffs.push(`amount in: claimed ${c.claimed.amountIn}, chain ${ev.amountIn}`)
    if (c.claimed.amountOut !== undefined && c.claimed.amountOut !== ev.amountOut) diffs.push(`amount out: claimed ${c.claimed.amountOut}, chain ${ev.amountOut}`)
    if (c.claimed.workerFee !== undefined && c.claimed.workerFee !== ev.workerFee) diffs.push(`worker fee: claimed ${c.claimed.workerFee}, chain ${ev.workerFee}`)
    if (diffs.length) return { state: 'mismatch', reason: `Does not match the chain: ${diffs.join('; ')}.`, event: ev }
  }

  if (operators.size < 2) return { state: 'claim', reason: `Only one operator (${[...operators][0]}) returned this transaction so far; two are required.`, event: ev }
  bound.set(tx, rowKey(c))
  return { state: 'verified', reason: `Receipts from ${[...operators].join(' and ')} agree.`, event: ev }
}
