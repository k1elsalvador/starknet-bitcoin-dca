/**
 * Browser storage (ARCHITECTURE.md §6.2). Every key is prefixed `starknet-bitcoin-dca:v1:` and the
 * IndexedDB database is `starknet-bitcoin-dca`. Storage holds conveniences and bookkeeping only:
 * the registry, RPC list, tokens and the default worker are bundle-pinned (config.ts) and are never
 * read from here (H5, T22).
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { DB_NAME, NS } from './config'
import { DEFAULT_RELAYS } from './relays'

export interface CustomWorker {
  npub: string
  relays: string[]
  label: string
  executorAddress: string | null
}

export interface Settings {
  relays: string[]
  customWorkers: CustomWorker[]
  /** Phase 5: off by default, privacy note in Settings (L8). */
  mempoolFallback: boolean
}

export interface WalletPrefs {
  lastAddress?: string
  walletId?: string
  /** Read-only mode for a pasted owner address (DCA-UX §4.5). */
  viewOnlyOwner?: string
}

export const DEFAULT_SETTINGS: Settings = { relays: [...DEFAULT_RELAYS], customWorkers: [], mempoolFallback: false }

const K = { settings: `${NS}settings`, wallet: `${NS}wallet`, lastExport: `${NS}lastExport` } as const

const WSS = /^wss:\/\/[^\s/]+(\/[^\s]*)?$/
const NPUB = /^npub1[02-9ac-hj-np-z]{58}$/
const HEX_ADDR = /^0x[0-9a-fA-F]{1,64}$/

/** Keeps only well-formed values (storage may have been edited by anyone on this origin, T22). */
export function sanitizeSettings(x: unknown): Settings {
  const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>
  const relays = Array.isArray(o.relays) ? o.relays.filter((r): r is string => typeof r === 'string' && WSS.test(r)).slice(0, 10) : []
  const customWorkers = Array.isArray(o.customWorkers)
    ? o.customWorkers.flatMap((w): CustomWorker[] => {
        if (typeof w !== 'object' || w === null) return []
        const { npub, relays: wr, label, executorAddress } = w as Record<string, unknown>
        if (typeof npub !== 'string' || !NPUB.test(npub)) return []
        return [{
          npub,
          relays: Array.isArray(wr) ? wr.filter((r): r is string => typeof r === 'string' && WSS.test(r)).slice(0, 10) : [],
          label: typeof label === 'string' ? label.slice(0, 60) : 'Custom worker',
          executorAddress: typeof executorAddress === 'string' && HEX_ADDR.test(executorAddress) ? executorAddress : null,
        }]
      }).slice(0, 8)
    : []
  return { relays: relays.length ? relays : [...DEFAULT_RELAYS], customWorkers, mempoolFallback: o.mempoolFallback === true }
}

function readJson(key: string): unknown {
  try {
    const s = localStorage.getItem(key)
    return s === null ? undefined : JSON.parse(s)
  } catch {
    return undefined
  }
}
function writeJson(key: string, v: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(v))
    return true
  } catch {
    return false
  }
}

export const loadSettings = (): Settings => sanitizeSettings(readJson(K.settings))
export const saveSettings = (s: Settings): boolean => writeJson(K.settings, sanitizeSettings(s))

export function loadWalletPrefs(): WalletPrefs {
  const o = readJson(K.wallet) as Record<string, unknown> | undefined
  if (!o || typeof o !== 'object') return {}
  const pick = (k: string) => (typeof o[k] === 'string' && HEX_ADDR.test(o[k] as string) ? (o[k] as string) : undefined)
  return { lastAddress: pick('lastAddress'), viewOnlyOwner: pick('viewOnlyOwner'), walletId: typeof o.walletId === 'string' ? o.walletId.slice(0, 40) : undefined }
}
export const saveWalletPrefs = (p: WalletPrefs): boolean => writeJson(K.wallet, p)

export const loadLastExport = (): number | undefined => {
  const v = readJson(K.lastExport)
  return typeof v === 'number' ? v : undefined
}

// ------------------------------------------------------------------ IndexedDB

export interface BtcDestinationRecord {
  id: string
  type: 'xpub' | 'address'
  value: string
  scriptType: 'p2wpkh' | 'p2tr'
  label: string
  fingerprint?: string
  addedAt: number
  /** Set on import: the index-0 confirmation must be re-run before use (N9, Phase 5). */
  needsConfirmation?: boolean
}

export interface SweepRecord {
  orderId: string
  [k: string]: unknown
}

interface AppDB extends DBSchema {
  plans: { key: string; value: { key: string; owner: string; data: unknown; at: number } }
  receipts: { key: string; value: { key: string; state: string; reason: string; at: number } }
  btcDestination: { key: string; value: BtcDestinationRecord }
  sweeps: { key: string; value: SweepRecord }
  meta: { key: string; value: unknown }
}

