import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useApp } from '../app/AppContext'
import { BTC_BRIDGE, BUILD, CHAIN_NAME, contractUrl, IS_MAINNET, PACKAGE_REGISTRY, REGISTRY, RPC_URLS, rpcOperator, SWEEP } from '../lib/config'
import { exportBackup, importBackup, loadGardenAppId, loadLastExport, loadSettings, parseBackup, saveGardenAppId, type Backup } from '../lib/storage'
import { errorText, formatDateTime, fullHex, shortHex } from '../lib/units'
import { deviceNpub, regenerateDeviceKey } from '../lib/worker'
import { AddressBlock, CopyButton, ExternalLink, Modal, TwoPressButton } from './kit'
import { useChecksum } from './WalletSection'

export type FooterDlg = 'settings' | 'backup' | 'fees' | 'registry'

/** Thin bar: the pinned registry (short form + checksum), RPC operators, build, and the rest one click away. */
export function FooterBar({ open }: { open: (d: FooterDlg) => void }) {
  const checksum = useChecksum(REGISTRY)
  const ops = new Set(RPC_URLS.map(rpcOperator)).size
  return (
    <footer className="footbar">
      <span>Registry {REGISTRY ? <button type="button" className="btn-link mono" onClick={() => open('registry')}>{shortHex(REGISTRY)}</button> : 'not set'} <span className="mono">#{checksum ?? '…'}</span></span>
      <span>{ops} RPC operator{ops === 1 ? '' : 's'}</span>
      <span>build <span className="mono">{BUILD.commit.slice(0, 7)}</span></span>
      <span className="footbar-spacer" />
      <button type="button" className="btn-link" onClick={() => open('fees')}>How fees work</button>
      <button type="button" className="btn-link" onClick={() => open('backup')}>Backup</button>
      <button type="button" className="btn-link" onClick={() => open('settings')}>Settings</button>
      <ExternalLink href={BUILD.repo}>Source</ExternalLink>
    </footer>
  )
}

export function FooterDialogs({ dlg, onClose }: { dlg?: FooterDlg; onClose: () => void }) {
  if (dlg === 'settings') return <SettingsDialog onClose={onClose} />
  if (dlg === 'backup') return <BackupDialog onClose={onClose} />
  if (dlg === 'fees') return <FeesDialog onClose={onClose} />
  if (dlg === 'registry') return <RegistryDialog onClose={onClose} />
  return null
}

function RegistryDialog({ onClose }: { onClose: () => void }) {
  const { info, tokenNote } = useApp()
  const checksum = useChecksum(REGISTRY)
  return (
    <Modal title="DCA registry" subtitle="The immutable contract every plan runs through, pinned in this build." onClose={onClose}>
      {REGISTRY ? (
        <>
          <AddressBlock value={REGISTRY} label="Registry address" />
          <p className="faint">checksum <span className="mono">#{checksum ?? '…'}</span> (first 8 hex of sha256 of the address; compare with the README) · <ExternalLink href={contractUrl(fullHex(REGISTRY))}>Explorer</ExternalLink></p>
          {info && (
            <dl className="facts small">
              <div className="fact-row"><dt>Spends (token_in)</dt><dd className="mono">{fullHex(info.tokenIn)}</dd></div>
              <div className="fact-row"><dt>Buys (token_out)</dt><dd className="mono">{fullHex(info.tokenOut)}</dd></div>
            </dl>
          )}
          {tokenNote === 'mock' && <p className="faint">Testnet: this registry uses mock tokens and a mock price oracle, read from the registry itself. Anyone can mint them.</p>}
        </>
      ) : <p className="error-text">No registry pinned for {CHAIN_NAME}.</p>}
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  )
}

function FeesDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How fees work" subtitle="Why buys are cheap and transfers are batched." onClose={onClose}>
      <dl className="facts small">
        <div className="fact-row"><dt>Each buy: AVNU swap fee</dt><dd>0.13–0.14 % (measured)</dd></div>
        <div className="fact-row"><dt>Each buy: worker fee</dt><dd>up to the max fee per buy you set (K1 reference: 0.05 USDC)</dd></div>
        <div className="fact-row"><dt>Each buy: Bitcoin miner fee</dt><dd>none</dd></div>
        <div className="fact-row"><dt>Each transfer: Garden fee</dt><dd>30 bps</dd></div>
        <div className="fact-row"><dt>Each transfer: Bitcoin miner fee</dt><dd>142–154 sats at 1 sat/vB, once per transfer</dd></div>
      </dl>
      <p className="small">A direct on-chain conversion measured 0.99 % at 20 USDC, 0.66 % at 50 USDC and 0.55 % at 100 USDC. Batching buys into one transfer (default at 50,000 sats) pays the miner fee once instead of every time. The buy leg is enforced by a contract (oracle price floor, output always to your wallet); the Bitcoin leg goes through Garden, which you check yourself at transfer time.</p>
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  )
}

