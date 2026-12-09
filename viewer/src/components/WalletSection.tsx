import { useEffect, useState } from 'react'
import { useApp } from '../app/AppContext'
import { CHAIN_NAME, CONSTANTS, contractUrl, POLICY, REGISTRY } from '../lib/config'
import { approveCall, mintCall } from '../lib/calls'
import { authorizedTotal, buysCovered } from '../lib/model'
import { formatAgo, formatUsdc, fullHex, parseUsdc, satsWithBtc, usdc, usdcInput } from '../lib/units'
import { AddressBlock, ExternalLink, Fact, Modal, useNow } from './kit'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'

/** First 8 hex of sha256(full address), for comparing with the README by eye (DCA-UX §3.4). */
export function useChecksum(addr: string | null): string | undefined {
  const [sum, setSum] = useState<string>()
  useEffect(() => {
    if (!addr || !crypto.subtle) return
    void crypto.subtle.digest('SHA-256', new TextEncoder().encode(fullHex(addr))).then((d) => {
      setSum(Array.from(new Uint8Array(d).slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join(''))
    })
  }, [addr])
  return sum
}

export function WalletSection() {
  const app = useApp()
  const { walletState, walletError, address, walletName, connect, disconnect, balances, balancesError, info, tokenNote, ownerState, owner, readOnly, setViewOnly, refresh, ownerLoading, canSign, send, tx } = app
  const now = useNow(5000)
  const [allowanceOpen, setAllowanceOpen] = useState(false)
  const checksum = useChecksum(REGISTRY)
  const views = ownerState?.views ?? []
  const covered = balances ? buysCovered(balances.allowance, views) : undefined
  const ageS = balances ? (now * 1000 - balances.at) / 1000 : undefined

  return (
    <section className="card" id="wallet" aria-labelledby="wallet-h">
      <h2 className="section-title" id="wallet-h"><span className="section-tag">(a)</span> Wallet</h2>

      {walletState === 'none' && !address && (
        <>
          <p><strong>No Starknet wallet found.</strong> Install Ready (Argent X) or Braavos in this browser, then reload. On mobile, open this page inside the wallet app's browser.</p>
          <button type="button" className="btn" onClick={() => location.reload()}>Reload</button>
        </>
      )}
      {!address && walletState !== 'none' && (
        <>
          <p className="muted">Connect to see balances and create authorizations. Connecting signs nothing and moves nothing.</p>
          <button type="button" className="btn-primary" disabled={walletState === 'connecting'} onClick={() => void connect()}>
            {walletState === 'connecting' ? 'Approve in wallet…' : 'Connect wallet'}
          </button>
          {walletState === 'rejected' && walletError && <p className="error-text">{walletError}</p>}
        </>
      )}
      {address && (
        <>
          <div className="row-between">
            <span>Connected · {walletName ?? 'wallet'}</span>
            <button type="button" className="btn btn-small" onClick={disconnect}>Disconnect</button>
          </div>
          <AddressBlock value={address} />
          <p className="muted small" style={{ margin: '4px 0 0' }}>{app.wrongChain ? 'Switch your wallet to ' + CHAIN_NAME + ' first. Balances below are read on ' + CHAIN_NAME + '.' : CHAIN_NAME}</p>
          {walletError && <p className="error-text">{walletError}</p>}
        </>
      )}
      {readOnly && owner && (
        <div className="notice-info">
          Viewing plans for <span className="mono">{fullHex(owner)}</span> (read-only).{' '}
          <button type="button" className="btn-link" onClick={() => setViewOnly(undefined)}>Stop viewing</button>
        </div>
      )}

      {owner && (
        <dl className="facts" style={{ marginTop: 12 }}>
          <Fact label="USDC balance">{balances ? usdc(balances.usdc) : '—'}</Fact>
          <Fact label="strkBTC balance">{balances ? satsWithBtc(balances.btc) : '—'}</Fact>
          <Fact label="Allowance to registry">
            {balances ? usdc(balances.allowance) : '—'}
            {covered !== undefined && <div className="faint">covers {covered.toLocaleString('en-US')} more buy{covered === 1 ? '' : 's'} at your smallest plan</div>}
            {!readOnly && balances && (
              <div><button type="button" className="btn-link" onClick={() => setAllowanceOpen(true)}>Change allowance</button></div>
            )}
          </Fact>
          <Fact label="strkBTC allowance to Garden HTLC">
            {balances ? (balances.htlcAllowance === 0n ? <span className="ok-text">0 sats (as it should be)</span> : <span className="error-text">{satsWithBtc(balances.htlcAllowance)}</span>) : '—'}
          </Fact>
        </dl>
      )}
      {balances && balances.htlcAllowance > 0n && info && (
        <div className="notice-danger">
          Your wallet lets the Garden HTLC move {satsWithBtc(balances.htlcAllowance)} of strkBTC. With a standing allowance, a signed message elsewhere could start a swap you did not intend (T21). Sweeps from this page approve the exact amount in the same transaction, so this should be 0.
          {!readOnly && <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" disabled={!canSign || txBusy(tx)} onClick={() => void send([approveCall(info.tokenOut, CONSTANTS.garden.htlc, 0n)], 'Set HTLC allowance to 0')}>Set it to 0</button></div>}
        </div>
      )}
      {balancesError && <p className="error-text">Could not read balances: {balancesError}</p>}
      {owner && (
        <p className={`small ${ageS !== undefined && ageS > 120 ? 'warn-text' : 'muted'}`}>
          Balances read from the bundled RPCs, not from the worker.{ageS !== undefined && ` Updated ${formatAgo(ageS)}.`}{' '}
          <button type="button" className="btn-link" disabled={ownerLoading} onClick={() => void refresh()}>{ownerLoading ? 'Reading…' : 'Refresh'}</button>
        </p>
      )}

      <div className="subcard" style={{ marginTop: 12 }}>
        {REGISTRY ? (
          <>
            <AddressBlock value={REGISTRY} label="DCA registry · pinned in this build" />
            <div className="faint" style={{ marginTop: 4 }}>
              checksum <span className="mono">#{checksum ?? '…'}</span> (first 8 hex of sha256 of the address; compare with the README) ·{' '}
              <ExternalLink href={contractUrl(fullHex(REGISTRY))}>Explorer</ExternalLink>
            </div>
            {tokenNote === 'mock' && info && (
              <p className="faint">Testnet: this registry uses mock tokens (USDC <span className="mono">{info.tokenIn.slice(0, 8)}…</span>, strkBTC <span className="mono">{info.tokenOut.slice(0, 8)}…</span>) and a mock price oracle, read from the registry itself. Anyone can mint them.</p>
            )}
          </>
        ) : (
          <p className="error-text">No registry pinned for {CHAIN_NAME}.</p>
        )}
      </div>

      {tokenNote === 'mock' && address && info && (
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-small" disabled={!canSign || txBusy(tx)} onClick={() => void send([mintCall(info.tokenIn, address, 1_000_000_000n)], 'Mint test USDC')}>
            Get 1,000 test USDC
          </button>
          <span className="faint">Testnet mock token; one wallet call (mint).</span>
        </div>
      )}
      {tx.phase !== 'idle' && (tx.title === 'Mint test USDC' || tx.title === 'Set HTLC allowance to 0') && <TxOutcome tx={tx} />}

      {allowanceOpen && balances && info && <AllowanceDialog current={balances.allowance} authorized={authorizedTotal(views)} token={info.tokenIn} onClose={() => setAllowanceOpen(false)} />}
    </section>
  )
}

export function AllowanceDialog({ current, authorized, token, onClose }: { current: bigint; authorized: bigint; token: string; onClose: () => void }) {
  const { send, tx, canSign, clearTx } = useApp()
  const [text, setText] = useState(usdcInput(current))
  const value = parseUsdc(text)
  const calls = value !== undefined && REGISTRY ? [approveCall(token, REGISTRY, value)] : []
  const close = () => (clearTx(), onClose())
  return (
    <Modal title="Allowance to the DCA registry" subtitle="The registry may pull at most this much USDC from your wallet, in total, across all your plans. It never holds your funds between buys." onClose={close}>
      <dl className="facts">
        <Fact label="Current allowance">{usdc(current)}</Fact>
        <Fact label="Authorized by plans">{usdc(authorized)}</Fact>
      </dl>
      <label className="field-label" htmlFor="allow-new">New allowance</label>
      <div className="row">
        <input id="allow-new" className="input" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} /> <span className="unit">USDC</span>
      </div>
      {value === undefined && <p className="error-text">Enter an amount in USDC, up to 6 decimals.</p>}
      <div className="row" style={{ marginTop: 8 }}>
        <button type="button" className="btn btn-small" onClick={() => setText(usdcInput(authorized))}>Set to exactly what plans need: {usdc(authorized)}</button>
        <button type="button" className="btn btn-small" onClick={() => setText('0')}>Set to 0</button>
      </div>
      {value !== undefined && value === 0n && <div className="notice-danger">Allowance 0 stops every plan immediately. Plans remain and can be funded again later.</div>}
      {value !== undefined && value > 0n && value < authorized && <div className="notice-warn">Below what your plans are authorized to spend ({usdc(authorized)}). Buys beyond the allowance will fail and be skipped; nothing is lost.</div>}
      {value !== undefined && value > POLICY.allowanceWarnAbove && <div className="notice-warn">This allows the registry to pull more than {formatUsdc(POLICY.allowanceWarnAbove)} USDC. The contract only takes amount_in per due buy, but a smaller allowance limits the damage of any bug.</div>}
      {calls.length > 0 && <WalletCallsPreview calls={calls} />}
      <TxOutcome tx={tx} />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={close}>{tx.phase === 'accepted' ? 'Close' : 'Cancel'}</button>
        <button type="button" className="btn-primary" disabled={!canSign || calls.length === 0 || txBusy(tx)} onClick={() => void send(calls, 'Change allowance')}>
          {tx.phase === 'waiting' ? 'Waiting for wallet…' : 'Approve in wallet'}
        </button>
      </div>
    </Modal>
  )
}
