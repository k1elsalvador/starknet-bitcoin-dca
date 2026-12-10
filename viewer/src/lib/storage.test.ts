// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { MEMPOOL } from './config'
import { exportBackup, getDb, importBackup, loadSettings, parseBackup, saveSettings, saveWalletPrefs, loadWalletPrefs, sanitizeSettings, type SweepRecord } from './storage'

const SWEEP: SweepRecord = {
  orderId: 'c5912a8187b8bb63dabf48b4097c99fc691076f85ef117f78dca6d634ef49275', owner: '0x14df0c007a84f8b82bdac010caa885f6b7d1f6160f3796787b826f5899ea6f8', createdAt: 1, sats: '60000',
  destination: 'tb1qqtu09mraljzyj00fv0ff9wndn64ktuy9rqctr3', path: '0/0', destinationAmount: '59820', secretHash: '60159c00c0ffd6f77b3c623ec61952d117f11fbe22887d3cf66946db5b11e440',
  sourceAsset: 'starknet_sepolia:wbtc', htlc: '0x17e710c280d549c3a0d16666c25bb741bfeabee1886a12edc1133ade252035f', token: '0x496bef3ed20371382fbe0ca6a5a64252c5c848f9f1f0cccf8110fc4def912d5', timelock: 43200, status: 'initiated',
}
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
    expect(s.mempoolFallback).toBe(MEMPOOL.defaultOn) // a non-boolean is ignored, the build default applies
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
    await db.put('sweeps', SWEEP)
    await db.put('sweeps', { orderId: 'f'.repeat(64), owner: '0x1', sats: '1e9', status: 'initiated' } as unknown as SweepRecord) // malformed: dropped on export/import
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
    expect(await db.get('sweeps', SWEEP.orderId)).toEqual({ ...SWEEP, imported: true })
    expect(await db.get('sweeps', 'f'.repeat(64))).toBeUndefined()
    // N9: an imported destination must be re-confirmed against the user's wallet before use.
    expect((await db.get('btcDestination', 'd1'))?.needsConfirmation).toBe(true)

    // merge again: nothing new
    expect((await importBackup(b, 'merge')).newSweeps).toBe(0)
    // replace
    await db.put('sweeps', { ...SWEEP, orderId: 'a'.repeat(64) })
    await importBackup(b, 'replace')
    expect((await db.getAllKeys('sweeps')).map(String)).toEqual([SWEEP.orderId])
  })
  it('rejects files that are not a backup of this viewer', () => {
    expect(() => parseBackup('nope')).toThrow(/JSON/)
    expect(() => parseBackup('{"app":"other","v":1}')).toThrow(/Not a backup/)
  })
  it('carries the Starknet address so another device can open the same plans', async () => {
    const owner = '0x25c49e4faf27d9cf944281498e0c1c54027b5b530b596cbfe4c6383419abee9'
    const b = parseBackup(JSON.stringify(await exportBackup('https://k1elsalvador.github.io', owner)))
    expect(b.owner).toBe('0x025c49e4faf27d9cf944281498e0c1c54027b5b530b596cbfe4c6383419abee9')
    // older backups have none; a crafted value is dropped, never trusted
    expect(parseBackup('{"app":"starknet-bitcoin-dca","v":1}').owner).toBeUndefined()
    expect(parseBackup('{"app":"starknet-bitcoin-dca","v":1,"owner":"<img src=x>"}').owner).toBeUndefined()
  })
})
