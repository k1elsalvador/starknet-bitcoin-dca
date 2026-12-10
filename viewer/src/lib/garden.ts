/**
 * Leg 2: strkBTC → native BTC through Garden, viewer-direct and user-present (ARCHITECTURE.md §5.2).
 *
 * The browser talks to Garden itself (quote, POST /orders, fresh GET /orders/<id>); nothing here
 * goes through a worker. The order record Garden returns is untrusted input: every field that ends
 * up in the signed calls is checked against the user's own intent and the bundle-pinned HTLC/token
 * (`verifyOrder`), and the calldata is rebuilt from the record, never copied from Garden's
 * `initiate_transaction` / `approval_transaction` (H6). Garden's gasless `initiate_with_signature`
 * is never used and the Starknet wallet never signs a message (M7, T21).
 */
import type { Call } from './calls'
import { fullHex, sameAddress } from './units'

// ------------------------------------------------------------------ order record (Garden v2 shape, SPIKES.md §1.3)

export interface GardenSwap {
  asset: string
  swap_id?: string
  chain?: string
  initiator: string
  redeemer: string
  timelock: number
  amount: string
  filled_amount?: string
  secret_hash: string
  htlc_address?: string
  token_address?: string
  initiate_tx_hash?: string
  redeem_tx_hash?: string
  refund_tx_hash?: string
  initiate_block_number?: string | null
  current_confirmations?: number
  required_confirmations?: number
}

export interface GardenOrder {
  order_id?: string
  status?: string
  deadline?: number
  source_swap: GardenSwap
  destination_swap: GardenSwap
}

export interface GardenQuote {
  sourceAmount: bigint
  destinationAmount: bigint
  solverId: string
  feeBps: number
  estimatedTime: number
}

// ------------------------------------------------------------------ API errors as states (DCA-UX §6.5)

export type GardenFailure =
  /** 400 "no quotes available" / "insufficient liquidity": a normal, possibly hours-long state. */
  | { kind: 'no_quotes'; message: string }
  /** 401/403 on POST /orders: Garden now enforces its App ID header. */
  | { kind: 'app_id_required'; message: string }
  /** Network or CORS failure, or an unreadable answer: the order cannot be verified independently (H6). */
  | { kind: 'unavailable'; message: string }
  /** Any other refusal from Garden, shown as Garden's own text. */
  | { kind: 'rejected'; message: string }

export class GardenError extends Error {
  constructor(readonly failure: GardenFailure) {
    super(failure.message)
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export class GardenApi {
  constructor(readonly base: string, private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i), readonly timeoutMs = 15_000) {}

  private async req(path: string, init?: RequestInit): Promise<unknown> {
    let res: Response
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), this.timeoutMs)
    try {
      // credentials: 'omit' and no referrer: nothing about this page or user goes along (Garden sends no cookies anyway).
      res = await this.fetchImpl(this.base + path, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal })
    } catch (e) {
      throw new GardenError({ kind: 'unavailable', message: `Garden could not be reached from this page (${e instanceof Error ? e.message : String(e)}). A browser reports a CORS refusal the same way.` })
    } finally {
      clearTimeout(t)
    }
    let body: unknown
    try {
      body = await res.json()
    } catch {
      body = undefined
    }
    const errText = typeof (body as { error?: unknown })?.error === 'string' ? String((body as { error: string }).error).slice(0, 300) : `HTTP ${res.status}`
    if (res.status === 401 || res.status === 403) throw new GardenError({ kind: 'app_id_required', message: errText })
    if (!res.ok || (body as { status?: string })?.status !== 'Ok') {
      if (/no quotes|insufficient liquidity|no liquidity/i.test(errText)) throw new GardenError({ kind: 'no_quotes', message: errText })
      if (body === undefined) throw new GardenError({ kind: 'unavailable', message: `Garden answered HTTP ${res.status} without a readable body.` })
      throw new GardenError({ kind: 'rejected', message: errText })
    }
    return (body as { result: unknown }).result
  }

  async quote(fromAsset: string, toAsset: string, sats: bigint): Promise<GardenQuote> {
    const r = await this.req(`/quote?from=${encodeURIComponent(fromAsset)}&to=${encodeURIComponent(toAsset)}&from_amount=${sats}`)
    const q = Array.isArray(r) ? r[0] : undefined
    if (!q?.destination?.amount || !q?.source?.amount || typeof q.solver_id !== 'string') throw new GardenError({ kind: 'no_quotes', message: 'Garden returned no usable quote.' })
    return {
      sourceAmount: BigInt(q.source.amount),
      destinationAmount: BigInt(q.destination.amount),
      solverId: q.solver_id,
      feeBps: Number(q.fee ?? 0),
      estimatedTime: Number(q.estimated_time ?? 0),
    }
  }

  /** POST /orders. `appId` is the user's own optional Garden App ID (session only, ARCHITECTURE.md §6.2). */
  async createOrder(body: OrderRequest, appId?: string): Promise<string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (appId) headers['garden-app-id'] = appId
    const r = (await this.req('/orders', { method: 'POST', headers, body: JSON.stringify(body) })) as { order_id?: unknown }
    if (typeof r?.order_id !== 'string' || !/^[0-9a-f]{64}$/i.test(r.order_id)) throw new GardenError({ kind: 'rejected', message: 'Garden returned no order id.' })
    return r.order_id
  }

  /** Fresh read of the order (the mandatory independent check, §5.2 Verify). */
  async getOrder(orderId: string): Promise<GardenOrder> {
    if (!/^[0-9a-f]{64}$/i.test(orderId)) throw new GardenError({ kind: 'rejected', message: 'bad order id' })
    const r = (await this.req(`/orders/${orderId}`)) as GardenOrder
    if (!r?.source_swap || !r?.destination_swap) throw new GardenError({ kind: 'unavailable', message: 'Garden returned an order without swaps.' })
    return r
  }
}

