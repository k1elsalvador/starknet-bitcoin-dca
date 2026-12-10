import { describe, expect, it } from 'vitest'
import fixture from '../test/fixtures/garden_conversion_mainnet.json'
import type { Call } from './calls'
import { allPass, checkSweepCalls, GardenApi, GardenError, secretHashWords, sweepCalls, verifyOrder, type GardenOrder, type SweepExpectation } from './garden'

// The must-pass case (ARCHITECTURE.md §5.2): a real mainnet Garden order (refill-worker/test/fixtures/conversion.json).
const ORDER = fixture.garden.record as unknown as GardenOrder
const X: SweepExpectation = {
  owner: fixture.account,
  sats: 29_927n,
  destination: 'bc1qlfmsxtcaf5f9f6k4g4vcng88tp88g8atl2c5pa',
  sourceAsset: 'starknet:strkbtc',
  destinationAsset: 'bitcoin:btc',
  htlc: fixture.garden.assetHtlc,
  token: fixture.garden.assetToken,
  maxSourceTimelock: 86_400,
  minDestinationTimelock: 12,
  minDestinationBps: 9850,
  sweepCap: 5_000_000n,
}
const clone = (): GardenOrder => JSON.parse(JSON.stringify(ORDER))
const failed = (o: GardenOrder, x: SweepExpectation = X): string[] => verifyOrder(o, x).filter((c) => !c.ok).map((c) => c.id)

