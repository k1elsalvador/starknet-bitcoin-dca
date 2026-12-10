/**
 * Phase 5 live harness: drives the viewer's OWN sweep code against Garden testnet and Starknet Sepolia,
 * and writes the calls for `sncast multicall run` (the deployer account stands in for a browser wallet).
 * Nothing here re-implements a check: it imports src/lib/{garden,htlc,btcData,destination}.ts.
 *
 *   E2E_STEP=create  E2E_SATS=60000 [E2E_ALLOW_EXPIRED=1]   → order + verified calls (out/<order>.toml, out/<order>.json)
 *   E2E_STEP=track   E2E_ORDER=<id> E2E_TX=<initiate tx>    → HTLC order id, state, Garden status, BTC payout
 *   E2E_STEP=refund  E2E_ORDER=<id>                         → out/<order>-refund.toml once refundable
 *
 * E2E_ALLOW_EXPIRED only skips the "order still open" check, to build the forced-refund case: an
 * order Garden will not fill because it is initiated after its deadline. Every other check still runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'vitest'
import { MempoolSource } from '../../src/lib/btcData'
import { nextSweepIndex, openDestination } from '../../src/lib/destination'
import { allPass, checkSweepCalls, GardenApi, orderRequest, refundCall, sweepCalls, verifyOrder, type SweepExpectation } from '../../src/lib/garden'
import { closedBy, findInitiated, htlcState, readHtlcOrder } from '../../src/lib/htlc'
import { Chain, type RpcReceipt } from '../../src/lib/chain'
import type { Call } from '../../src/lib/calls'

const OWNER = '0x014df0c007a84f8b82bdac010caa885f6b7d1f6160f3796787b826f5899ea6f8'
const DEST_TPUB = 'tpubDDW4J9zNWajER9qAhJWJax2fwsYH1M4Gr8QCoUQWrBUjgdgkXvCxmnJMsqQFQLDaaYgVm5TnbUogjdVmqQopTHZi2cMcqKwm4RXFpeNwfGR'
const SWEEP = {
  api: 'https://testnet.api.garden.finance/v2',
  sourceAsset: 'starknet_sepolia:wbtc',
  destinationAsset: 'bitcoin_testnet:btc',
  token: '0x0496bef3ed20371382fbe0ca6a5a64252c5c848f9f1f0cccf8110fc4def912d5',
  htlc: '0x017e710c280d549c3a0d16666c25bb741bfeabee1886a12edc1133ade252035f',
}
const RPCS = ['https://starknet-sepolia-rpc.publicnode.com', 'https://starknet-sepolia.drpc.org']
const OUT = join(process.cwd(), 'tools', 'e2e', 'out')
const env = (k: string) => process.env[k]?.trim() || undefined

const toml = (calls: Call[]) => calls.map((c) => `[[call]]\ncall_type = "invoke"\ncontract_address = "${c.contractAddress}"\nfunction = "${c.entrypoint}"\ninputs = [${c.calldata.map((v) => `"0x${BigInt(v).toString(16)}"`).join(', ')}]\n`).join('\n')
const log = (o: unknown) => console.log(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 1))

it('sweep e2e step', async () => {
  mkdirSync(OUT, { recursive: true })
  const garden = new GardenApi(SWEEP.api)
  const chain = new Chain(RPCS)
  const step = env('E2E_STEP')

  if (step === 'create') {
    const sats = BigInt(env('E2E_SATS') ?? '60000')
    const dest = openDestination({ id: 'e2e', type: 'xpub', value: DEST_TPUB, scriptType: 'p2wpkh', label: '', addedAt: 0 }, 'testnet4')
    const scan = await new MempoolSource('https://mempool.space/testnet4/api').scan(dest)
    const pending = (env('E2E_PENDING') ?? '').split(',').filter(Boolean).map(Number)
    const next = nextSweepIndex({ usedIndexes: scan.usedExternal, pendingIndexes: pending, complete: scan.complete })
    if (!next.ok) throw new Error(next.reason)
    const destination = dest.addressAt(next.index)
    const quote = await garden.quote(SWEEP.sourceAsset, SWEEP.destinationAsset, sats)
    const orderId = await garden.createOrder(orderRequest(SWEEP.sourceAsset, OWNER, sats, SWEEP.destinationAsset, destination, quote))
    const order = await garden.getOrder(orderId) // fresh independent read
    const now = env('E2E_ALLOW_EXPIRED') ? undefined : Math.floor(Date.now() / 1000)
    const x: SweepExpectation = { owner: OWNER, sats, destination, sourceAsset: SWEEP.sourceAsset, destinationAsset: SWEEP.destinationAsset, htlc: SWEEP.htlc, token: SWEEP.token, maxSourceTimelock: 86_400, minDestinationTimelock: 12, minDestinationBps: 9850, sweepCap: 1_000_000n, now }
    const checks = verifyOrder(order, x)
    log({ orderId, index: next.index, destination, quote, deadline: order.deadline, status: order.status, checks: checks.map((c) => `${c.ok ? 'OK ' : 'BAD'} ${c.id}: ${c.detail}`) })
    if (!allPass(checks)) throw new Error('order did not verify; nothing written')
    const calls = sweepCalls(order, x)
    const errs = checkSweepCalls(calls, order, x)
    if (errs.length) throw new Error(errs.join('; '))
    writeFileSync(join(OUT, `${orderId}.toml`), toml(calls))
    // Same shape as the viewer's SweepRecord, so it can be imported into the page (Backup → Import) for the refund watcher.
    writeFileSync(join(OUT, `${orderId}.json`), JSON.stringify({ orderId, swapId: order.source_swap.swap_id, owner: OWNER, createdAt: Date.now(), sats: sats.toString(), destination, path: `0/${next.index}`, destinationAmount: order.destination_swap.amount, secretHash: order.source_swap.secret_hash.toLowerCase(), sourceAsset: SWEEP.sourceAsset, htlc: SWEEP.htlc, token: SWEEP.token, timelock: order.source_swap.timelock, status: 'created', deadline: order.deadline }, null, 1))
    console.log('WROTE', join(OUT, `${orderId}.toml`))
    return
  }

  const orderId = env('E2E_ORDER')
  if (!orderId) throw new Error('E2E_ORDER required')
  const recPath = join(OUT, `${orderId}.json`)
  const rec = existsSync(recPath) ? JSON.parse(readFileSync(recPath, 'utf8')) : {}
  const tx = env('E2E_TX') ?? rec.initiateTx
  if (!tx) throw new Error('E2E_TX (initiate tx hash) required')
  const rc = await chain.any<RpcReceipt>('starknet_getTransactionReceipt', [tx])
  const ev = findInitiated(rc, SWEEP.htlc)
  if (!ev) throw new Error('no Initiated event from the pinned HTLC in ' + tx)
  const o = await readHtlcOrder(chain, SWEEP.htlc, ev.htlcOrderId)
  const head = await chain.blockNumber()
  const st = htlcState(o, head)
  const closed = st.kind === 'closed' ? await closedBy(chain, SWEEP.htlc, ev.htlcOrderId, rc.block_number ?? Number(o.initiatedAt)) : undefined
  const g = await garden.getOrder(orderId).catch((e) => ({ error: String(e) }))
  const gd = 'destination_swap' in g ? { status: g.status, btcInit: g.destination_swap.initiate_tx_hash, btcRedeem: g.destination_swap.redeem_tx_hash, srcRefund: g.source_swap.refund_tx_hash } : g
  writeFileSync(recPath, JSON.stringify({ ...rec, initiateTx: tx, htlcOrderId: ev.htlcOrderId, initiatedBlock: rc.block_number, status: closed?.kind ?? 'initiated', ...(closed?.kind === 'refunded' ? { refundTx: closed.txHash } : {}), ...('btcRedeem' in gd && gd.btcRedeem ? { btcTxid: gd.btcRedeem } : {}) }, null, 1))
  log({ htlcOrderId: ev.htlcOrderId, secretMatches: ev.secretHash === rec.secretHash, amount: ev.amount, head, state: st, closed, garden: gd })
  if (step === 'refund') {
    if (st.kind !== 'refundable') throw new Error(`not refundable yet: ${JSON.stringify(st, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`)
    writeFileSync(join(OUT, `${orderId}-refund.toml`), toml([refundCall(SWEEP.htlc, ev.htlcOrderId)]))
    console.log('WROTE', join(OUT, `${orderId}-refund.toml`))
  }
})
