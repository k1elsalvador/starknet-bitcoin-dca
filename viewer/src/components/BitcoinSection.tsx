/**
 * Section (c): Bitcoin wallet and the sweep (ARCHITECTURE.md §5.2, §6.2, §7; DCA-UX §6).
 * Watch-only: the page never holds a Bitcoin key. Everything Garden, the bridge or mempool.space says
 * is rendered as text and labelled with its source.
 */
import { useMemo, useState } from 'react'
import { useApp } from '../app/AppContext'
import { useBitcoin, type BitcoinState, type SweepView } from '../app/useBitcoin'
import { btcAddressUrl, btcTxUrl, BTC_BRIDGE, BTC_NETWORK, IS_MAINNET, SWEEP, txUrl } from '../lib/config'
import { BtcKeyError, keyChecksum, parseBtcAddress, parseXpub, pathOf, deriveAddress, type ScriptType } from '../lib/btc'
import { fullPathOf } from '../lib/btcData'
import { allPass, checkSweepCalls, GardenError, orderRequest, refundCall, sweepCalls, verifyOrder, type CheckResult, type GardenFailure, type GardenOrder, type GardenQuote, type SweepExpectation } from '../lib/garden'
import { listSweeps, loadGardenAppId, removeDestination, saveDestination, type BtcDestinationRecord, type SweepRecord } from '../lib/storage'
import { errorText, formatDateTime, formatInterval, formatSats, satsWithBtc, shortHex } from '../lib/units'
import { approveCall } from '../lib/calls'
import { ExternalLink, Fact, Modal, Pill, TwoPressButton } from './kit'
import { TxOutcome, txBusy, WalletCallsPreview } from './WalletCalls'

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

export function BitcoinSection() {
  const btc = useBitcoin()
  const { settings, readOnly } = useApp()
  const [setup, setSetup] = useState(false)
  const [sweeping, setSweeping] = useState(false)
  const { record, dest, destError, destLoaded, scan, scanError, scanning, source } = btc

  return (
    <section className="card" id="bitcoin" aria-labelledby="btc-h">
      <h2 className="section-title" id="btc-h"><span className="section-tag">(c)</span> Bitcoin wallet</h2>
      {!IS_MAINNET && <p className="small muted" style={{ marginTop: 0 }}>Testnet build: Bitcoin testnet4 through Garden testnet{SWEEP.standIn ? `; sweeps send ${SWEEP.symbol} on Starknet Sepolia (Garden testnet has no strkBTC liquidity), through the same HTLC contract code` : ''}.</p>}

      {!destLoaded ? <p className="muted">Loading…</p> : !record ? (
        <div>
          <p style={{ marginTop: 0 }}>Choose where swept {IS_MAINNET ? 'bitcoin' : 'testnet coins'} go: your own {NET_LABEL} wallet. This page only needs its <strong>public</strong> account key (watch-only) or one address; it never sees a seed or private key.</p>
          <button type="button" className="btn-primary" onClick={() => setSetup(true)}>Set your Bitcoin destination</button>
        </div>
      ) : destError ? (
        <div className="notice-danger">The saved destination cannot be read ({destError}). <button type="button" className="btn-link" onClick={() => setSetup(true)}>Set it again</button></div>
      ) : record.needsConfirmation ? (
        <div className="notice-warn">
          This destination came from a backup file. Before it is used, check index 0 against your own wallet again (a crafted backup could swap it).
          <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" onClick={() => setSetup(true)}>Check and confirm</button></div>
        </div>
      ) : dest && (
        <>
          <DestinationSummary btc={btc} onChange={() => setSetup(true)} />
          {btc.breaks.length > 0 && (
            <div className="notice-danger" role="alert">
              Your saved destination changed since the last sweep or deposit: {btc.breaks.length} address{btc.breaks.length > 1 ? 'es' : ''} seen before do{btc.breaks.length > 1 ? '' : 'es'} not derive from it ({btc.breaks.slice(0, 2).map((b) => b.address).join(', ')}). Sweeps are refused until this is resolved: restore the previous destination, or confirm you replaced it on purpose by removing old sweep records via Backup → Replace.
            </div>
          )}
          <div className="subcard">
            <div className="row-between">
              <div className="field-label" style={{ marginTop: 0 }}>Balance and deposits</div>
              {source && <button type="button" className="btn-link small" disabled={scanning} onClick={() => void btc.rescan()}>{scanning ? 'Checking…' : 'Refresh'}</button>}
            </div>
            {!source ? (
              <p className="small muted">No Bitcoin data source is on. {BTC_BRIDGE ? '' : 'This build has no pinned Bitcoin bridge yet; '}turn on <strong>mempool.space</strong> in Settings to see balance and deposits (mempool.space then sees your addresses).</p>
            ) : scanError ? (
              <p className="small error-text">Could not read {source.label}: {scanError}</p>
            ) : !scan ? <p className="small muted">Checking {source.label}…</p> : (
              <>
                <dl className="facts">
                  <Fact label="Confirmed">{satsWithBtc(scan.confirmed)}</Fact>
                  {scan.unconfirmed !== 0n && <Fact label="Unconfirmed">{satsWithBtc(scan.unconfirmed)}</Fact>}
                  <Fact label="Addresses with history">{scan.usedExternal.length + scan.usedChange.length} (scanned {scan.addressesScanned}{scan.complete ? '' : ', stopped at the safety cap'})</Fact>
                </dl>
                <Deposits btc={btc} />
                <p className="faint">Reported by {source.label}{settings.mempoolFallback && !BTC_BRIDGE ? ' (opt-in; it sees the addresses this page asks about)' : ''}, at {formatDateTime(Math.floor(scan.at / 1000))}. Balances here are informational; sweeps are checked on Starknet and with Garden.</p>
              </>
            )}
          </div>
          <SweepNudge btc={btc} onSweep={() => setSweeping(true)} readOnly={readOnly} />
        </>
      )}

      <Sweeps btc={btc} />

      {setup && <DestinationDialog current={record} onClose={() => setSetup(false)} onSaved={async () => { setSetup(false); await btc.reloadDestination() }} />}
      {sweeping && dest && <SweepDialog btc={btc} onClose={() => { setSweeping(false); void btc.reloadSweeps() }} />}
    </section>
  )
}

