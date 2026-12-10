/**
 * "What your wallet will show" (T11 mitigation iii): every call, in order, with the raw value the
 * wallet displays next to its human meaning, and every address in full.
 */
import { useEffect, type ReactNode } from 'react'
import type { Call } from 'starknet'
import { useApp, type TxState } from '../app/AppContext'
import { DEFAULT_WORKER, REGISTRY, SWEEP, txUrl } from '../lib/config'
import { formatBps, formatDateTime, formatInterval, rawUsdc, sameAddress, satsWithBtc, usdc } from '../lib/units'
import { AddressBlock, ExternalLink, Modal } from './kit'

export function useAddressLabel(): (a: string) => string {
  const { info, tokenNote, address } = useApp()
  return (a: string) => {
    if (sameAddress(a, REGISTRY)) return 'DCA registry (pinned)'
    if (sameAddress(a, SWEEP.htlc)) return 'Garden HTLC (pinned)'
    if (SWEEP.standIn && sameAddress(a, SWEEP.token)) return `${SWEEP.symbol} (Garden testnet stand-in for strkBTC, pinned)`
    if (info && sameAddress(a, info.tokenIn)) return tokenNote === 'mock' ? 'USDC (testnet mock, set in the registry)' : 'USDC (pinned)'
    if (info && sameAddress(a, info.tokenOut)) return tokenNote === 'mock' ? 'strkBTC (testnet mock, set in the registry)' : 'strkBTC (pinned)'
    if (BigInt(a) === 0n) return 'anyone may execute'
    if (DEFAULT_WORKER.executorAddress && sameAddress(a, DEFAULT_WORKER.executorAddress)) return 'K1 worker (pinned)'
    if (address && sameAddress(a, address)) return 'this wallet'
    return 'custom address'
  }
}

const u256 = (lo: string, hi: string) => BigInt(lo) + (BigInt(hi) << 128n)