function DeviceKey() {
  const [npub, setNpub] = useState<string>()
  const [showKey, setShowKey] = useState(false)
  const { settings } = useApp()
  useEffect(() => {
    void deviceNpub().then(setNpub)
  }, [])
  return (
    <div className="subcard">
      <div className="field-label" style={{ marginTop: 0 }}>This browser's key</div>
      <div className="row-between">
        <button type="button" className="btn-link mono" onClick={() => setShowKey(!showKey)}>{npub ? (showKey ? npub : `${npub.slice(0, 10)}…${npub.slice(-4)}`) : '…'}</button>
        {npub && <CopyButton text={npub} />}
      </div>
      <p className="faint" style={{ margin: '4px 0' }}>
        Used only to talk to workers over Nostr relays. It grants nothing: it cannot move funds, change plans, or sign for your wallet. Regenerating it only means private workers must approve this browser again.
        {settings.customWorkers.length > 0 && ' You have custom workers; if one is private, request access again after regenerating.'}
      </p>
      <TwoPressButton className="btn btn-small" label="Regenerate key" confirmLabel="Confirm: new key" onConfirm={() => void regenerateDeviceKey().then(setNpub)} />
    </div>
  )
}

function BackupDialog({ onClose }: { onClose: () => void }) {
  const { updateSettings, owner, address } = useApp()
  const navigate = useNavigate()
  const [last, setLast] = useState(loadLastExport())
  const [pending, setPending] = useState<Backup>()
  const [msg, setMsg] = useState<string>()
  const [err, setErr] = useState<string>()
  const file = useRef<HTMLInputElement>(null)

  async function doExport() {
    const b = await exportBackup(location.origin, owner)
    const url = URL.createObjectURL(new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `starknet-bitcoin-dca-backup-${new Date(b.exportedAt).toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    setLast(b.exportedAt)
  }
  async function onFile(f: File) {
    setErr(undefined)
    setMsg(undefined)
    try {
      setPending(parseBackup(await f.text()))
    } catch (e) {
      setErr(errorText(e))
    }
  }
  async function apply(mode: 'merge' | 'replace') {
    if (!pending) return
    const r = await importBackup(pending, mode)
    updateSettings(loadSettings())
    const from = pending.owner
    // No wallet connected here: show the backup's plans right away (read-only, it needs no key).
    const opened = !!from && !address
    setMsg(`Imported (${mode}): ${r.newSweeps} transfer record(s) new to this browser, ${r.destinations} Bitcoin destination(s), settings and workers.${opened ? ` Showing the plans of ${shortHex(from)}, read-only.` : ''} Imported Bitcoin destinations must be re-confirmed against your wallet before use.`)
    setOtherOwner(from && address && fullHex(address) !== from ? from : undefined)
    setPending(undefined)
    if (opened) navigate(`/watch/${from}`)
  }
  const [otherOwner, setOtherOwner] = useState<string>()
  return (
    <Modal title="Backup of this browser's bookkeeping" subtitle="Browser storage belongs to this address (origin) only. Moving to another host (for example from GitHub Pages to your own copy) needs Export here and Import there." onClose={onClose}>
      <p className="small">Contains: your Starknet address, relays, custom workers, your Bitcoin wallet's public key or address, and transfer records. Contains no keys and no secrets. Plans and history are not in it: they live on the chain, and importing the file on another device opens them from there.</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void doExport()}>Export JSON</button>
        <button type="button" className="btn" onClick={() => file.current?.click()}>Import JSON</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
      </div>
      <p className="faint">Last export: {last ? formatDateTime(Math.floor(last / 1000)) : 'never'}</p>
      {err && <p className="error-text">{err}</p>}
      {pending && (
        <div className="notice-queued">
          Backup from {pending.exportedAt ? formatDateTime(Math.floor(pending.exportedAt / 1000)) : 'an unknown date'}{pending.origin ? `, made at ${pending.origin}` : ''}: {pending.settings.customWorkers.length} custom worker(s), {pending.sweeps.length} transfer record(s), {pending.btcDestination.length} destination(s){pending.owner ? `, plans of ${shortHex(pending.owner)}` : ''}. Merge (keeps both) or replace?
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-small" onClick={() => void apply('merge')}>Merge</button>
            <button type="button" className="btn btn-small" onClick={() => void apply('replace')}>Replace</button>
          </div>
        </div>
      )}
      {msg && <div className="notice-info">{msg}</div>}
      {otherOwner && (
        <div className="notice-info">
          The backup belongs to {shortHex(otherOwner)}, not the wallet connected here.{' '}
          <button type="button" className="btn-link" onClick={() => navigate(`/watch/${otherOwner}`)}>Show its plans (read-only)</button>
        </div>
      )}
      <div className="dialog-actions"><button type="button" className="btn" onClick={onClose}>Close</button></div>
    </Modal>
  )
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { settings, updateSettings } = useApp()
  const [relays, setRelays] = useState(settings.relays.join('\n'))
  const [mempool, setMempool] = useState(settings.mempoolFallback)
  const [appId, setAppId] = useState(loadGardenAppId())
  const checksum = useChecksum(REGISTRY)
  const relayList = relays.split(/\s+/).map((r) => r.trim()).filter(Boolean)
  const relaysOk = relayList.length > 0 && relayList.every((r) => /^wss:\/\/[^\s/]+/.test(r))
  const pkgMatch = REGISTRY && PACKAGE_REGISTRY ? BigInt(REGISTRY) === BigInt(PACKAGE_REGISTRY) : undefined
  const ops = [...new Set(RPC_URLS.map(rpcOperator))]
  return (
    <Modal title="Settings and integrity" onClose={onClose}>
      <div className="subcard">
        <div className="field-label" style={{ marginTop: 0 }}>Integrity (compare with the README)</div>
        <dl className="facts small">
          <div className="fact-row"><dt>Bundle</dt><dd>{BUILD.version} · <span className="mono">{BUILD.commit}</span> · built {BUILD.time.slice(0, 16).replace('T', ' ')} UTC</dd></div>
          <div className="fact-row"><dt>Origin</dt><dd className="mono">{location.origin}{location.origin + '/' !== new URL(BUILD.canonicalUrl).origin + '/' && <div className="faint">not the canonical {BUILD.canonicalUrl} (fine for a local or self-hosted copy)</div>}</dd></div>
          <div className="fact-row"><dt>Chain</dt><dd>{CHAIN_NAME}{IS_MAINNET ? ' (read-only in this build)' : ' (testnet build)'}</dd></div>
          <div className="fact-row"><dt>Registry vs protocol package</dt><dd>
            {pkgMatch === true && <span className="ok-text">matches starknet-worker-protocol</span>}
            {pkgMatch === false && <span className="error-text">DIFFERS from starknet-worker-protocol ({fullHex(PACKAGE_REGISTRY!)})</span>}
            {pkgMatch === undefined && <span className="warn-text">the protocol package has no registry for this chain yet; this testnet build pins it in viewer/.env</span>}
          </dd></div>
          <div className="fact-row"><dt>RPC endpoints (bundled)</dt><dd>{RPC_URLS.map((u) => <div key={u} className="mono small">{u}</div>)}<div className="faint">{ops.length} operator{ops.length === 1 ? '' : 's'}: {ops.join(', ')}</div></dd></div>
        </dl>
        {REGISTRY && <AddressBlock value={REGISTRY} label={`Registry · checksum #${checksum ?? '…'}`} />}
        <p className="faint">The registry, RPC list, tokens and default worker come from this bundle and are never read from browser storage. To verify the bundle: check out commit {BUILD.commit} of {BUILD.repo}, run <span className="mono">npm ci && npm run build</span> in viewer/, and compare the files with what this site serves.</p>
      </div>
      <div className="subcard">
        <div className="field-label" style={{ marginTop: 0 }}>Bitcoin transfer</div>
        <dl className="facts small">
          <div className="fact-row"><dt>Garden</dt><dd className="mono">{SWEEP.api}</dd></div>
          <div className="fact-row"><dt>Transfers send</dt><dd>{SWEEP.symbol} ({SWEEP.sourceAsset}){SWEEP.standIn && <div className="faint">testnet stand-in for strkBTC, pinned in source</div>}</dd></div>
          <div className="fact-row"><dt>Garden HTLC (pinned)</dt><dd className="mono" style={{ wordBreak: 'break-all' }}>{fullHex(SWEEP.htlc)}</dd></div>
          <div className="fact-row"><dt>Refused above</dt><dd>timelock {SWEEP.maxSourceTimelock} Starknet blocks · {SWEEP.sweepCap.toLocaleString('en-US')} sats per transfer · less than {SWEEP.minDestinationBps / 100} % of the amount in BTC</dd></div>
          <div className="fact-row"><dt>Bitcoin bridge</dt><dd>{BTC_BRIDGE ? <span className="mono">{BTC_BRIDGE.npub}</span> : 'none pinned in this build'}</dd></div>
        </dl>
        <label className="radio"><input type="checkbox" checked={mempool} onChange={(e) => setMempool(e.target.checked)} /> Use mempool.space for balance and deposits</label>
        <p className="faint">mempool.space then sees which addresses this page asks about (your whole destination, for an account key). {IS_MAINNET ? 'Off by default.' : 'On by default in testnet builds.'}</p>
        <label className="field-label" htmlFor="st-appid">Garden App ID (optional)</label>
        <input id="st-appid" className="input input-block mono" autoComplete="off" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="only if Garden starts requiring one" />
        <p className="faint">Kept for this browser tab only (gone when the tab closes) and sent only to Garden, from this browser. Get one at portal.garden.finance.</p>
      </div>
      <DeviceKey />
      <label className="field-label" htmlFor="st-relays">Nostr relays for the worker (one per line)</label>
      <textarea id="st-relays" className="input input-block mono" value={relays} onChange={(e) => setRelays(e.target.value)} />
      {!relaysOk && <p className="error-text">Each relay must be a wss:// URL.</p>}
      <p className="faint">Stored in this browser only. Custom RPCs, the registry, the Garden HTLC and the transfer limits are not editable here.</p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn-primary" disabled={!relaysOk} onClick={() => (updateSettings({ ...settings, relays: relayList, mempoolFallback: mempool }), saveGardenAppId(appId), onClose())}>Save</button>
      </div>
    </Modal>
  )
}
