import { afterEach, describe, expect, it, vi } from 'vitest'
import { braavosDappLink, isPhone } from './wallet'

const nav = (userAgent: string, extra: Record<string, unknown> = {}) => vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0, ...extra })

describe('isPhone (device, not window width)', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('Android and iPhone browsers are phones', () => {
    nav('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')
    expect(isPhone()).toBe(true)
    nav('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1')
    expect(isPhone()).toBe(true)
  })
  it('iPadOS (desktop UA with touch) counts; a desktop Mac or Windows does not', () => {
    nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15', { maxTouchPoints: 5 })
    expect(isPhone()).toBe(true)
    nav('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15')
    expect(isPhone()).toBe(false)
    nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0')
    expect(isPhone()).toBe(false)
  })
  it('UA client hints win when present', () => {
    nav('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', { userAgentData: { mobile: true } })
    expect(isPhone()).toBe(true)
  })
})

describe('braavosDappLink', () => {
  it('keeps the full page URL, scheme and path (StarknetKit braavosMobile format)', () => {
    expect(braavosDappLink('https://k1elsalvador.github.io/starknet-bitcoin-dca/')).toBe('https://link.braavos.app/dapp/https://k1elsalvador.github.io/starknet-bitcoin-dca/')
  })
})