export interface OrderRequest {
  source: { asset: string; owner: string; amount: string }
  destination: { asset: string; owner: string; amount: string }
  solver_id: string
}

export const orderRequest = (sourceAsset: string, owner: string, sats: bigint, destinationAsset: string, btcAddress: string, quote: GardenQuote): OrderRequest => ({
  source: { asset: sourceAsset, owner: fullHex(owner), amount: sats.toString() },
  destination: { asset: destinationAsset, owner: btcAddress, amount: quote.destinationAmount.toString() },
  solver_id: quote.solverId,
})

// ------------------------------------------------------------------ verification (§5.2 Verify, M6, H6)

export interface SweepExpectation {
  owner: string
  sats: bigint
  /** The address this page derived and the user confirmed against their own wallet. */
  destination: string
  sourceAsset: string
  destinationAsset: string
  htlc: string
  token: string
  /** Upper bound on `source_swap.timelock`, in Starknet blocks (N2: the HTLC counts blocks). */
  maxSourceTimelock: number
  /** Lower bound on `destination_swap.timelock` (Garden `assets.bitcoin.min_timelock`, 12). */
  minDestinationTimelock: number
  /** Minimum BTC out, in basis points of `sats` (9850 = at most 1.5 % lost to fees). */
  minDestinationBps: number
  sweepCap: bigint
  /** Unix seconds; an order past its deadline will not be filled. Omit to skip (fixtures). */
  now?: number
}

export interface CheckResult {
  id: string
  ok: boolean
  label: string
  detail: string
}

const SECRET_HASH = /^[0-9a-f]{64}$/i
const strip0x = (h: string): string => h.replace(/^0x/i, '').toLowerCase()

/** Every check, pass or fail, so the user sees exactly what was compared. Sign only when all pass. */
export function verifyOrder(o: GardenOrder, x: SweepExpectation): CheckResult[] {
  const s = o.source_swap
  const d = o.destination_swap
  const out: CheckResult[] = []
  const add = (id: string, ok: boolean, label: string, detail: string) => out.push({ id, ok, label, detail })
  const big = (v: unknown): bigint | undefined => {
    try {
      return typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : undefined
    } catch {
      return undefined
    }
  }
  const srcAmount = big(s.amount)
  const dstAmount = big(d.amount)
  const minOut = (x.sats * BigInt(x.minDestinationBps) + 9_999n) / 10_000n

  add('source_asset', s.asset === x.sourceAsset, 'Source asset', `${s.asset} (expected ${x.sourceAsset})`)
  add('initiator', safeSame(s.initiator, x.owner), 'Paid from your Starknet wallet', `initiator ${s.initiator}`)
  add('htlc', safeSame(s.htlc_address, x.htlc), 'Garden HTLC is the pinned one', `${s.htlc_address ?? '(missing)'}`)
  add('token', safeSame(s.token_address, x.token), 'Token is the pinned one', `${s.token_address ?? '(missing)'}`)
  add('source_amount', srcAmount === x.sats, 'Amount you send', `${s.amount} sats (you asked for ${x.sats})`)
  add('redeemer', isFelt(s.redeemer) && !isZeroFelt(s.redeemer), 'Garden solver on Starknet', `${s.redeemer}`)
  add('destination_asset', d.asset === x.destinationAsset, 'Destination asset', `${d.asset} (expected ${x.destinationAsset})`)
  add('destination', d.redeemer === x.destination, 'Bitcoin goes to your confirmed address', `${d.redeemer}`)
  add('destination_amount', dstAmount !== undefined && dstAmount >= minOut, 'Bitcoin you receive', `${d.amount} sats (minimum accepted ${minOut})`)
  add('secret_hash', SECRET_HASH.test(strip0x(s.secret_hash)) && strip0x(s.secret_hash) === strip0x(d.secret_hash), 'Both sides locked to the same secret', `${strip0x(s.secret_hash)}`)
  add('source_timelock', Number.isInteger(s.timelock) && s.timelock > 0 && s.timelock <= x.maxSourceTimelock, 'Refund delay if Garden does not pay', `${s.timelock} Starknet blocks (accepted up to ${x.maxSourceTimelock})`)
  add('destination_timelock', Number.isInteger(d.timelock) && d.timelock >= x.minDestinationTimelock, "Garden's own Bitcoin lock", `${d.timelock} Bitcoin blocks (at least ${x.minDestinationTimelock})`)
  add('cap', x.sats > 0n && x.sats <= x.sweepCap, 'Within this page’s transfer cap', `${x.sats} ≤ ${x.sweepCap} sats`)
  add('not_initiated', !s.initiate_tx_hash, 'Not started yet', s.initiate_tx_hash ? `already initiated in ${s.initiate_tx_hash}` : 'no initiate transaction yet')
  if (x.now !== undefined) {
    const deadline = typeof o.deadline === 'number' ? o.deadline : undefined
    const live = o.status === undefined || !/expired|refunded|completed|cancel/i.test(o.status)
    add('deadline', live && (deadline === undefined || deadline > x.now + 60), 'Order still open', `status ${o.status ?? 'n/a'}${deadline ? `, deadline ${new Date(deadline * 1000).toISOString()}` : ''}`)
  }
  return out
}

