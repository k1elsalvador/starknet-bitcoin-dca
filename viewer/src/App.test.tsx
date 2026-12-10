// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { matchRoutes } from 'react-router-dom'
import { routes } from './App'

/** Hash-router deep links (ARCHITECTURE.md §6.1): `#/` and `#/plan/<id>`; unknown paths redirect home. */
describe('hash routes', () => {
  it('#/plan/7 opens the page with plan 7 selected', () => {
    const m = matchRoutes(routes, '/plan/7')
    expect(m?.[0].route.path).toBe('/plan/:id')
    expect(m?.[0].params.id).toBe('7')
  })
  it('#/ is home and anything else falls through to the redirect', () => {
    expect(matchRoutes(routes, '/')?.[0].route.path).toBe('/')
    expect(matchRoutes(routes, '/nope/deeper')?.[0].route.path).toBe('*')
  })
})

describe('watch route', () => {
  it('#/watch/0x… opens the read-only view of that address', () => {
    const m = matchRoutes(routes, '/watch/0x014df0c007a84f8b82bdac010caa885f6b7d1f6160f3796787b826f5899ea6f8')
    expect(m?.[0].route.path).toBe('/watch/:addr')
    expect(m?.[0].params.addr).toMatch(/^0x014d/)
  })
})
