import { useEffect, useRef, useState } from 'react'
import { useApp } from '../app/AppContext'
import { BTC_BRIDGE, BUILD, CHAIN_NAME, IS_MAINNET, PACKAGE_REGISTRY, REGISTRY, RPC_URLS, rpcOperator, SWEEP } from '../lib/config'
import { exportBackup, importBackup, loadGardenAppId, loadLastExport, loadSettings, parseBackup, saveGardenAppId, type Backup } from '../lib/storage'
import { errorText, formatDateTime, fullHex } from '../lib/units'
import { deviceNpub, regenerateDeviceKey } from '../lib/worker'
import { AddressBlock, CopyButton, ExternalLink, Modal, TwoPressButton } from './kit'
import { useChecksum } from './WalletSection'

export function Footer({ settingsOpen, setSettingsOpen }: { settingsOpen: boolean; setSettingsOpen: (v: boolean) => void }) {
  const [npub, setNpub] = useState<string>()
  const [backupOpen, setBackupOpen] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const { settings } = useApp()
  useEffect(() => {
    void deviceNpub().then(setNpub)
  }, [])
  return (
    <footer className="footer">
      <div className="card">
        <div className="row-between">
          <span>This browser's key <button type="button" className="btn-link mono" onClick={() => setShowKey(!showKey)}>{npub ? (showKey ? npub : `${npub.slice(0, 10)}…${npub.slice(-4)}`) : '…'}</button></span>
          {npub && <CopyButton text={npub} />}
        </div>
        <p className="faint" style={{ margin: '4px 0' }}>
          Used only to talk to workers over Nostr relays. It grants nothing: it cannot move funds, change plans, or sign for your wallet. Regenerating it only means private workers must approve this browser again.
          {settings.customWorkers.length > 0 && ' You have custom workers; if one is private, request access again after regenerating.'}
        </p>
        <div className="row">
          <TwoPressButton className="btn btn-small" label="Regenerate key" confirmLabel="Confirm: new key" onConfirm={() => void regenerateDeviceKey().then(setNpub)} />
          <button type="button" className="btn btn-small" onClick={() => setBackupOpen(true)}>Backup</button>
          <button type="button" className="btn btn-small" onClick={() => setSettingsOpen(true)}>Settings and integrity</button>
        </div>
        <p className="faint" style={{ marginBottom: 0 }}>
          Build {BUILD.version} · <span className="mono">{BUILD.commit}</span> · {CHAIN_NAME} · <ExternalLink href={BUILD.repo}>Source</ExternalLink> · canonical address <span className="mono">{BUILD.canonicalUrl}</span>
        </p>
      </div>
      {backupOpen && <BackupDialog onClose={() => setBackupOpen(false)} />}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </footer>
  )
}

function BackupDialog({ onClose }: { onClose: () => void }) {
  const { updateSettings } = useApp()
  const [last, setLast] = useState(loadLastExport())
  const [pending, setPending] = useState<Backup>()
  const [msg, setMsg] = useState<string>()
  const [err, setErr] = useState<string>()
  const file = useRef<HTMLInputElement>(null)

  async function doExport() {
    const b = await exportBackup(location.origin)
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
    setMsg(`Imported (${mode}): ${r.newSweeps} sweep record(s) new to this browser, ${r.destinations} Bitcoin destination(s), settings and workers. Imported Bitcoin destinations must be re-confirmed against your wallet before use.`)
    setPending(undefined)
  }
  return (
    <Modal title="Backup of this browser's bookkeeping" subtitle="Browser storage belongs to this address (origin) only. Moving to another host (for example from GitHub Pages to your own copy) needs Export here and Import there." onClose={onClose}>
      <p className="small">Contains: relays, custom workers, Bitcoin destination(s) and sweep records (section (c), Phase 5). Contains no keys and no secrets. Plans and history are not in it: they live on the chain.</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void doExport()}>Export JSON</button>
        <button type="button" className="btn" onClick={() => file.current?.click()}>Import JSON</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
      </div>
      <p className="faint">Last export: {last ? formatDateTime(Math.floor(last / 1000)) : 'never'}</p>
      {err && <p className="error-text">{err}</p>}
      {pending && (
        <div className="notice-queued">
          Backup from {pending.exportedAt ? formatDateTime(Math.floor(pending.exportedAt / 1000)) : 'an unknown date'}{pending.origin ? `, made at ${pending.origin}` : ''}: {pending.settings.customWorkers.length} custom worker(s), {pending.sweeps.length} sweep record(s), {pending.btcDestination.length} destination(s). Merge (keeps both) or replace?
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-small" onClick={() => void apply('merge')}>Merge</button>
            <button type="button" className="btn btn-small" onClick={() => void apply('replace')}>Replace</button>
          </div>
        </div>
      )}
      {msg && <div className="notice-info">{msg}</div>}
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
        <div className="field-label" style={{ marginTop: 0 }}>Bitcoin sweep (section c)</div>
        <dl className="facts small">
          <div className="fact-row"><dt>Garden</dt><dd className="mono">{SWEEP.api}</dd></div>
          <div className="fact-row"><dt>Sweeps send</dt><dd>{SWEEP.symbol} ({SWEEP.sourceAsset}){SWEEP.standIn && <div className="faint">testnet stand-in for strkBTC, pinned in source</div>}</dd></div>
          <div className="fact-row"><dt>Garden HTLC (pinned)</dt><dd className="mono" style={{ wordBreak: 'break-all' }}>{fullHex(SWEEP.htlc)}</dd></div>
          <div className="fact-row"><dt>Refused above</dt><dd>timelock {SWEEP.maxSourceTimelock} Starknet blocks · {SWEEP.sweepCap.toLocaleString('en-US')} sats per sweep · less than {SWEEP.minDestinationBps / 100} % of the amount in BTC</dd></div>
          <div className="fact-row"><dt>Bitcoin bridge</dt><dd>{BTC_BRIDGE ? <span className="mono">{BTC_BRIDGE.npub}</span> : 'none pinned in this build'}</dd></div>
        </dl>
        <label className="radio"><input type="checkbox" checked={mempool} onChange={(e) => setMempool(e.target.checked)} /> Use mempool.space for balance and deposits</label>
        <p className="faint">mempool.space then sees which addresses this page asks about (your whole destination, for an account key). {IS_MAINNET ? 'Off by default.' : 'On by default in testnet builds.'}</p>
        <label className="field-label" htmlFor="st-appid">Garden App ID (optional)</label>
        <input id="st-appid" className="input input-block mono" autoComplete="off" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="only if Garden starts requiring one" />
        <p className="faint">Kept for this browser tab only (gone when the tab closes) and sent only to Garden, from this browser. Get one at portal.garden.finance.</p>
      </div>
      <label className="field-label" htmlFor="st-relays">Nostr relays for the worker (one per line)</label>
      <textarea id="st-relays" className="input input-block mono" value={relays} onChange={(e) => setRelays(e.target.value)} />
      {!relaysOk && <p className="error-text">Each relay must be a wss:// URL.</p>}
      <p className="faint">Stored in this browser only. Custom RPCs, the registry, the Garden HTLC and the sweep limits are not editable here.</p>
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn-primary" disabled={!relaysOk} onClick={() => (updateSettings({ ...settings, relays: relayList, mempoolFallback: mempool }), saveGardenAppId(appId), onClose())}>Save</button>
      </div>
    </Modal>
  )
}