export const allPass = (r: CheckResult[]): boolean => r.length > 0 && r.every((c) => c.ok)

function isFelt(v: unknown): v is string {
  if (typeof v !== 'string' || !/^0x[0-9a-f]{1,64}$/i.test(v)) return false
  return BigInt(v) < 2n ** 251n + 17n * 2n ** 192n + 1n
}
const isZeroFelt = (v: string): boolean => BigInt(v) === 0n
function safeSame(a: unknown, b: string): boolean {
  return isFelt(a) && sameAddress(a, b)
}

// ------------------------------------------------------------------ calls (§5.2 Build / Sign)

/** `secret_hash` (32 bytes hex) as the HTLC's `[u128; 2]`, high half first. */
export function secretHashWords(hex: string): [bigint, bigint] {
  const h = strip0x(hex)
  if (!SECRET_HASH.test(h)) throw new Error('bad secret_hash')
  return [BigInt('0x' + h.slice(0, 32)), BigInt('0x' + h.slice(32))]
}

/**
 * `[token.approve(HTLC, exactly sats), HTLC.initiate(redeemer, timelock, sats, secret_hash)]`, rebuilt
 * from the verified record. Throws unless every check passed.
 */
export function sweepCalls(o: GardenOrder, x: SweepExpectation): Call[] {
  const checks = verifyOrder(o, x)
  if (!allPass(checks)) throw new Error('order did not verify: ' + checks.filter((c) => !c.ok).map((c) => c.id).join(', '))
  const s = o.source_swap
  const [hi, lo] = secretHashWords(s.secret_hash)
  return [
    { contractAddress: fullHex(x.token), entrypoint: 'approve', calldata: [fullHex(x.htlc), x.sats.toString(), '0'] },
    { contractAddress: fullHex(x.htlc), entrypoint: 'initiate', calldata: [fullHex(s.redeemer), String(s.timelock), x.sats.toString(), '0', hi.toString(), lo.toString()] },
  ]
}

/**
 * Last gate before the wallet (defence in depth against a bug elsewhere in the page): exactly the
 * two calls above, exact allowance, pinned addresses, arguments equal to the verified record.
 */
export function checkSweepCalls(calls: Call[], o: GardenOrder, x: SweepExpectation): string[] {
  const errs: string[] = []
  if (!allPass(verifyOrder(o, x))) errs.push('order does not verify')
  if (calls.length !== 2) return [...errs, `expected 2 calls, got ${calls.length}`]
  const [a, i] = calls
  const n = (v: string | undefined): bigint | undefined => {
    try {
      return v === undefined ? undefined : BigInt(v)
    } catch {
      return undefined
    }
  }
  if (!sameAddress(a.contractAddress, x.token) || a.entrypoint !== 'approve') errs.push('call 1 must be approve on the pinned token')
  if (a.calldata.length !== 3 || !sameAddress(a.calldata[0], x.htlc)) errs.push('approve spender must be the pinned HTLC')
  if (n(a.calldata[1]) !== x.sats || n(a.calldata[2]) !== 0n) errs.push('approve amount must equal the amount sent exactly')
  if (!sameAddress(i.contractAddress, x.htlc) || i.entrypoint !== 'initiate') errs.push('call 2 must be initiate on the pinned HTLC')
  const s = o.source_swap
  const ok = (() => {
    try {
      const [hi, lo] = secretHashWords(s.secret_hash)
      return i.calldata.length === 6 && n(i.calldata[0]) === BigInt(s.redeemer) && n(i.calldata[1]) === BigInt(s.timelock) && n(i.calldata[2]) === x.sats && n(i.calldata[3]) === 0n && n(i.calldata[4]) === hi && n(i.calldata[5]) === lo
    } catch {
      return false
    }
  })()
  if (!ok) errs.push('initiate arguments differ from the verified order')
  return errs
}

export const refundCall = (htlc: string, htlcOrderId: string): Call => ({ contractAddress: fullHex(htlc), entrypoint: 'refund', calldata: [fullHex(htlcOrderId)] })