function Args({ call }: { call: Call }) {
  const label = useAddressLabel()
  const { info } = useApp()
  const c = (call.calldata ?? []) as string[]
  const A = ({ v }: { v: string }) => <AddressBlock value={v} label={label(v)} />
  const rows: [string, React.ReactNode][] = []
  switch (call.entrypoint) {
    case 'approve': {
      const amt = u256(c[1], c[2])
      const btcSide = sameAddress(call.contractAddress, SWEEP.token) || (info && sameAddress(call.contractAddress, info.tokenOut))
      rows.push(['spender', <A v={c[0]} />], ['amount', btcSide ? <><span className="mono">{amt.toString()}</span> (= {satsWithBtc(amt)})</> : <><span className="mono">{rawUsdc(amt)}</span> (= {usdc(amt)})</>])
      break
    }
    case 'initiate': {
      const sh = (BigInt(c[4]).toString(16).padStart(32, '0') + BigInt(c[5]).toString(16).padStart(32, '0'))
      rows.push(
        ['redeemer', <><A v={c[0]} /><span className="faint">Garden's solver, from the order record</span></>],
        ['timelock', <><span className="mono">{c[1]}</span> Starknet blocks (≈ {formatInterval(Math.round(Number(c[1]) * 1.7))}) before you can refund</>],
        ['amount', <><span className="mono">{u256(c[2], c[3]).toString()}</span> (= {satsWithBtc(u256(c[2], c[3]))})</>],
        ['secret_hash', <span className="mono" style={{ wordBreak: 'break-all' }}>{sh}</span>],
      )
      break
    }
    case 'refund':
      rows.push(['order_id', <span className="mono" style={{ wordBreak: 'break-all' }}>{c[0]}</span>], ['', 'returns the locked amount to the wallet that started the transfer'])
      break
    case 'mint': {
      const amt = u256(c[1], c[2])
      rows.push(['to', <A v={c[0]} />], ['amount', <><span className="mono">{rawUsdc(amt)}</span> (= {usdc(amt)})</>])
      break
    }
    case 'create_plan':
      rows.push(
        ['amount_in', <><span className="mono">{c[0]}</span> (= {usdc(BigInt(c[0]))})</>],
        ['interval', <><span className="mono">{c[1]}</span> s (= {formatInterval(Number(c[1]))})</>],
        ['first_at', <><span className="mono">{c[2]}</span> (= {formatDateTime(Number(c[2]))} local)</>],
        ['remaining', <span className="mono">{c[3]}</span>],
        ['window', <><span className="mono">{c[4]}</span> s (= {formatInterval(Number(c[4]))})</>],
        ['max_slippage_bps', <><span className="mono">{c[5]}</span> (= {formatBps(Number(c[5]))})</>],
        ['max_worker_fee', <><span className="mono">{c[6]}</span> (= {usdc(BigInt(c[6]))})</>],
        ['allowed_executor', <A v={c[7]} />],
      )
      break
    case 'set_limits':
      rows.push(['plan_id', c[0]], ['max_slippage_bps', `${c[1]} (= ${formatBps(Number(c[1]))})`], ['max_worker_fee', `${c[2]} (= ${usdc(BigInt(c[2]))})`], ['window', `${c[3]} s (= ${formatInterval(Number(c[3]))})`])
      break
    case 'set_executor':
      rows.push(['plan_id', c[0]], ['allowed_executor', <A v={c[1]} />])
      break
    case 'add_executions':
    case 'set_remaining':
      rows.push(['plan_id', c[0]], ['n', c[1]])
      break
    case 'revoke_all':
      rows.push(['(no arguments)', 'makes every plan of this wallet unusable, for ever'])
      break
    default:
      c.forEach((v, i) => rows.push([i === 0 ? 'plan_id' : `arg ${i}`, v]))
  }
  return (
    <dl className="call-args">
      {rows.map(([k, v], i) => (
        <div key={i} style={{ display: 'contents' }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function WalletCallsPreview({ calls }: { calls: Call[] }) {
  const label = useAddressLabel()
  return (
    <div>
      <div className="field-label" style={{ marginTop: 6 }}>What your wallet will show: {calls.length} call{calls.length > 1 ? 's' : ''}, in this order</div>
      <ol className="calls">
        {calls.map((call, i) => (
          <li key={i}>
            <div className="call-head">{i + 1} · {label(call.contractAddress).replace(/ \(.*\)$/, '')} · {call.entrypoint}</div>
            <AddressBlock value={call.contractAddress} label={`to: ${label(call.contractAddress)}`} />
            <Args call={call} />
          </li>
        ))}
      </ol>
      <p className="faint">If anything in your wallet differs from this list, reject it there. This page could be modified by whoever serves it; your wallet shows what will really be signed. Page origin: <span className="mono">{location.origin}</span></p>
    </div>
  )
}

export function TxOutcome({ tx }: { tx: TxState }) {
  if (tx.phase === 'idle') return null
  const link = 'hash' in tx ? <ExternalLink href={txUrl(tx.hash)}>Explorer</ExternalLink> : null
  return (
    <div aria-live="polite">
      {tx.phase === 'waiting' && <p className="muted">Waiting for wallet… Confirm or reject in your wallet.</p>}
      {tx.phase === 'rejected' && <p className="error-text">Rejected in the wallet. Nothing was signed.</p>}
      {tx.phase === 'submitted' && <div className="notice-queued">Sent. Waiting for Starknet to accept it… <span className="mono">{tx.hash.slice(0, 10)}…</span> {link}</div>}
      {tx.phase === 'accepted' && <div className="notice-info"><span className="ok-text">Accepted on Starknet.</span> {link}</div>}
      {tx.phase === 'reverted' && <div className="notice-danger">The transaction reverted: {tx.reason}. Nothing changed. {link}</div>}
      {tx.phase === 'not_visible' && <div className="notice-warn">Still not visible on the bundled RPCs after 90 s. It may be accepted and the RPC slow. {link}</div>}
      {tx.phase === 'error' && <p className="error-text">The wallet returned an error: {tx.message}</p>}
    </div>
  )
}

export const txBusy = (tx: TxState): boolean => tx.phase === 'waiting' || tx.phase === 'submitted'

/**
 * The one review every write goes through (UX v2 §5): what changes, the calls in full, then the
 * outcome in place. Used for the small one-call actions that used to go straight to the wallet.
 */
export function CallsReviewDialog({ title, summary, calls, onClose, onSubmitted }: {
  title: string
  summary: ReactNode
  calls: Call[]
  onClose: () => void
  onSubmitted?: (hash: string) => void | Promise<void>
}) {
  const { send, tx, canSign, clearTx } = useApp()
  useEffect(() => clearTx(), [clearTx])
  const close = () => (clearTx(), onClose())
  return (
    <Modal title={title} onClose={close}>
      <p style={{ marginTop: 0 }}>{summary}</p>
      <WalletCallsPreview calls={calls} />
      <TxOutcome tx={tx} />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>{tx.phase === 'accepted' ? 'Close' : 'Back'}</button>
        {tx.phase !== 'accepted' && (
          <button type="button" className="btn-primary" disabled={!canSign || txBusy(tx) || calls.length === 0} onClick={() => void send(calls, title, onSubmitted)}>
            {tx.phase === 'waiting' ? 'Waiting for wallet…' : 'Approve in wallet'}
          </button>
        )}
      </div>
    </Modal>
  )
}
