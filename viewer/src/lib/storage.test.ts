// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { exportBackup, getDb, importBackup, loadSettings, parseBackup, saveSettings, saveWalletPrefs, loadWalletPrefs, sanitizeSettings } from './storage'

const NPUB = 'npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m'

beforeEach(async () => {
  localStorage.clear()
  const db = await getDb()
  await db.clear('sweeps')
  await db.clear('btcDestination')
})

describe('namespaced storage (§6.1)', () => {
  it('every localStorage key is prefixed starknet-bitcoin-dca:v1:', () => {
    saveSettings({ relays: ['wss://relay.example'], customWorkers: [], mempoolFallback: false })
    saveWalletPrefs({ lastAddress: '0x1' })
    const keys = Object.keys(localStorage)
    expect(keys.length).toBeGreaterThan(0)
    for (const k of keys) expect(k.startsWith('starknet-bitcoin-dca:v1:')).toBe(true)
  })
  it('tampered values are dropped, not trusted (T22)', () => {
    localStorage.setItem('starknet-bitcoin-dca:v1:settings', JSON.stringify({ relays: ['http://evil', 'wss://ok.example'], customWorkers: [{ npub: 'nope' }, { npub: NPUB, relays: [], label: 'x'.repeat(200), executorAddress: 'drop table' }], mempoolFallback: 'yes', registry: '0xevil' }))
    const s = loadSettings()
    expect(s.relays).toEqual(['wss://ok.example'])
    expect(s.customWorkers).toHaveLength(1)
    expect(s.customWorkers[0].executorAddress).toBeNull()
    expect(s.customWorkers[0].label).toHaveLength(60)
    expect(s.mempoolFallback).toBe(false)
    expect('registry' in s).toBe(false)
    localStorage.setItem('starknet-bitcoin-dca:v1:wallet', JSON.stringify({ lastAddress: '<script>' }))
    expect(loadWalletPrefs().lastAddress).toBeUndefined()
  })
  it('empty relays fall back to the default', () => expect(sanitizeSettings({}).relays).toEqual(['wss://relay.k1.sv']))
})

describe('backup round trip across two origins (Pages -> localhost)', () => {
  it('export on origin A, import on a fresh origin B, merge and replace', async () => {
    saveSettings({ relays: ['wss://relay.k1.sv', 'wss://two.example'], customWorkers: [{ npub: NPUB, relays: [], label: 'Mine', executorAddress: '0x123' }], mempoolFallback: true })
    const db = await getDb()
    await db.put('btcDestination', { id: 'd1', type: 'xpub', value: 'zpub6r...', scriptType: 'p2wpkh', label: 'Cold', addedAt: 1 })
    await db.put('sweeps', { orderId: 'o1', sats: 60_000 })
    const file = JSON.stringify(await exportBackup('https://k1elsalvador.github.io'))

    // "origin B": nothing stored yet
    localStorage.clear()
    await db.clear('sweeps')
    await db.clear('btcDestination')
    expect(loadSettings().customWorkers).toHaveLength(0)

    const b = parseBackup(file)
    expect(b.origin).toBe('https://k1elsalvador.github.io')
    const sum = await importBackup(b, 'merge')
    expect(sum).toEqual({ newSweeps: 1, destinations: 1 })
    const s = loadSettings()
    expect(s.relays).toEqual(['wss://relay.k1.sv', 'wss://two.example'])
    expect(s.customWorkers[0]).toMatchObject({ npub: NPUB, label: 'Mine', executorAddress: '0x123' })
    expect(await db.get('sweeps', 'o1')).toEqual({ orderId: 'o1', sats: 60_000 })
    // N9: an imported destination must be re-confirmed against the user's wallet before use.
    expect((await db.get('btcDestination', 'd1'))?.needsConfirmation).toBe(true)

    // merge again: nothing new
    expect((await importBackup(b, 'merge')).newSweeps).toBe(0)
    // replace
    await db.put('sweeps', { orderId: 'local-only' })
    await importBackup(b, 'replace')
    expect((await db.getAllKeys('sweeps')).map(String)).toEqual(['o1'])
  })
  it('rejects files that are not a backup of this viewer', () => {
    expect(() => parseBackup('nope')).toThrow(/JSON/)
    expect(() => parseBackup('{"app":"other","v":1}')).toThrow(/Not a backup/)
  })
})