let dbPromise: Promise<IDBPDatabase<AppDB>> | undefined
export function getDb(): Promise<IDBPDatabase<AppDB>> {
  dbPromise ??= openDB<AppDB>(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore('plans', { keyPath: 'key' })
      db.createObjectStore('receipts', { keyPath: 'key' })
      db.createObjectStore('btcDestination', { keyPath: 'id' })
      db.createObjectStore('sweeps', { keyPath: 'orderId' })
      db.createObjectStore('meta')
    },
  })
  return dbPromise
}

/** True when IndexedDB works in this browser (private windows may block it). */
export async function storageAvailable(): Promise<boolean> {
  try {
    const db = await getDb()
    await db.put('meta', Date.now(), 'probe')
    return true
  } catch {
    return false
  }
}

export async function loadNostrKeyHex(): Promise<string | undefined> {
  const v = await (await getDb()).get('meta', 'nostrKey')
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : undefined
}
export async function saveNostrKeyHex(hex: string): Promise<void> {
  await (await getDb()).put('meta', hex, 'nostrKey')
}

// ------------------------------------------------------------------ backup (export / import, required when moving hosts, §6.1)

export interface Backup {
  app: 'starknet-bitcoin-dca'
  v: 1
  exportedAt: number
  origin: string
  settings: Settings
  btcDestination: BtcDestinationRecord[]
  sweeps: SweepRecord[]
}

export async function exportBackup(origin: string): Promise<Backup> {
  const db = await getDb()
  const b: Backup = {
    app: 'starknet-bitcoin-dca',
    v: 1,
    exportedAt: Date.now(),
    origin,
    settings: loadSettings(),
    btcDestination: await db.getAll('btcDestination'),
    sweeps: await db.getAll('sweeps'),
  }
  writeJson(K.lastExport, b.exportedAt)
  return b
}

/** Parses and validates a backup file. Throws with a readable message on anything unexpected. */
export function parseBackup(text: string): Backup {
  let x: unknown
  try {
    x = JSON.parse(text)
  } catch {
    throw new Error('Not a JSON file.')
  }
  const o = x as Record<string, unknown>
  if (!o || o.app !== 'starknet-bitcoin-dca' || o.v !== 1) throw new Error('Not a backup from this viewer (expected app "starknet-bitcoin-dca", v 1).')
  const dests = Array.isArray(o.btcDestination) ? o.btcDestination : []
  const btcDestination: BtcDestinationRecord[] = dests.flatMap((d): BtcDestinationRecord[] => {
    const r = d as Record<string, unknown>
    if (typeof r?.id !== 'string' || (r.type !== 'xpub' && r.type !== 'address') || typeof r.value !== 'string' || r.value.length > 200) return []
    if (r.scriptType !== 'p2wpkh' && r.scriptType !== 'p2tr') return []
    return [{ id: r.id.slice(0, 80), type: r.type, value: r.value, scriptType: r.scriptType, label: typeof r.label === 'string' ? r.label.slice(0, 60) : '', addedAt: typeof r.addedAt === 'number' ? r.addedAt : 0, needsConfirmation: true }]
  })
  const sweeps: SweepRecord[] = (Array.isArray(o.sweeps) ? o.sweeps : []).filter((s): s is SweepRecord => typeof (s as SweepRecord)?.orderId === 'string')
  return {
    app: 'starknet-bitcoin-dca',
    v: 1,
    exportedAt: typeof o.exportedAt === 'number' ? o.exportedAt : 0,
    origin: typeof o.origin === 'string' ? o.origin.slice(0, 200) : '',
    settings: sanitizeSettings(o.settings),
    btcDestination,
    sweeps,
  }
}

export interface ImportSummary {
  newSweeps: number
  destinations: number
}

/** `merge` keeps what this browser has and adds the rest; `replace` overwrites. */
export async function importBackup(b: Backup, mode: 'merge' | 'replace'): Promise<ImportSummary> {
  const db = await getDb()
  const known = new Set((await db.getAllKeys('sweeps')).map(String))
  if (mode === 'replace') {
    await db.clear('sweeps')
    await db.clear('btcDestination')
    saveSettings(b.settings)
  } else {
    const cur = loadSettings()
    const relays = [...new Set([...cur.relays, ...b.settings.relays])].slice(0, 10)
    const workers = [...cur.customWorkers]
    for (const w of b.settings.customWorkers) if (!workers.some((x) => x.npub === w.npub)) workers.push(w)
    saveSettings({ relays, customWorkers: workers, mempoolFallback: cur.mempoolFallback })
  }
  for (const s of b.sweeps) if (mode === 'replace' || !known.has(s.orderId)) await db.put('sweeps', s)
  for (const d of b.btcDestination) await db.put('btcDestination', d)
  return { newSweeps: b.sweeps.filter((s) => !known.has(s.orderId)).length, destinations: b.btcDestination.length }
}