describe('order verification (§5.2 Verify)', () => {
  it('the real mainnet order verifies (must pass)', () => {
    expect(failed(ORDER)).toEqual([])
    expect(allPass(verifyOrder(ORDER, X))).toBe(true)
  })

  it('the rebuilt initiate calldata equals the record, and the approve is exact', () => {
    const calls = sweepCalls(ORDER, X)
    expect(calls.map((c) => c.entrypoint)).toEqual(['approve', 'initiate'])
    expect(calls[0].calldata.map(BigInt)).toEqual([BigInt(X.htlc), 29_927n, 0n])
    // Garden's own initiate_transaction for this order says the same thing; we do not read it, we rebuild it.
    expect(calls[1].calldata.map(BigInt)).toEqual(fixture.garden.create.initiate_transaction.calldata.map(BigInt))
    expect(checkSweepCalls(calls, ORDER, X)).toEqual([])
  })

  const tamper: [string, (o: GardenOrder) => void, string][] = [
    ['wrong destination', (o) => (o.destination_swap.redeemer = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'), 'destination'],
    ['wrong HTLC', (o) => (o.source_swap.htlc_address = '0x017e710c280d549c3a0d16666c25bb741bfeabee1886a12edc1133ade252035f'), 'htlc'],
    ['wrong token', (o) => (o.source_swap.token_address = '0x0496bef3ed20371382fbe0ca6a5a64252c5c848f9f1f0cccf8110fc4def912d5'), 'token'],
    ['mismatched secret_hash', (o) => (o.destination_swap.secret_hash = 'ff' + o.destination_swap.secret_hash.slice(2)), 'secret_hash'],
    ['malformed secret_hash', (o) => { o.source_swap.secret_hash = 'zz'; o.destination_swap.secret_hash = 'zz' }, 'secret_hash'],
    ['long source timelock', (o) => (o.source_swap.timelock = 86_401), 'source_timelock'],
    ['zero source timelock', (o) => (o.source_swap.timelock = 0), 'source_timelock'],
    ['short Bitcoin timelock', (o) => (o.destination_swap.timelock = 1), 'destination_timelock'],
    ['different amount', (o) => (o.source_swap.amount = '29928'), 'source_amount'],
    ['too little BTC out', (o) => (o.destination_swap.amount = '29000'), 'destination_amount'],
    ['someone else pays', (o) => (o.source_swap.initiator = '0x0123'), 'initiator'],
    ['already initiated', (o) => (o.source_swap.initiate_tx_hash = '0xabc'), 'not_initiated'],
    ['wrong source asset', (o) => (o.source_swap.asset = 'starknet:wbtc'), 'source_asset'],
    ['wrong destination asset', (o) => (o.destination_swap.asset = 'bitcoin_testnet:btc'), 'destination_asset'],
    ['zero redeemer', (o) => (o.source_swap.redeemer = '0x0'), 'redeemer'],
  ]
  for (const [name, mutate, id] of tamper) {
    it(`refuses to sign: ${name}`, () => {
      const o = clone()
      mutate(o)
      expect(failed(o)).toContain(id)
      expect(() => sweepCalls(o, X)).toThrow(/did not verify/)
    })
  }

  it('refuses above the sweep cap', () => expect(failed(ORDER, { ...X, sweepCap: 29_926n })).toContain('cap'))
  it('refuses an expired or past-deadline order when the time is known', () => {
    expect(failed({ ...clone(), status: 'expired', deadline: 2_000_000_000 }, { ...X, now: 1_796_000_000 })).toContain('deadline')
    expect(failed({ ...clone(), deadline: 1_796_000_030 }, { ...X, now: 1_796_000_000 })).toContain('deadline')
    expect(failed({ ...clone(), status: 'not_initiated', deadline: 1_796_003_600 }, { ...X, now: 1_796_000_000 })).toEqual([])
  })
})

describe('last gate before the wallet', () => {
  const good = sweepCalls(ORDER, X)
  const mod = (i: number, f: (c: Call) => Call): Call[] => good.map((c, k) => (k === i ? f({ ...c, calldata: [...c.calldata] }) : c))
  it("refuses Garden's unlimited approve", () => {
    const ap = fixture.garden.create.approval_transaction
    const unlimited = mod(0, (c) => ({ ...c, calldata: ap.calldata.map((v) => BigInt(v).toString()) }))
    expect(checkSweepCalls(unlimited, ORDER, X)).toContain('approve amount must equal the swept amount exactly')
  })
  it('refuses a different spender, extra calls, or changed initiate arguments', () => {
    expect(checkSweepCalls(mod(0, (c) => ({ ...c, calldata: ['0x1234', c.calldata[1], '0'] })), ORDER, X)).toContain('approve spender must be the pinned HTLC')
    expect(checkSweepCalls([...good, good[0]], ORDER, X)[0]).toMatch(/expected 2 calls/)
    expect(checkSweepCalls(mod(1, (c) => ({ ...c, calldata: c.calldata.map((v, k) => (k === 1 ? '999999' : v)) })), ORDER, X)).toContain('initiate arguments differ from the verified order')
    expect(checkSweepCalls(mod(1, (c) => ({ ...c, entrypoint: 'initiate_with_destination_data' })), ORDER, X)).toContain('call 2 must be initiate on the pinned HTLC')
  })
  it('splits secret_hash into [u128; 2], high half first', () => {
    expect(secretHashWords('60159c00c0ffd6f77b3c623ec61952d117f11fbe22887d3cf66946db5b11e440')).toEqual([0x60159c00c0ffd6f77b3c623ec61952d1n, 0x17f11fbe22887d3cf66946db5b11e440n])
  })
})

describe('Garden API states (DCA-UX §6.5)', () => {
  const resp = (status: number, body: unknown) => new Response(body === undefined ? 'x' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const api = (f: (u: string, i?: RequestInit) => Promise<Response>) => new GardenApi('https://g.example/v2', f)
  const kind = async (p: Promise<unknown>) => {
    try {
      await p
      return 'ok'
    } catch (e) {
      return e instanceof GardenError ? e.failure.kind : 'other'
    }
  }
  const req = { source: { asset: 'a', owner: '0x1', amount: '1' }, destination: { asset: 'b', owner: 'bc1q', amount: '1' }, solver_id: 's' }

  it('401 / 403 on POST /orders is the App-ID state', async () => {
    expect(await kind(api(async () => resp(401, { status: 'Error', error: 'missing garden-app-id' })).createOrder(req))).toBe('app_id_required')
    expect(await kind(api(async () => resp(403, undefined)).createOrder(req))).toBe('app_id_required')
  })
  it('a network or CORS failure means the order cannot be verified', async () => {
    expect(await kind(api(async () => { throw new TypeError('Failed to fetch') }).getOrder('a'.repeat(64)))).toBe('unavailable')
  })
  it('"no quotes available" and "insufficient liquidity" are the normal disabled state', async () => {
    expect(await kind(api(async () => resp(400, { status: 'Error', error: 'no quotes available' })).quote('a', 'b', 1n))).toBe('no_quotes')
    expect(await kind(api(async () => resp(400, { status: 'Error', error: 'insufficient liquidity' })).quote('a', 'b', 1n))).toBe('no_quotes')
  })
  it('sends garden-app-id only when the user set one, never cookies', async () => {
    const seen: RequestInit[] = []
    const f = async (_u: string, i?: RequestInit) => {
      seen.push(i!)
      return resp(200, { status: 'Ok', result: { order_id: 'b'.repeat(64) } })
    }
    expect(await api(f).createOrder(req)).toBe('b'.repeat(64))
    expect(await api(f).createOrder(req, 'my-app-id')).toBe('b'.repeat(64))
    expect((seen[0].headers as Record<string, string>)['garden-app-id']).toBeUndefined()
    expect((seen[1].headers as Record<string, string>)['garden-app-id']).toBe('my-app-id')
    expect(seen.every((i) => i.credentials === 'omit')).toBe(true)
  })
})
