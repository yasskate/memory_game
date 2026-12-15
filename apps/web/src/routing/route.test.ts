import { describe, expect, it } from 'vitest'
import vercelConfig from '../../vercel.json'
import { parseRoute, pathOf } from './route'

describe('routes', () => {
  it('maps /r/:code to a challenge and anything else to the home', () => {
    expect(parseRoute('/r/aB3dE6gH9k')).toEqual({ name: 'challenge', code: 'aB3dE6gH9k' })
    expect(parseRoute('/r/aB3dE6gH9k/')).toEqual({ name: 'challenge', code: 'aB3dE6gH9k' })
    expect(parseRoute('/')).toEqual({ name: 'home' })
    expect(parseRoute('/r/short')).toEqual({ name: 'home' })
    expect(parseRoute('/other')).toEqual({ name: 'home' })
  })

  it('builds the path of a route; only a challenge has its own URL', () => {
    expect(pathOf({ name: 'challenge', code: 'aB3dE6gH9k' })).toBe('/r/aB3dE6gH9k')
    expect(pathOf({ name: 'solo' })).toBe('/')
  })
})

describe('vercel.json', () => {
  it('rewrites /r/:code to the SPA entry and nothing that is a file', () => {
    expect(vercelConfig.rewrites).toEqual([{ source: '/r/:code([0-9A-Za-z]{10})', destination: '/index.html' }])
  })
})
