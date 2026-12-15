/**
 * Bitcoin column: the user's own Bitcoin wallet and the sweep (ARCHITECTURE.md §5.2, §6.2, §7; DCA-UX §6).
 * Watch-only: the page never holds a Bitcoin key. Everything Garden, the bridge or mempool.space says
 * is rendered as text and labelled with its source.
 */
import { useMemo, useState } from 'react'
import { useApp } from '../app/AppContext'
import type { BitcoinState, SweepView } from '../app/useBitcoin'
import { btcAddressUrl, btcTxUrl, BTC_BRIDGE, BTC_NETWORK, IS_MAINNET, SWEEP, txUrl } from '../lib/config'
import { BtcKeyError, keyChecksum, parseBtcAddress, parseXpub, pathOf, deriveAddress, type ScriptType } from '../lib/btc'
import { fullPathOf } from '../lib/btcData'
import { allPass, checkSweepCalls, GardenError, orderRequest, refundCall, sweepCalls, verifyOrder, type CheckResult, type GardenFailure, type GardenOrder, type GardenQuote, type SweepExpectation } from '../lib/garden'
import { listSweeps, loadGardenAppId, removeDestination, saveDestination, type BtcDestinationRecord, type SweepRecord } from '../lib/storage'
import { errorText, formatDateTime, formatInterval, formatPrice, formatSats, satsToUsd, satsWithBtc, shortHex } from '../lib/units'
import { approveCall } from '../lib/calls'
import { Big, ExternalLink, Fact, Menu, Modal, Pill, TwoPressButton } from './kit'
import { CallsReviewDialog, TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'

const NET_LABEL = IS_MAINNET ? 'Bitcoin' : 'Bitcoin testnet4'

/** A Bitcoin address in groups of 4, selectable as one string. */
export function BtcAddress({ value, label }: { value: string; label?: string }) {
  const groups = value.match(/.{1,4}/g) ?? [value]
  return (
    <div className="address-block">
      {label && <div className="address-label">{label}</div>}
      <span className="mono" style={{ wordBreak: 'break-all' }} aria-label={value}>{groups.join(' ')}</span>
    </div>
  )
}

/** Total bitcoin: strkBTC still on Starknet + confirmed BTC in the user's own wallet (when watched). */
export function btcTotal(starknet: bigint | undefined, btc: BitcoinState): { total?: bigint; onchain?: bigint; onlyStarknet: boolean } {
  const onchain = btc.dest && !btc.record?.needsConfirmation && btc.scan ? btc.scan.confirmed : undefined
  if (starknet === undefined && onchain === undefined) return { onlyStarknet: true }
  return { total: (starknet ?? 0n) + (onchain ?? 0n), onchain, onlyStarknet: onchain === undefined }
}

export function UsdLine({ sats }: { sats: bigint }) {
  const { btcUsd } = useApp()
  if (!btcUsd) return null
  return <>≈ {satsToUsd(sats, btcUsd.price, btcUsd.decimals)} at {formatPrice(btcUsd.price, btcUsd.decimals)}{!IS_MAINNET && ' (test price)'}</>
}

type BtcDlg = 'setup' | 'sweep' | 'details' | 'remove' | 'deposits'

/** Right column: how much bitcoin, where it is, and the sweep (UX v2 §4, right). */
export function BitcoinSection({ btc, onSettings }: { btc: BitcoinState; onSettings: () => void }) {
  const { balances, readOnly, canSign, owner, showTestToken } = useApp()
  const [dlg, setDlg] = useState<BtcDlg>()
  const { record, dest, destError, destLoaded, scan, scanError, scanning, source } = btc
  const t = btcTotal(balances?.btc, btc)
  const sweepBal = balances?.sweepBalance
  const enough = sweepBal !== undefined && sweepBal >= SWEEP.minSats
  const sweepBlocked = !record || !!record.needsConfirmation || !dest ? 'Add your Bitcoin wallet first.'
    : btc.breaks.length > 0 ? 'Refused: see the warning above.'
    : !source ? 'Turn on a Bitcoin data source in Settings (a transfer needs a fresh scan to pick an unused address).'
    : !scan ? 'Waiting for a wallet scan…'
    : btc.next && !btc.next.ok ? btc.next.reason
    : sweepBal === undefined ? undefined
    : !enough ? `Garden's minimum is ${formatSats(SWEEP.minSats)}; you have ${formatSats(sweepBal)}${SWEEP.standIn ? ` of ${SWEEP.symbol}` : ''}.`
    : undefined

  const walletLine = !destLoaded ? <span className="muted">…</span>
    : !record ? <button type="button" className="btn-link" onClick={() => setDlg('setup')}>Add your Bitcoin wallet</button>
    : destError ? <span className="error-text">cannot be read · <button type="button" className="btn-link" onClick={() => setDlg('setup')}>set again</button></span>
    : record.needsConfirmation ? <button type="button" className="btn-link" onClick={() => setDlg('setup')}>Check and confirm (from a backup)</button>
    : !source ? <span className="muted">not shown · <button type="button" className="btn-link" onClick={onSettings}>Turn on</button></span>
    : scanError ? <span className="error-text" title={scanError}>could not read {source.label}</span>
    : !scan ? <span className="muted">checking…</span>
    : <strong>{formatSats(scan.confirmed)}</strong>

  return (
    <>
      <div className="col-head">
        <h2 className="col-title" id="btc-h">You receive</h2>
        <Menu label="Bitcoin options" items={[
          { label: record ? 'Change Bitcoin wallet' : 'Add your Bitcoin wallet', onClick: () => setDlg('setup') },
          record && source && { label: scanning ? 'Checking…' : 'Refresh', onClick: () => void btc.rescan(), disabled: scanning },
          !readOnly && showTestToken && { label: 'Show mstrkBTC in wallet', onClick: () => void showTestToken('out').catch(() => undefined) },
          dest && { label: 'Details', onClick: () => setDlg('details') },
          record && { label: 'Remove Bitcoin wallet', onClick: () => setDlg('remove'), danger: true },
        ]} />
      </div>

      {!owner && destLoaded && !record ? (
        <>
          <p style={{ marginTop: 0 }}><strong>Where your bitcoin ends up:</strong> your own Bitcoin wallet. This page only watches it.</p>
          <button type="button" className="btn btn-block" onClick={() => setDlg('setup')}>Add your Bitcoin wallet</button>
          <p className="faint">Public key or address only, never a seed. It can wait until your first transfer.</p>
        </>
      ) : (
        <Big sub={t.total !== undefined ? <><UsdLine sats={t.total} />{t.onlyStarknet && record && <div>on Starknet only</div>}</> : undefined}>
          {t.total !== undefined ? formatSats(t.total) : '—'}
        </Big>
      )}

      {btc.breaks.length > 0 && (
        <div className="notice-danger" role="alert">
          Your saved Bitcoin wallet changed since the last transfer or deposit: {btc.breaks.length} address{btc.breaks.length > 1 ? 'es' : ''} seen before do{btc.breaks.length > 1 ? '' : 'es'} not derive from it ({btc.breaks.slice(0, 2).map((b) => b.address).join(', ')}). Transfers are refused until this is resolved: restore the previous wallet, or confirm you replaced it on purpose by removing old transfer records via Backup → Replace.
        </div>
      )}

      {(owner || record) && <dl className="parts">
        <div className="part">
          <dt>Bought, on Starknet (strkBTC)</dt>
          <dd>{balances ? <strong>{formatSats(balances.btc)}</strong> : owner ? '—' : <span className="muted">connect a wallet</span>}</dd>
        </div>
        <div className="part">
          <dt>Sent to your Bitcoin wallet{dest?.record.label ? <span className="faint"> · {dest.record.label}</span> : null}</dt>
          <dd>{walletLine}{scan && scan.unconfirmed !== 0n && <div className="faint">+{formatSats(scan.unconfirmed)} unconfirmed</div>}</dd>
        </div>
      </dl>}

      {owner && !readOnly && (
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn-primary btn-block" disabled={!!sweepBlocked || !canSign || sweepBal === undefined} onClick={() => setDlg('sweep')}>Send to my Bitcoin wallet</button>
          {sweepBlocked && <p className="field-hint">{sweepBlocked}</p>}
          {SWEEP.standIn && !sweepBlocked && <p className="faint">Testnet: transfers send {SWEEP.symbol} ({formatSats(sweepBal ?? 0n)} here), Garden's testnet stand-in.</p>}
        </div>
      )}

      <Sweeps btc={btc} />
      {dest && source && scan && <Deposits btc={btc} limit={5} onAll={() => setDlg('deposits')} />}

      {dlg === 'setup' && <DestinationDialog current={record} onClose={() => setDlg(undefined)} onSaved={async () => { setDlg(undefined); await btc.reloadDestination() }} />}
      {dlg === 'sweep' && dest && <SweepDialog btc={btc} onClose={() => { setDlg(undefined); void btc.reloadSweeps() }} />}
      {dlg === 'details' && dest && <BitcoinDetails btc={btc} onClose={() => setDlg(undefined)} />}
      {dlg === 'deposits' && (
        <Modal title="Bitcoin deposits" subtitle={source ? `Reported by ${source.label}; informational only.` : undefined} onClose={() => setDlg(undefined)}>
          <Deposits btc={btc} limit={100} />
          <div className="dialog-actions"><button type="button" className="btn" onClick={() => setDlg(undefined)}>Close</button></div>
        </Modal>
      )}
      {dlg === 'remove' && (
        <Modal title="Remove the Bitcoin wallet?" subtitle="This page forgets the public key or address. Nothing moves; your coins stay in your wallet. Transfer records stay." onClose={() => setDlg(undefined)}>
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => setDlg(undefined)}>Back</button>
            <TwoPressButton label="Remove" confirmLabel="Confirm: remove" onConfirm={() => void removeDestination().then(btc.reloadDestination).then(() => setDlg(undefined))} />
          </div>
        </Modal>
      )}
    </>
  )
}

function BitcoinDetails({ btc, onClose }: { btc: BitcoinState; onClose: () => void }) {
  const { settings } = useApp()
  const d = btc.dest!
  const r = d.record
  const scan = btc.scan
  return (
    <Modal title="Bitcoin wallet details" subtitle={`${NET_LABEL} · watch-only: this page only has public information.`} onClose={onClose}>
      <dl className="facts small">
        <Fact label="Type">{r.type === 'xpub' ? `account key (${r.value.slice(0, 4)}), ${r.scriptType === 'p2wpkh' ? 'native SegWit p2wpkh (BIP84)' : 'Taproot p2tr (BIP86)'}` : `single address (${r.scriptType})`}</Fact>
        {r.type === 'xpub' && <Fact label="Key checksum"><span className="mono">#{keyChecksum(r.value)}</span> <span className="faint">(compare after a restore)</span></Fact>}
        {scan && <Fact label="Addresses with history">{scan.usedExternal.length + scan.usedChange.length} (scanned {scan.addressesScanned}{scan.complete ? '' : ', stopped at the safety cap'})</Fact>}
        {scan && <Fact label="Confirmed / unconfirmed">{satsWithBtc(scan.confirmed)}{scan.unconfirmed !== 0n ? ` · ${formatSats(scan.unconfirmed)} unconfirmed` : ''}</Fact>}
        <Fact label="Data source">{btc.source ? `${btc.source.label}${scan ? `, at ${formatDateTime(Math.floor(scan.at / 1000))}` : ''}` : 'none (Settings)'}{settings.mempoolFallback && !BTC_BRIDGE ? <div className="faint">opt-in; mempool.space sees the addresses this page asks about</div> : null}</Fact>
      </dl>
      <BtcAddress value={d.first} label={r.type === 'xpub' ? `Index 0, ${pathOf(r.scriptType, BTC_NETWORK, 0, 0)}` : 'Address'} />
      <p className="faint">Balances here are informational; transfers are checked on Starknet and with Garden.</p>
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  )
}

function Deposits({ btc, limit, onAll }: { btc: BitcoinState; limit: number; onAll?: () => void }) {
  const all = (btc.scan?.txs ?? []).filter((t) => t.received > 0n)
  const rows = all.slice(0, limit)
  const byTxid = new Map(btc.sweeps.filter((s) => s.record.btcTxid).map((s) => [s.record.btcTxid!, s]))
  return (
    <div className="box">
      <div className="box-head">
        <strong>Bitcoin deposits</strong>
        {onAll && all.length > limit && <button type="button" className="btn-link" onClick={onAll}>All ({all.length})</button>}
      </div>
      {!rows.length ? <p className="small muted" style={{ margin: 0 }}>No deposits yet.</p> : (
        <ul className="tx-list">
          {rows.map((t) => {
            const sw = byTxid.get(t.txid)
            const p = t.outputs[0]?.path
            return (
              <li key={t.txid}>
                <span>{t.time ? formatDateTime(t.time) : 'unconfirmed'}{p ? <span className="faint"> · {fullPathOf(btc.dest!, p, BTC_NETWORK)}</span> : null}</span>
                <span><strong>+{formatSats(t.received)}</strong> {sw && <Pill tone="ok">transfer</Pill>} <ExternalLink href={btcTxUrl(t.txid)}>{t.txid.slice(0, 6)}…</ExternalLink></span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ destination setup (H7, N9)

function DestinationDialog({ current, onClose, onSaved }: { current?: BtcDestinationRecord; onClose: () => void; onSaved: () => Promise<void> }) {
  const [type, setType] = useState<'xpub' | 'address'>(current?.type ?? 'xpub')
  const [scriptType, setScriptType] = useState<ScriptType>(current?.scriptType ?? 'p2wpkh')
  const [value, setValue] = useState(current?.value ?? '')
  const [label, setLabel] = useState(current?.label ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const [err, setErr] = useState<string>()

  const derived = useMemo(() => {
    if (!value.trim()) return undefined
    try {
      if (type === 'address') {
        const a = parseBtcAddress(value, BTC_NETWORK)
        return { first: a.address, second: undefined, scriptType: a.scriptType }
      }
      const x = parseXpub(value, BTC_NETWORK, scriptType)
      return { first: deriveAddress(x, scriptType, 0, 0), second: deriveAddress(x, scriptType, 0, 1), scriptType }
    } catch (e) {
      return { error: e instanceof BtcKeyError ? e.message : errorText(e) }
    }
  }, [type, scriptType, value])

  const save = async () => {
    if (!derived || 'error' in derived) return
    try {
      await saveDestination({ id: `d-${Date.now()}`, type, value: type === 'address' ? derived.first! : value.trim(), scriptType: derived.scriptType!, label: label.trim().slice(0, 60), addedAt: Date.now() })
      await onSaved()
    } catch (e) {
      setErr(errorText(e))
    }
  }

  return (
    <Modal title="Bitcoin destination" subtitle={`Where sent bitcoin goes. ${NET_LABEL}; public information only.`} onClose={onClose}>
      {current && !current.needsConfirmation && <div className="notice-warn small">Replacing the destination makes past transfers fail the continuity check until their deposits are accounted for (H5). Only replace it on purpose.</div>}
      <fieldset className="stack" style={{ border: 0, padding: 0 }}>
        <legend className="field-label">What do you have?</legend>
        <label className="radio"><input type="radio" checked={type === 'xpub'} onChange={() => setType('xpub')} /> An account public key ({IS_MAINNET ? 'xpub / zpub' : 'tpub / vpub'}): each transfer goes to a fresh address</label>
        <label className="radio"><input type="radio" checked={type === 'address'} onChange={() => setType('address')} /> A single address: every transfer goes to it</label>
      </fieldset>
      {type === 'xpub' && (
        <fieldset className="stack" style={{ border: 0, padding: 0 }}>
          <legend className="field-label">Script type (your wallet's account type)</legend>
          <label className="radio"><input type="radio" checked={scriptType === 'p2wpkh'} onChange={() => setScriptType('p2wpkh')} /> Native SegWit, addresses start with {IS_MAINNET ? 'bc1q' : 'tb1q'} (BIP84)</label>
          <label className="radio"><input type="radio" checked={scriptType === 'p2tr'} onChange={() => setScriptType('p2tr')} /> Taproot, addresses start with {IS_MAINNET ? 'bc1p' : 'tb1p'} (BIP86)</label>
          <p className="field-hint">Choose it explicitly: many wallets export a native SegWit account as {IS_MAINNET ? 'xpub' : 'tpub'}, so the prefix alone does not say.</p>
        </fieldset>
      )}
      <label className="field-label" htmlFor="btc-value">{type === 'xpub' ? 'Account public key' : 'Address'}</label>
      <textarea id="btc-value" className="input input-block mono" rows={3} spellCheck={false} autoComplete="off" value={value} onChange={(e) => { setValue(e.target.value); setConfirmed(false) }} />
      <label className="field-label" htmlFor="btc-label">Label (optional)</label>
      <input id="btc-label" className="input input-block" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />

      {derived && 'error' in derived && <p className="error-text small">{derived.error}</p>}
      {derived && !('error' in derived) && (
        <div className="subcard">
          <div className="field-label" style={{ marginTop: 0 }}>{type === 'xpub' ? 'Check index 0 against your wallet' : 'Check the address'}</div>
          <BtcAddress value={derived.first!} label={type === 'xpub' ? `First receive address, ${pathOf(scriptType, BTC_NETWORK, 0, 0)}` : 'Destination'} />
          {derived.second && <p className="faint">Next: {derived.second}</p>}
          <label className="radio" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
            {type === 'xpub' ? 'My own wallet shows exactly this as its first receive address.' : 'I copied this from my own wallet and checked every character.'}
          </label>
          <p className="faint">This is what stops a wrong or swapped key from sending your coins elsewhere. Open your wallet, look at its receive addresses, and compare.</p>
        </div>
      )}
      {err && <p className="error-text small">{err}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={!derived || 'error' in derived || !confirmed} onClick={() => void save()}>Save destination</button>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ the sweep (§5.2 Create → Verify → Build → Sign)

type Step =
  | { s: 'amount' }
  | { s: 'quoting' }
  | { s: 'quoted'; quote: GardenQuote }
  | { s: 'creating' }
  | { s: 'verified'; order: GardenOrder; checks: CheckResult[] }
  | { s: 'failed'; failure: GardenFailure }

function failureText(f: GardenFailure): string {
  switch (f.kind) {
    case 'no_quotes': return `Garden is not quoting this right now (${f.message}). That can last hours; nothing is wrong with your funds. Try again later.`
    case 'app_id_required': return 'Garden now requires an App ID: get one at portal.garden.finance and paste it in Settings. Nothing else on this page depends on it.'
    case 'unavailable': return `Cannot verify the order independently: ${f.message} The transfer stays disabled until Garden can be read directly from this page.`
    case 'rejected': return `Garden refused: ${f.message}`
  }
}

function SweepDialog({ btc, onClose }: { btc: BitcoinState; onClose: () => void }) {
  const { owner, balances, send, tx, canSign, clearTx } = useApp()
  const max = balances ? (balances.sweepBalance < SWEEP.sweepCap ? balances.sweepBalance : SWEEP.sweepCap) : 0n
  const [satsText, setSatsText] = useState(max.toString())
  const [step, setStep] = useState<Step>({ s: 'amount' })
  const [addrOk, setAddrOk] = useState(false)
  const sats = /^\d{1,10}$/.test(satsText.trim()) ? BigInt(satsText.trim()) : undefined
  const dest = btc.dest!
  const index = btc.next?.ok ? btc.next.index : undefined
  const address = index !== undefined ? dest.addressAt(index) : undefined
  const path = dest.record.type === 'xpub' && index !== undefined ? `0/${index}` : undefined
  const htlcAllowance = balances?.htlcAllowance ?? 0n

  const amountError = sats === undefined ? 'Enter a whole number of sats.' : sats < SWEEP.minSats ? `At least ${formatSats(SWEEP.minSats)} (Garden's minimum).` : sats > max ? `At most ${formatSats(max)} (balance${max === SWEEP.sweepCap ? ' and this page’s per-sweep cap' : ''}).` : undefined

  const expectation = (now?: number): SweepExpectation | undefined => owner && sats !== undefined && address ? {
    owner, sats, destination: address, sourceAsset: SWEEP.sourceAsset, destinationAsset: SWEEP.destinationAsset, htlc: SWEEP.htlc, token: SWEEP.token,
    maxSourceTimelock: SWEEP.maxSourceTimelock, minDestinationTimelock: SWEEP.minDestinationTimelock, minDestinationBps: SWEEP.minDestinationBps, sweepCap: SWEEP.sweepCap, now,
  } : undefined

  const getQuote = async () => {
    if (sats === undefined) return
    setStep({ s: 'quoting' })
    try {
      setStep({ s: 'quoted', quote: await btc.garden.quote(SWEEP.sourceAsset, SWEEP.destinationAsset, sats) })
    } catch (e) {
      setStep({ s: 'failed', failure: e instanceof GardenError ? e.failure : { kind: 'unavailable', message: errorText(e) } })
    }
  }

  const create = async (quote: GardenQuote) => {
    const x = expectation()
    if (!x || !owner || sats === undefined || !address) return
    setStep({ s: 'creating' })
    try {
      const orderId = await btc.garden.createOrder(orderRequest(SWEEP.sourceAsset, owner, sats, SWEEP.destinationAsset, address, quote), loadGardenAppId() || undefined)
      // The mandatory independent read: a fresh GET, never the POST answer (H6).
      const order = await btc.garden.getOrder(orderId)
      const checks = verifyOrder(order, expectation(Math.floor(Date.now() / 1000))!)
      if (allPass(checks)) {
        await btc.saveSweep({
          orderId, swapId: order.source_swap.swap_id, owner, createdAt: Date.now(), sats: sats.toString(), destination: address, path,
          destinationAmount: order.destination_swap.amount, secretHash: order.source_swap.secret_hash.replace(/^0x/, '').toLowerCase(), sourceAsset: SWEEP.sourceAsset,
          htlc: SWEEP.htlc, token: SWEEP.token, timelock: order.source_swap.timelock, status: 'created',
        })
      }
      setStep({ s: 'verified', order: { ...order, order_id: orderId }, checks })
    } catch (e) {
      setStep({ s: 'failed', failure: e instanceof GardenError ? e.failure : { kind: 'unavailable', message: errorText(e) } })
    }
  }

  const calls = step.s === 'verified' && allPass(step.checks) ? (() => {
    const x = expectation(Math.floor(Date.now() / 1000))!
    const c = sweepCalls(step.order, x)
    return checkSweepCalls(c, step.order, x).length === 0 ? c : undefined
  })() : undefined

  const sign = async () => {
    if (step.s !== 'verified' || !calls) return
    const orderId = step.order.order_id!
    await send(calls, 'Send to Bitcoin', async (hash) => {
      // Recorded before the receipt: if this page closes now, the refund watcher can still find the order (M6).
      const base = (await listSweeps()).find((s) => s.orderId === orderId)
      if (base) await btc.saveSweep({ ...base, initiateTx: hash, status: 'initiated' })
    })
    await btc.reloadSweeps()
  }

  return (
    <Modal title="Send to Bitcoin" subtitle="Garden swaps it to your own Bitcoin address. You sign once on Starknet; nothing is signed until the last step." onClose={() => { clearTx(); onClose() }} wide>
      {htlcAllowance > 0n ? (
        <div className="notice-danger">
          Your wallet still lets the Garden HTLC move {satsWithBtc(htlcAllowance)} of {SWEEP.symbol}. Set it to 0 first; this page approves the exact amount inside the transfer itself.
          <WalletCallsPreview calls={[approveCall(SWEEP.token, SWEEP.htlc, 0n)]} />
          <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" disabled={!canSign || txBusy(tx)} onClick={() => void send([approveCall(SWEEP.token, SWEEP.htlc, 0n)], 'Set HTLC allowance to 0')}>Approve in wallet</button></div>
        </div>
      ) : !address ? (
        <div className="notice-warn">{btc.next && !btc.next.ok ? btc.next.reason : 'Waiting for a wallet scan to pick an unused address.'}</div>
      ) : (
        <>
          <label className="field-label" htmlFor="sw-sats">Amount</label>
          <div className="row"><input id="sw-sats" className="input input-num" inputMode="numeric" value={satsText} disabled={step.s !== 'amount' && step.s !== 'failed'} onChange={(e) => { setSatsText(e.target.value); setStep({ s: 'amount' }) }} /> <span className="unit">sats of {SWEEP.symbol}</span></div>
          <p className="field-hint">{amountError ?? `≈ ${satsWithBtc(sats!)}. Per-sweep cap ${formatSats(SWEEP.sweepCap)}.`}</p>

          <div className="subcard">
            <div className="field-label" style={{ marginTop: 0 }}>Goes to</div>
            <BtcAddress value={address} label={path ? `Unused address ${pathOf(dest.record.scriptType, BTC_NETWORK, 0, index!)}` : 'Your saved address'} />
            <label className="radio" style={{ marginTop: 8 }}><input type="checkbox" checked={addrOk} onChange={(e) => setAddrOk(e.target.checked)} /> I checked in my own wallet that this address is mine{path ? ` (receive address #${index})` : ''}.</label>
          </div>

          {step.s === 'amount' && <div className="dialog-actions"><button type="button" className="btn-primary" disabled={!!amountError || !addrOk} onClick={() => void getQuote()}>Get Garden quote</button></div>}
          {(step.s === 'quoting' || step.s === 'creating') && <p className="muted">{step.s === 'quoting' ? 'Asking Garden for a quote…' : 'Creating the order, then reading it back from Garden…'}</p>}
          {step.s === 'failed' && <div className={step.failure.kind === 'no_quotes' ? 'notice-info' : 'notice-danger'} role="status">{failureText(step.failure)}<div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" onClick={() => setStep({ s: 'amount' })}>Back</button></div></div>}
          {step.s === 'quoted' && (
            <div className="subcard">
              <dl className="facts">
                <Fact label="You send">{satsWithBtc(step.quote.sourceAmount)} of {SWEEP.symbol}</Fact>
                <Fact label="You receive (Garden quote)">{satsWithBtc(step.quote.destinationAmount)}</Fact>
                <Fact label="Garden fee">{step.quote.feeBps} bps · about {formatInterval(Math.max(60, step.quote.estimatedTime))}</Fact>
              </dl>
              <p className="faint">Creating the order signs nothing. Garden's answer is then read back independently and checked field by field.</p>
              <div className="dialog-actions">
                <button type="button" className="btn" onClick={() => setStep({ s: 'amount' })}>Back</button>
                <button type="button" className="btn-primary" disabled={!addrOk || !!amountError} onClick={() => void create(step.quote)}>Create order</button>
              </div>
            </div>
          )}
          {step.s === 'verified' && (
            <>
              <div className="subcard">
                <div className="field-label" style={{ marginTop: 0 }}>Garden's order, read back and checked ({step.checks.filter((c) => c.ok).length}/{step.checks.length})</div>
                <ul className="checklist small">
                  {step.checks.map((c) => <li key={c.id} className={c.ok ? 'ok-text' : 'error-text'}>{c.ok ? '✔' : '✘'} {c.label}: <span className="mono" style={{ wordBreak: 'break-all' }}>{c.detail}</span></li>)}
                </ul>
                <p className="faint">Order {step.order.order_id}. Source: {SWEEP.api.replace(/^https:\/\//, '')} (fresh GET).</p>
              </div>
              {!calls ? <div className="notice-danger">This order does not match what you asked for. Do not sign anything for it; nothing has been sent.</div> : (
                <>
                  <WalletCallsPreview calls={calls} />
                  <div className="dialog-actions">
                    <button type="button" className="btn" onClick={() => { clearTx(); onClose() }}>Cancel</button>
                    <button type="button" className="btn-primary" disabled={!canSign || txBusy(tx) || tx.phase === 'accepted'} onClick={() => void sign()}>Approve in wallet</button>
                  </div>
                </>
              )}
            </>
          )}
          {tx.phase !== 'idle' && tx.title === 'Send to Bitcoin' && <TxOutcome tx={tx} />}
          {tx.phase === 'accepted' && tx.title === 'Send to Bitcoin' && <p className="small">Garden normally pays within minutes. Progress shows under "Transfers to Bitcoin" in the Bitcoin column; if Garden never pays, a refund button appears there once the timelock has passed.</p>}
        </>
      )}
      {tx.phase !== 'idle' && tx.title === 'Set HTLC allowance to 0' && <TxOutcome tx={tx} />}
    </Modal>
  )
}

// ------------------------------------------------------------------ sweep records + refund watcher (M6)

function sweepPill(v: SweepView): { tone: 'ok' | 'warn' | 'danger' | 'neutral' | 'blue'; text: string } {
  const r = v.record
  if (v.arrived) return { tone: 'ok', text: 'Arrived' }
  if (r.status === 'refunded') return { tone: 'neutral', text: 'Refunded' }
  if (r.status === 'expired') return { tone: 'neutral', text: r.initiateTx ? 'Failed' : 'Not started' }
  if (v.htlc?.kind === 'refundable') return { tone: 'danger', text: 'Refund available' }
  if (r.status === 'redeemed') return { tone: r.btcTxid ? 'blue' : 'warn', text: r.btcTxid ? 'Paid, awaiting deposit' : 'Garden took it, payout pending' }
  if (r.status === 'initiated') return { tone: 'blue', text: 'Locked, waiting for Garden' }
  return { tone: 'neutral', text: 'Created' }
}

function Sweeps({ btc }: { btc: BitcoinState }) {
  if (!btc.sweeps.length) return null
  return (
    <div className="box">
      <div className="box-head"><strong>Transfers to Bitcoin</strong></div>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {btc.sweeps.map((v) => <SweepRow key={v.record.orderId} v={v} btc={btc} />)}
      </ul>
    </div>
  )
}

function SweepRow({ v, btc }: { v: SweepView; btc: BitcoinState }) {
  const { readOnly } = useApp()
  const [open, setOpen] = useState(false)
  const [refunding, setRefunding] = useState(false)
  const r: SweepRecord = v.record
  const pill = sweepPill(v)
  const stale = r.btcTxid && !v.arrived && Date.now() - r.createdAt > 3 * 3600_000
  return (
    <li className="sweep-row">
      <div className="row-between" style={{ gap: 8 }}>
        <span><strong>{formatSats(BigInt(r.sats))}</strong> <span className="faint">· {formatDateTime(Math.floor(r.createdAt / 1000))}</span></span>
        <Pill tone={pill.tone} dot>{pill.text}</Pill>
      </div>
      {v.htlc?.kind === 'locked' && <div className="faint">Refund possible after block {v.htlc.refundableAt.toString()} (≈ {formatInterval(Math.round(Number(v.htlc.blocksLeft) * 1.7))}), if Garden has not paid.</div>}
      {stale && <div className="notice-warn small">Garden reports a payout, but your wallet history does not show it at {r.destination} yet. Check the transaction on a Bitcoin explorer{btc.source ? '' : ' (turn on a data source in Settings)'}.</div>}
      {v.watchError && <p className="small error-text">{v.watchError}</p>}
      {v.htlc?.kind === 'refundable' && !readOnly && r.htlcOrderId && (
        <div className="notice-danger small">
          Garden did not complete this transfer and the timelock has passed. The {formatSats(BigInt(r.sats))} locked in the HTLC can return to your Starknet wallet.
          <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" onClick={() => setRefunding(true)}>Refund to my wallet…</button></div>
        </div>
      )}
      <button type="button" className="btn-link small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide details' : 'Details'}</button>
      {open && (
        <dl className="facts small">
          <Fact label="To">{r.destination}{r.path ? ` (${r.path})` : ''} · expects ≥ {formatSats(BigInt(r.destinationAmount))}</Fact>
          <Fact label="Garden order"><span className="mono">{r.orderId.slice(0, 16)}…</span>{r.imported ? ' (from a backup)' : ''}</Fact>
          {r.initiateTx && <Fact label="Starknet"><ExternalLink href={txUrl(r.initiateTx)}>initiate {shortHex(r.initiateTx)}</ExternalLink>{r.refundTx && <> · <ExternalLink href={txUrl(r.refundTx)}>refund {shortHex(r.refundTx)}</ExternalLink></>}</Fact>}
          {r.btcTxid && <Fact label="Bitcoin payout"><ExternalLink href={btcTxUrl(r.btcTxid)}>{r.btcTxid.slice(0, 16)}…</ExternalLink> <span className="faint">(txid reported by Garden)</span></Fact>}
          {(r.status === 'redeemed' || r.status === 'initiated') && <Fact label="Destination"><ExternalLink href={btcAddressUrl(r.destination)}>on mempool.space</ExternalLink></Fact>}
        </dl>
      )}
      {refunding && r.htlcOrderId && (
        <CallsReviewDialog
          title={`Refund transfer ${r.orderId.slice(0, 8)}`}
          summary={<>Returns {satsWithBtc(BigInt(r.sats))} of {SWEEP.symbol} from the pinned Garden HTLC to this wallet. HTLC order id <span className="mono">{r.htlcOrderId}</span>.</>}
          calls={[refundCall(r.htlc, r.htlcOrderId)]}
          onSubmitted={async (hash) => btc.saveSweep({ ...r, refundTx: hash })}
          onClose={() => { setRefunding(false); void btc.reloadSweeps() }}
        />
      )}
    </li>
  )
}
