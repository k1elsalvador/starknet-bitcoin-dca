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
