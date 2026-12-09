/** Receipt verifier (§4.4, M5): forged, cross-plan, duplicate and single-source receipts are rejected. */
import { describe, expect, it } from 'vitest'
import fixture from '../test/fixtures/execute_receipt_sepolia.json'
import type { RpcReceipt } from './chain'
import { verifyReceipt, type Candidate, type OperatorReceipt } from './verify'

const REG = '0x05eef49b3ea468565e6ac2c59f675a2646bf028be9db0e7ad9c515398b1d1f0f'
const OWNER = '0x014df0c007a84f8b82bdac010caa885f6b7d1f6160f3796787b826f5899ea6f8'
const TX = '0x0573f58bd06973c255f89fc89f4acf7bb4c738ccfdced539336b048f9628a637'
const receipt = fixture as unknown as RpcReceipt

const clone = (): RpcReceipt => JSON.parse(JSON.stringify(receipt))
const two = (a: RpcReceipt | null = receipt, b: RpcReceipt | null = receipt): OperatorReceipt[] => [
  { operator: 'publicnode.com', receipt: a },
  { operator: 'zan.top', receipt: b },
]
const good: Candidate = { txHash: TX, planId: 1n, owner: OWNER }

describe('verifyReceipt', () => {
  it('the real Sepolia execute receipt verifies with two operators, and decodes the amounts', () => {
    const r = verifyReceipt(REG, good, two(), new Map())
    expect(r.state).toBe('verified')
    expect(r.event?.amountIn).toBe(20_000_000n)
    expect(r.event?.workerFee).toBe(50_000n)
    expect(r.event?.swapIn).toBe(19_950_000n)
    expect(r.event?.amountOut).toBe(22_166n)
    expect(r.event?.minOut).toBe(22_099n)
    expect(r.event?.oraclePrice).toBe(9_000_000_000_000n)
    expect(r.event?.oracleDecimals).toBe(8)
    expect(r.event?.skipped).toBe(0)
  })
  it('a worker claim that matches the chain verifies', () => {
    expect(verifyReceipt(REG, { ...good, claimed: { amountIn: 20_000_000n, amountOut: 22_166n, workerFee: 50_000n } }, two(), new Map()).state).toBe('verified')
  })
  it('forged amounts are a mismatch', () => {
    const r = verifyReceipt(REG, { ...good, claimed: { amountOut: 25_512n } }, two(), new Map())
    expect(r.state).toBe('mismatch')
    expect(r.reason).toMatch(/claimed 25512, chain 22166/)
  })
  it('cross-plan: the receipt belongs to plan 1, a row for plan 2 is rejected', () => {
    expect(verifyReceipt(REG, { ...good, planId: 2n }, two(), new Map()).state).toBe('mismatch')
  })
  it('cross-owner: same plan id, another owner, is rejected', () => {
    expect(verifyReceipt(REG, { ...good, owner: '0x1234' }, two(), new Map()).state).toBe('mismatch')
  })
  it('an Executed event from another contract does not count', () => {
    const fake = clone()
    fake.events = fake.events.map((e) => ({ ...e, from_address: '0x0666' }))
    expect(verifyReceipt(REG, good, two(fake, fake), new Map()).state).toBe('mismatch')
  })
  it('a tx hash already bound to another row is rejected (no reuse)', () => {
    const bound = new Map<string, string>()
    expect(verifyReceipt(REG, good, two(), bound).state).toBe('verified')
    expect(verifyReceipt(REG, good, two(), bound).state).toBe('verified') // same row again is fine
    const other = { ...good, planId: 9n }
    expect(verifyReceipt(REG, other, two(), bound).reason).toMatch(/already backs another row/)
  })
  it('one operator only is a claim, not verified', () => {
    expect(verifyReceipt(REG, good, two(receipt, null), new Map()).state).toBe('claim')
    expect(verifyReceipt(REG, good, [{ operator: 'publicnode.com', receipt }], new Map()).state).toBe('claim')
  })
  it('operators that disagree are a mismatch', () => {
    const tampered = clone()
    const ev = tampered.events.find((e) => e.data.length === 15)!
    ev.data[4] = '0x6000' // amount_out low
    expect(verifyReceipt(REG, good, two(receipt, tampered), new Map()).reason).toMatch(/disagree/)
  })
  it('a reverted transaction is a mismatch', () => {
    const rev = { ...clone(), execution_status: 'REVERTED' }
    expect(verifyReceipt(REG, good, two(rev, rev), new Map()).state).toBe('mismatch')
  })
  it('a receipt for another tx hash is a mismatch; unknown everywhere is not_found', () => {
    const wrong = { ...clone(), transaction_hash: '0x1' }
    expect(verifyReceipt(REG, good, two(wrong, wrong), new Map()).state).toBe('mismatch')
    expect(verifyReceipt(REG, good, two(null, null), new Map()).state).toBe('not_found')
  })
})
