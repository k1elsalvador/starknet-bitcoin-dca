/**
 * Reads from the bundled RPC list (never from the worker, never from storage). Plain JSON-RPC so
 * timeouts, failover and the "two operators" receipt rule (§4.4) are explicit.
 */
import { hash } from 'starknet'
import { CONSTANTS, fromBlockFor, RPC_URLS, rpcOperator } from './config'
import { decodeExecuted, decodePlan, decodePlanCreated, SEL, type ExecutedEvent, type Plan, type PlanCreatedEvent, type PlanView } from './model'
import { fullHex } from './units'

export interface RpcEvent {
  from_address: string
  keys: string[]
  data: string[]
  block_number?: number
  transaction_hash: string
}

export interface RpcReceipt {
  transaction_hash: string
  execution_status?: string
  finality_status?: string
  revert_reason?: string
  block_number?: number
  events: { from_address: string; keys: string[]; data: string[] }[]
}

export class RpcError extends Error {
  constructor(message: string, readonly url: string) {
    super(message)
  }
}

let nextId = 1
export async function rpc<T>(url: string, method: string, params: unknown, timeoutMs = 15_000): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
    })
  } catch (e) {
    throw new RpcError(e instanceof Error && e.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000} s` : 'network error', url)
  }
  if (!res.ok) throw new RpcError(`HTTP ${res.status}`, url)
  const j = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } }
  if (j.error) {
    const data = j.error.data === undefined ? '' : `: ${typeof j.error.data === 'string' ? j.error.data : JSON.stringify(j.error.data).slice(0, 300)}`
    throw new RpcError(`${j.error.message}${data}`, url)
  }
  return j.result as T
}

const selectorCache = new Map<string, string>()
const sel = (name: string): string => {
  let s = selectorCache.get(name)
  if (!s) selectorCache.set(name, (s = hash.getSelectorFromName(name)))
  return s
}

/** Tries each bundled RPC in order; the error lists every endpoint that failed. */
export class Chain {
  constructor(readonly urls: readonly string[] = RPC_URLS) {
    if (urls.length === 0) throw new Error('no RPC configured')
  }

  async any<T>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    const errors: string[] = []
    for (const u of this.urls) {
      try {
        return await rpc<T>(u, method, params, timeoutMs)
      } catch (e) {
        // A contract revert is an answer, not an RPC failure: do not ask the next endpoint.
        if (e instanceof RpcError && /contract|entry point|execution|revert/i.test(e.message)) throw e
        errors.push(`${new URL(u).hostname}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    throw new Error(`Tried ${this.urls.length} RPC endpoint${this.urls.length > 1 ? 's' : ''}: ${errors.join('; ')}`)
  }

  call(contract: string, entrypoint: string, calldata: (string | bigint | number)[] = []): Promise<string[]> {
    return this.any<string[]>('starknet_call', {
      request: { contract_address: fullHex(contract), entry_point_selector: sel(entrypoint), calldata: calldata.map((c) => '0x' + BigInt(c).toString(16)) },
      block_id: 'latest',
    })
  }

  blockNumber(): Promise<number> {
    return this.any<number>('starknet_blockNumber', [])
  }

  /** All events matching the filter, following continuation tokens (bounded). */
  async events(address: string, keys: string[][], fromBlock: number, maxPages = 50): Promise<RpcEvent[]> {
    const out: RpcEvent[] = []
    let token: string | undefined
    for (let i = 0; i < maxPages; i++) {
      const r = await this.any<{ events: RpcEvent[]; continuation_token?: string }>('starknet_getEvents', {
        filter: { address: fullHex(address), keys, from_block: { block_number: fromBlock }, to_block: 'latest', chunk_size: 500, ...(token ? { continuation_token: token } : {}) },
      }, 30_000)
      out.push(...r.events)
      if (!r.continuation_token) return out
      token = r.continuation_token
    }
    throw new Error('Too many events to read; narrow the range')
  }
}

export const u256Of = (r: string[]): bigint => BigInt(r[0]) + (BigInt(r[1]) << 128n)

// ------------------------------------------------------------------ registry reads

export interface RegistryInfo {
  tokenIn: string
  tokenOut: string
  router: string
  oracle: string
  maxOracleAge: number
  minSources: number
}

export async function readRegistryInfo(c: Chain, registry: string): Promise<RegistryInfo> {
  const [ti, to, ro, or, age, src] = await Promise.all([
    c.call(registry, 'token_in'), c.call(registry, 'token_out'), c.call(registry, 'router'), c.call(registry, 'oracle'),
    c.call(registry, 'max_oracle_age'), c.call(registry, 'min_sources'),
  ])
  return { tokenIn: fullHex(ti[0]), tokenOut: fullHex(to[0]), router: fullHex(ro[0]), oracle: fullHex(or[0]), maxOracleAge: Number(BigInt(age[0])), minSources: Number(BigInt(src[0])) }
}

export interface Balances {
  usdc: bigint
  btc: bigint
  allowance: bigint
  /** Balance of the token a sweep sends (strkBTC; on a testnet stand-in build, that token). */
  sweepBalance: bigint
  /** Allowance of that token to the pinned Garden HTLC: must be 0 between sweeps (T21). */
  htlcAllowance: bigint
  /** STRK, for network fees (a new wallet has none). */
  strk: bigint
  at: number
}

