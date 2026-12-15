import { describe, expect, it } from 'vitest'
import { DRIP_WORKER, needsDrip } from './drip'

describe('testnet drip', () => {
  it('is pinned to the test worker on this (Sepolia) build', () => {
    expect(DRIP_WORKER?.npub).toMatch(/^npub1/)
  })
  it('asks for any wallet without test USDC (the worker adds STRK only when it is low)', () => {
    expect(needsDrip(undefined)).toBe(false)
    expect(needsDrip({ usdc: 0n, strk: 0n })).toBe(true)
    expect(needsDrip({ usdc: 0n, strk: 3n * 10n ** 18n })).toBe(true)
    expect(needsDrip({ usdc: 1n, strk: 0n })).toBe(false)
  })
})

describe('default worker on the Sepolia build', () => {
  it('lists the K1 test worker first, once, even if the user also follows it', async () => {
    const { workerList } = await import('./worker')
    const { DEFAULT_SETTINGS } = await import('./storage')
    const npub = DRIP_WORKER!.npub
    const list = workerList({ ...DEFAULT_SETTINGS, customWorkers: [{ npub, relays: [], label: 'Mine', executorAddress: null }] })
    expect(list.map((w) => w.npub)).toEqual([npub])
    expect(list[0].pinned).toBe(true)
    expect(list[0].executorAddress).toMatch(/^0x0*c67fb/)
  })
})