function DestinationSummary({ btc, onChange }: { btc: BitcoinState; onChange: () => void }) {
  const d = btc.dest!
  const r = d.record
  return (
    <div className="subcard">
      <div className="row-between">
        <div className="field-label" style={{ marginTop: 0 }}>Destination{r.label ? `: ${r.label}` : ''}</div>
        <Pill tone="ok" dot>Confirmed</Pill>
      </div>
      <dl className="facts small">
        <Fact label="Type">{r.type === 'xpub' ? `account key (${r.value.slice(0, 4)}), ${r.scriptType === 'p2wpkh' ? 'native SegWit p2wpkh (BIP84)' : 'Taproot p2tr (BIP86)'}` : `single address (${r.scriptType})`}</Fact>
        {r.type === 'xpub' && <Fact label="Key checksum"><span className="mono">#{keyChecksum(r.value)}</span> <span className="faint">(compare after a restore)</span></Fact>}
      </dl>
      <BtcAddress value={d.first} label={r.type === 'xpub' ? `Index 0, ${pathOf(r.scriptType, BTC_NETWORK, 0, 0)}` : 'Address'} />
      <div className="row" style={{ marginTop: 8, gap: 8 }}>
        <button type="button" className="btn btn-small" onClick={onChange}>Change</button>
        <TwoPressButton label="Remove" confirmLabel="Remove the destination?" onConfirm={() => void removeDestination().then(btc.reloadDestination)} />
      </div>
    </div>
  )
}

function Deposits({ btc }: { btc: BitcoinState }) {
  const rows = (btc.scan?.txs ?? []).filter((t) => t.received > 0n).slice(0, 25)
  const byTxid = new Map(btc.sweeps.filter((s) => s.record.btcTxid).map((s) => [s.record.btcTxid!, s]))
  if (!rows.length) return <p className="small muted">No deposits yet.</p>
  return (
    <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: '8px 0' }}>
      {rows.map((t) => {
        const sw = byTxid.get(t.txid)
        const p = t.outputs[0]?.path
        return (
          <li key={t.txid} className="row-between small" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span>{t.time ? formatDateTime(t.time) : 'unconfirmed'} · <strong>+{formatSats(t.received)}</strong>{p ? <span className="faint"> · {fullPathOf(btc.dest!, p, BTC_NETWORK)}</span> : null}</span>
            <span>{sw && <Pill tone="ok">Sweep {sw.record.orderId.slice(0, 8)}</Pill>} <ExternalLink href={btcTxUrl(t.txid)}>{t.txid.slice(0, 8)}…</ExternalLink></span>
          </li>
        )
      })}
    </ul>
  )
}