export async function readBalances(c: Chain, info: RegistryInfo, registry: string, owner: string, sweepToken: string, htlc: string): Promise<Balances> {
  const sameToken = BigInt(sweepToken) === BigInt(info.tokenOut)
  const [u, bt, al, hal, sb, st] = await Promise.all([
    c.call(info.tokenIn, 'balance_of', [owner]),
    c.call(info.tokenOut, 'balance_of', [owner]),
    c.call(info.tokenIn, 'allowance', [owner, registry]),
    c.call(sweepToken, 'allowance', [owner, htlc]),
    sameToken ? Promise.resolve(undefined) : c.call(sweepToken, 'balance_of', [owner]),
    c.call(CONSTANTS.tokens.strk.address, 'balance_of', [owner]),
  ])
  return { usdc: u256Of(u), btc: u256Of(bt), allowance: u256Of(al), htlcAllowance: u256Of(hal), sweepBalance: sb ? u256Of(sb) : u256Of(bt), strk: u256Of(st), at: Date.now() }
}

export interface OracleQuote {
  fairOut: bigint
  minOut: bigint
  btcPrice: bigint
  btcDecimals: number
  btcUpdatedAt: number
}

/** `quote_min_out(amount_in)` -> (fair_out: u256, price, decimals, updated_at). Reverts on a stale/thin oracle. */
export async function readQuote(c: Chain, registry: string, swapIn: bigint, slippageBps: number): Promise<OracleQuote> {
  const r = await c.call(registry, 'quote_min_out', [swapIn])
  const fairOut = u256Of(r)
  return { fairOut, minOut: (fairOut * BigInt(10_000 - slippageBps)) / 10_000n, btcPrice: BigInt(r[2]), btcDecimals: Number(BigInt(r[3])), btcUpdatedAt: Number(BigInt(r[4])) }
}

async function limit<T, R>(items: T[], n: number, f: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++
      out[k] = await f(items[k])
    }
  }))
  return out
}

export interface ExecutedRow {
  ev: ExecutedEvent
  txHash: string
  block?: number
}

export interface OwnerState {
  views: PlanView[]
  executed: ExecutedRow[]
  generation: bigint
  created: PlanCreatedEvent[]
}

/**
 * Everything section (b) needs for one owner, from the chain: PlanCreated / PlanCancelled /
 * Executed events (keyed by owner), `get_plan` for each plan, `owner_generation` (revoked =
 * plan.generation < owner_generation, N13).
 */
export async function readOwner(c: Chain, registry: string, owner: string): Promise<OwnerState> {
  const from = fromBlockFor(registry)
  const o = fullHex(owner)
  const [createdEv, cancelledEv, executedEv, genR] = await Promise.all([
    c.events(registry, [[SEL.PlanCreated], [o]], from),
    c.events(registry, [[SEL.PlanCancelled], [o]], from),
    c.events(registry, [[SEL.Executed], [], [o]], from),
    c.call(registry, 'owner_generation', [o]),
  ])
  const generation = BigInt(genR[0])
  const created = createdEv.filter((e) => BigInt(e.from_address) === BigInt(registry)).map((e) => ({ e, d: decodePlanCreated(e.keys, e.data) }))
  const cancelled = new Set(cancelledEv.filter((e) => BigInt(e.from_address) === BigInt(registry)).map((e) => BigInt(e.keys[2]).toString()))
  const executed: ExecutedRow[] = executedEv
    .filter((e) => BigInt(e.from_address) === BigInt(registry))
    .map((e) => ({ ev: decodeExecuted(e.keys, e.data), txHash: fullHex(e.transaction_hash), block: e.block_number }))
    .filter((r) => BigInt(r.ev.owner) === BigInt(o))
  const plans: Plan[] = await limit(created, 4, async ({ d }) => decodePlan(d.planId, await c.call(registry, 'get_plan', [d.planId])))
  const views: PlanView[] = plans.map((plan, i) => {
    const { e, d } = created[i]
    return {
      plan,
      created: { block: e.block_number ?? 0, txHash: fullHex(e.transaction_hash), firstAt: d.firstAt, remaining: d.remaining },
      cancelled: cancelled.has(plan.id.toString()),
      revoked: plan.exists && plan.generation < generation,
      executions: executed.filter((x) => x.ev.planId === plan.id).length,
    }
  })
  executed.sort((a, b) => (b.block ?? Number.MAX_SAFE_INTEGER) - (a.block ?? Number.MAX_SAFE_INTEGER))
  return { views, executed, generation, created: created.map((x) => x.d) }
}

export async function readPlan(c: Chain, registry: string, id: bigint): Promise<Plan> {
  return decodePlan(id, await c.call(registry, 'get_plan', [id]))
}

/** Receipts from the endpoints of DIFFERENT operators (one per operator), for the verifier. */
export async function receiptsByOperator(urls: readonly string[], txHash: string): Promise<{ operator: string; url: string; receipt: RpcReceipt | null; error?: string }[]> {
  const byOp = new Map<string, string>()
  for (const u of urls) if (!byOp.has(rpcOperator(u))) byOp.set(rpcOperator(u), u)
  return Promise.all([...byOp.entries()].map(async ([operator, url]) => {
    try {
      return { operator, url, receipt: await rpc<RpcReceipt>(url, 'starknet_getTransactionReceipt', { transaction_hash: fullHex(txHash) }, 20_000) }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { operator, url, receipt: null, error: msg }
    }
  }))
}

/** Waits until any bundled RPC returns a receipt (the wallet's own answer is not trusted for the outcome). */
export async function waitForReceipt(c: Chain, txHash: string, timeoutMs = 90_000): Promise<RpcReceipt | null> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const r = await c.any<RpcReceipt>('starknet_getTransactionReceipt', { transaction_hash: fullHex(txHash) }, 10_000)
      if (r && r.execution_status) return r
    } catch {
      // not visible yet
    }
    await new Promise((res) => setTimeout(res, 3000))
  }
  return null
}
