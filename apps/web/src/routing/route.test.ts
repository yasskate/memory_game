import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import vercelConfig from '../../vercel.json'
import { parseRoute, pathOf, useRoute } from './route'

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

describe('the create route from history', () => {
  const restore = (state: unknown) => {
    window.history.replaceState(state, '', '/')
    return renderHook(() => useRoute()).result.current.route
  }

  it('keeps a valid difficulty', () => {
    expect(restore({ route: { name: 'create', difficulty: 'hard' } })).toEqual({ name: 'create', difficulty: 'hard' })
  })

  it.each([[undefined], ['nightmare'], [3], [null]])('drops an invalid difficulty (%s): the solo one applies', difficulty => {
    expect(restore({ route: { name: 'create', difficulty } })).toEqual({ name: 'create' })
  })
})
