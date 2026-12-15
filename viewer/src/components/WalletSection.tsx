import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../app/AppContext'
import { CHAIN_NAME, contractUrl, POLICY, REGISTRY, SWEEP } from '../lib/config'
import { approveCall, mintCall } from '../lib/calls'
import { authorizedTotal, eligibleNow, fundedAmount, isLive, slotAt, type PlanView } from '../lib/model'
import { formatAgo, formatUsdc, fullHex, isStarknetAddress, parseUsdc, satsWithBtc, shortHex, usdc, usdcInput } from '../lib/units'
import { AddressBlock, BraavosNotFound, Big, Fact, Menu, Modal, useNow, WalletHelpDialog } from './kit'
import { braavosDappLink, braavosPageUrl, isBraavosApp, isPhone } from '../lib/wallet'
import { CallsReviewDialog, TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'
import { TestnetDrip } from './TestnetDrip'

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

/** Funding at a glance: how many of the remaining buys the lower of balance and allowance covers. */
export function funding(balances: { usdc: bigint; allowance: bigint } | undefined, views: PlanView[]) {
  const live = views.filter(isLive)
  if (!balances || live.length === 0) return undefined
  const left = live.reduce((s, v) => s + v.plan.remaining, 0)
  const authorized = authorizedTotal(views)
  const funded = fundedAmount(balances.usdc, balances.allowance)
  const min = live.reduce((m, v) => (v.plan.amountIn < m ? v.plan.amountIn : m), live[0].plan.amountIn)
  const covered = funded >= authorized ? left : Math.min(left, Number(funded / min))
  return { left, covered, full: funded >= authorized, limit: balances.allowance < balances.usdc ? ('allowance' as const) : ('balance' as const), authorized, funded }
}

type Dlg = 'allowance' | 'mint' | 'htlc0' | 'details' | 'phone'

/** Left column: the USDC the plans spend (UX v2 §4, left). Options live behind "⋯". */
export function UsdcColumn() {
  const app = useApp()
  const { walletState, walletError, address, walletName, connect, disconnect, balances, balancesError, info, ownerState, owner, readOnly, refresh, ownerLoading, canSign, wrongChain } = app
  const navigate = useNavigate()
  const now = useNow(5000)
  const [dlg, setDlg] = useState<Dlg>()
  const [watchText, setWatchText] = useState('')
  const views = ownerState?.views ?? []
  const f = funding(balances, views)
  const phone = useMemo(isPhone, [])
  const braavosApp = useMemo(isBraavosApp, [])
  const ageS = balances ? (now * 1000 - balances.at) / 1000 : undefined

  const header = (
    <div className="col-head">
      <h2 className="col-title" id="usdc-h">You pay with</h2>
      {owner && (
        <Menu label="USDC options" items={[
          !readOnly && balances && info && { label: 'Change allowance', onClick: () => setDlg('allowance'), disabled: !canSign },
          !readOnly && app.showTestToken && { label: 'Show mUSDC in wallet', onClick: () => void app.showTestToken?.('in').catch(() => undefined) },
          { label: 'Copy address', onClick: () => void navigator.clipboard?.writeText(fullHex(owner)) },
          { label: 'View on explorer', onClick: () => window.open(contractUrl(fullHex(owner)), '_blank', 'noopener,noreferrer') },
          { label: 'Details', onClick: () => setDlg('details') },
          address ? { label: 'Disconnect', onClick: disconnect } : { label: 'Stop watching', onClick: () => (app.setViewOnly(undefined), navigate('/')) },
        ]} />
      )}
    </div>
  )

  if (!owner) {
    return (
      <>
        {header}
        <p className="muted" style={{ marginTop: 0 }}>Your Starknet wallet holds the USDC. Each buy takes only what its plan allows.</p>
        {walletState === 'none' ? (
          <>
            {braavosApp ? <BraavosNotFound /> : phone ? (
              <>
                <p><strong>Open this page in your wallet app.</strong> On a phone the wallet connects only inside its own app browser, not in Safari or Chrome.</p>
                <a className="btn-primary btn-block" href={braavosDappLink(braavosPageUrl())}>Open in Braavos</a>
                <button type="button" className="btn-link" onClick={() => setDlg('phone')}>Ready or another wallet app</button>
              </>
            ) : (
              <>
                <p><strong>No Starknet wallet in this browser.</strong> Install Ready (Argent X) or Braavos, then reload.</p>
                <div className="row">
                  <button type="button" className="btn" onClick={() => setDlg('phone')}>Install a wallet</button>
                  <button type="button" className="btn" onClick={() => location.reload()}>Reload</button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <button type="button" className="btn-primary btn-block" disabled={walletState === 'connecting'} onClick={() => void connect()}>
              {walletState === 'connecting' ? 'Approve in wallet…' : 'Connect wallet'}
            </button>
            <p className="faint">Connecting signs nothing and moves nothing.</p>
            {walletState === 'rejected' && walletError && <p className="error-text">{walletError}</p>}
          </>
        )}
        <div className="divider">or watch an address (read-only)</div>
        <div className="row">
          <input className="input mono" style={{ flex: 1, minWidth: 0 }} placeholder="0x… Starknet address" value={watchText} onChange={(e) => setWatchText(e.target.value)} aria-label="Address to watch" />
          <button type="button" className="btn btn-small" disabled={!isStarknetAddress(watchText)} onClick={() => navigate(`/watch/${fullHex(watchText.trim())}`)}>Watch</button>
        </div>
        {dlg === 'phone' && <WalletHelpDialog onClose={() => setDlg(undefined)} />}
      </>
    )
  }

  return (
    <>
      {header}
      <Big sub={readOnly ? 'in the watched wallet' : 'in your wallet'}>{balances ? formatUsdc(balances.usdc) : '—'} <span className="big-unit">USDC</span></Big>
      <TestnetDrip onMint={canSign && info ? () => setDlg('mint') : undefined} />

      {f && (f.full
        ? <p className="status-line"><span className="dot dot-green" aria-hidden="true" /> Covers all {f.left} buy{f.left === 1 ? '' : 's'} left</p>
        : (
          <div className="notice-warn">
            Covers {f.covered} of {f.left} buys left. {f.limit === 'allowance' ? 'The allowance to the registry is the limit.' : 'Add USDC to this wallet.'} Buys beyond it are skipped, not lost.
            {f.limit === 'allowance' && !readOnly && <div style={{ marginTop: 6 }}><button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setDlg('allowance')}>Add allowance</button></div>}
          </div>
        ))}

      {balances && balances.htlcAllowance > 0n && (
        <div className="notice-danger" role="alert">
          The Garden HTLC can move {satsWithBtc(balances.htlcAllowance)} of {SWEEP.symbol} from this wallet. Transfers approve the exact amount inside the transfer itself, so this should be 0.
          {!readOnly && <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" disabled={!canSign} onClick={() => setDlg('htlc0')}>Set it to 0</button></div>}
        </div>
      )}

      <div className="meta">
        {readOnly
          ? <span>Watching <span className="mono">{shortHex(owner)}</span> · read-only</span>
          : <span>{walletName ?? 'Wallet'} · <span className="mono">{shortHex(owner)}</span>{wrongChain ? <span className="warn-text"> · wrong network</span> : ` · ${CHAIN_NAME}`}</span>}
        <span className={ageS !== undefined && ageS > 120 ? 'warn-text' : undefined}>
          {ageS !== undefined ? `Updated ${formatAgo(ageS)}` : ownerLoading ? 'Reading…' : ''}{' '}
          <button type="button" className="btn-link" disabled={ownerLoading} onClick={() => void refresh()} aria-label="Refresh balances">⟳</button>
        </span>
      </div>
      {readOnly && <p className="faint">Connect this wallet to manage it. Watching never needs a key.</p>}
      {balancesError && <p className="error-text">Could not read balances: {balancesError}</p>}
      {walletError && <p className="error-text">{walletError}</p>}

      {dlg === 'allowance' && balances && info && <AllowanceDialog current={balances.allowance} authorized={authorizedTotal(views)} token={info.tokenIn} onClose={() => setDlg(undefined)} />}
      {dlg === 'mint' && info && address && (
        <CallsReviewDialog title="Get 1,000 test USDC" summary="Mints 1,000 mock USDC to this wallet. Testnet only: anyone can mint this token and it has no value." calls={[mintCall(info.tokenIn, address, 1_000_000_000n)]} onClose={() => setDlg(undefined)} />
      )}
      {dlg === 'htlc0' && (
        <CallsReviewDialog title="Set HTLC allowance to 0" summary={`Removes the Garden HTLC's permission to move ${SWEEP.symbol} from this wallet. Transfers keep working: each one approves its exact amount in the same transaction.`} calls={[approveCall(SWEEP.token, SWEEP.htlc, 0n)]} onClose={() => setDlg(undefined)} />
      )}
      {dlg === 'details' && <UsdcDetails onClose={() => setDlg(undefined)} />}
    </>
  )
}

function UsdcDetails({ onClose }: { onClose: () => void }) {
  const { owner, balances, ownerState } = useApp()
  const now = useNow(15_000)
  const views = ownerState?.views ?? []
  const live = views.filter(isLive)
  const dueCount = live.filter((v) => !v.plan.paused && slotAt(v.plan, now).open).length
  return (
    <Modal title="USDC details" onClose={onClose}>
      {owner && <AddressBlock value={owner} label="Wallet (Starknet account)" />}
      <dl className="facts" style={{ marginTop: 10 }}>
        <Fact label="USDC balance">{balances ? usdc(balances.usdc) : '—'}</Fact>
        <Fact label="Allowance to registry">{balances ? usdc(balances.allowance) : '—'}<div className="faint">the most the registry may pull, in total</div></Fact>
        <Fact label="Authorized">{usdc(authorizedTotal(views))}<div className="faint">remaining buys × amount, live plans ({live.reduce((s, v) => s + v.plan.remaining, 0)} buys)</div></Fact>
        <Fact label="Eligible now">{usdc(eligibleNow(views, now))}<div className="faint">{dueCount} buy{dueCount === 1 ? '' : 's'} due right now</div></Fact>
        <Fact label="Funded">{balances ? usdc(fundedAmount(balances.usdc, balances.allowance)) : '—'}<div className="faint">lower of balance and allowance</div></Fact>
        <Fact label={`${SWEEP.symbol} allowance to Garden HTLC`}>{balances ? (balances.htlcAllowance === 0n ? <span className="ok-text">0 (as it should be)</span> : <span className="error-text">{satsWithBtc(balances.htlcAllowance)}</span>) : '—'}</Fact>
      </dl>
      <p className="faint">Balances are read from the bundled RPCs, never from a worker.</p>
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </Modal>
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