function SweepNudge({ btc, onSweep, readOnly }: { btc: BitcoinState; onSweep: () => void; readOnly: boolean }) {
  const { balances, canSign } = useApp()
  const bal = balances?.sweepBalance
  if (bal === undefined) return null
  const enough = bal >= SWEEP.minSats
  return (
    <div className="subcard">
      <div className="field-label" style={{ marginTop: 0 }}>Sweep to Bitcoin</div>
      <p className="small" style={{ marginTop: 0 }}>{SWEEP.symbol} in your Starknet wallet: <strong>{satsWithBtc(bal)}</strong>.{' '}
        {bal >= SWEEP.threshold ? 'Enough to sweep in one go.' : enough ? `Below the suggested ${formatSats(SWEEP.threshold)}; sweeping now pays the Bitcoin miner fee on a smaller amount.` : `Garden's minimum is ${formatSats(SWEEP.minSats)}.`}
      </p>
      {btc.next && !btc.next.ok && <p className="small warn-text">{btc.next.reason}</p>}
      {!readOnly && <button type="button" className="btn-primary" disabled={!enough || !canSign || btc.breaks.length > 0 || !btc.scan || (btc.next !== undefined && !btc.next.ok)} onClick={onSweep}>Sweep to my Bitcoin wallet</button>}
      {!btc.scan && <p className="faint">A sweep needs a fresh wallet scan first (to pick an unused address).</p>}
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
    <Modal title="Bitcoin destination" subtitle={`Where swept coins go. ${NET_LABEL}; public information only.`} onClose={onClose}>
      {current && !current.needsConfirmation && <div className="notice-warn small">Replacing the destination makes past sweeps fail the continuity check until their deposits are accounted for (H5). Only replace it on purpose.</div>}
      <fieldset className="stack" style={{ border: 0, padding: 0 }}>
        <legend className="field-label">What do you have?</legend>
        <label className="radio"><input type="radio" checked={type === 'xpub'} onChange={() => setType('xpub')} /> An account public key ({IS_MAINNET ? 'xpub / zpub' : 'tpub / vpub'}): each sweep goes to a fresh address</label>
        <label className="radio"><input type="radio" checked={type === 'address'} onChange={() => setType('address')} /> A single address: every sweep goes to it</label>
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
    case 'unavailable': return `Cannot verify the order independently: ${f.message} The sweep stays disabled until Garden can be read directly from this page.`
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
    await send(calls, 'Sweep to Bitcoin', async (hash) => {
      // Recorded before the receipt: if this page closes now, the refund watcher can still find the order (M6).
      const base = (await listSweeps()).find((s) => s.orderId === orderId)
      if (base) await btc.saveSweep({ ...base, initiateTx: hash, status: 'initiated' })
    })
    await btc.reloadSweeps()
  }

  return (
    <Modal title="Sweep to Bitcoin" subtitle="Garden swaps it to your own Bitcoin address. You sign once on Starknet; nothing is signed until the last step." onClose={() => { clearTx(); onClose() }} wide>
      {htlcAllowance > 0n ? (
        <div className="notice-danger">
          Your wallet still lets the Garden HTLC move {satsWithBtc(htlcAllowance)} of {SWEEP.symbol}. Set it to 0 first; this page approves the exact amount inside the sweep itself.
          <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" disabled={!canSign || txBusy(tx)} onClick={() => void send([approveCall(SWEEP.token, SWEEP.htlc, 0n)], 'Set HTLC allowance to 0')}>Set it to 0</button></div>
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
          {tx.phase !== 'idle' && tx.title === 'Sweep to Bitcoin' && <TxOutcome tx={tx} />}
          {tx.phase === 'accepted' && tx.title === 'Sweep to Bitcoin' && <p className="small">Garden normally pays within minutes. Progress shows under "Sweeps" in section (c); if Garden never pays, a refund button appears there once the timelock has passed.</p>}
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
    <div className="subcard">
      <div className="field-label" style={{ marginTop: 0 }}>Sweeps</div>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {btc.sweeps.map((v) => <SweepRow key={v.record.orderId} v={v} btc={btc} />)}
      </ul>
    </div>
  )
}

function SweepRow({ v, btc }: { v: SweepView; btc: BitcoinState }) {
  const { send, tx, canSign, readOnly } = useApp()
  const r: SweepRecord = v.record
  const pill = sweepPill(v)
  const stale = r.btcTxid && !v.arrived && Date.now() - r.createdAt > 3 * 3600_000
  const refund = async () => {
    if (!r.htlcOrderId) return
    await send([refundCall(r.htlc, r.htlcOrderId)], `Refund sweep ${r.orderId.slice(0, 8)}`, async (hash) => btc.saveSweep({ ...r, refundTx: hash }))
    await btc.reloadSweeps()
  }
  return (
    <li className="plan-card">
      <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <strong>{satsWithBtc(BigInt(r.sats))}</strong>
        <Pill tone={pill.tone} dot>{pill.text}</Pill>
      </div>
      <dl className="facts small">
        <Fact label="Created">{formatDateTime(Math.floor(r.createdAt / 1000))}{r.imported ? ' (from a backup)' : ''}</Fact>
        <Fact label="To">{r.destination}{r.path ? ` (${r.path})` : ''} · expects ≥ {formatSats(BigInt(r.destinationAmount))}</Fact>
        <Fact label="Garden order"><span className="mono">{r.orderId.slice(0, 16)}…</span></Fact>
        {r.initiateTx && <Fact label="Starknet"><ExternalLink href={txUrl(r.initiateTx)}>initiate {shortHex(r.initiateTx)}</ExternalLink>{r.refundTx && <> · <ExternalLink href={txUrl(r.refundTx)}>refund {shortHex(r.refundTx)}</ExternalLink></>}</Fact>}
        {r.btcTxid && <Fact label="Bitcoin payout"><ExternalLink href={btcTxUrl(r.btcTxid)}>{r.btcTxid.slice(0, 16)}…</ExternalLink> <span className="faint">(txid reported by Garden)</span></Fact>}
        {v.htlc?.kind === 'locked' && <Fact label="Refund possible">after block {v.htlc.refundableAt.toString()} (≈ {formatInterval(Math.round(Number(v.htlc.blocksLeft) * 1.7))} from now), if Garden has not paid</Fact>}
      </dl>
      {stale && <div className="notice-warn small">Garden reports a payout, but your wallet history does not show it at {r.destination} yet. Check the transaction on a Bitcoin explorer{btc.source ? '' : ' (turn on a data source in Settings)'}.</div>}
      {v.watchError && <p className="small error-text">{v.watchError}</p>}
      {v.htlc?.kind === 'refundable' && !readOnly && (
        <div className="notice-danger small">
          Garden did not complete this sweep and the timelock has passed. The {formatSats(BigInt(r.sats))} locked in the HTLC can be returned to your Starknet wallet.
          <div style={{ marginTop: 8 }}><button type="button" className="btn btn-small" disabled={!canSign || txBusy(tx)} onClick={() => void refund()}>Refund to my wallet</button></div>
        </div>
      )}
      {tx.phase !== 'idle' && tx.title === `Refund sweep ${r.orderId.slice(0, 8)}` && <TxOutcome tx={tx} />}
      {r.status === 'redeemed' || r.status === 'initiated' ? <p className="faint"><ExternalLink href={btcAddressUrl(r.destination)}>Destination on mempool.space</ExternalLink></p> : null}
    </li>
  )
}
