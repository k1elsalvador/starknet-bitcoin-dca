import { describe, expect, it } from 'vitest'
import { DRIP_MIN_STRK, DRIP_WORKER, needsDrip } from './drip'

describe('testnet drip', () => {
  it('is pinned to the test worker on this (Sepolia) build', () => {
    expect(DRIP_WORKER?.npub).toMatch(/^npub1/)
  })
  it('asks only for a wallet with no test USDC and too little STRK for a first transaction', () => {
    expect(needsDrip(undefined)).toBe(false)
    expect(needsDrip({ usdc: 0n, strk: 0n })).toBe(true)
    expect(needsDrip({ usdc: 0n, strk: DRIP_MIN_STRK - 1n })).toBe(true)
    expect(needsDrip({ usdc: 0n, strk: DRIP_MIN_STRK })).toBe(false)
    expect(needsDrip({ usdc: 1n, strk: 0n })).toBe(false)
  })
})
