import { PROTOCOL_VERSION } from '@memory-game/game'
import { describe, expect, it, vi } from 'vitest'
import { MatchesError, createHttpMatchesApi } from './matchesClient'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const MATCH_ID = '5f0a4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3c'
const created = { matchId: MATCH_ID, code: 'aB3dE6gH9k', url: 'https://memo.test/r/aB3dE6gH9k', expiresAt: '2026-12-16T10:00:00.000Z' }

const setup = (response: Response | Error) => {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response
    return response
  })
  return { api: createHttpMatchesApi({ baseUrl: 'https://api.test/', fetch: fetchMock }), fetchMock }
}

const failure = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as MatchesError
  }
  throw new Error('expected a rejection')
}

describe('createHttpMatchesApi', () => {
  it('sends credentials and the protocol version, and creates a match', async () => {
    const { api, fetchMock } = setup(json(201, created))
    expect(await api.create('hard')).toEqual(created)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.test/api/matches')
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('include')
    expect(JSON.parse(String(init?.body))).toEqual({ difficulty: 'hard' })
    expect(new Headers(init?.headers).get('X-Protocol-Version')).toBe(String(PROTOCOL_VERSION))
  })

  it('previews, cancels and releases by code', async () => {
    const preview = { difficulty: 'easy', creatorNickname: 'Zorro', status: 'available', expiresAt: created.expiresAt }
    const p = setup(json(200, preview))
    expect(await p.api.preview('aB3dE6gH9k')).toEqual(preview)
    expect(String(p.fetchMock.mock.calls[0][0])).toBe('https://api.test/api/matches/aB3dE6gH9k')
    expect(p.fetchMock.mock.calls[0][1]?.method ?? 'GET').toBe('GET')

    const c = setup(json(200, { status: 'cancelled' }))
    await c.api.cancel('aB3dE6gH9k')
    expect(String(c.fetchMock.mock.calls[0][0])).toBe('https://api.test/api/matches/aB3dE6gH9k/cancel')
    expect(c.fetchMock.mock.calls[0][1]?.method).toBe('POST')

    const r = setup(json(200, { released: true }))
    await r.api.release('aB3dE6gH9k')
    expect(String(r.fetchMock.mock.calls[0][0])).toBe('https://api.test/api/matches/aB3dE6gH9k/release')
  })

  it('rejects a malformed code without calling the network', async () => {
    const { api, fetchMock } = setup(json(200, {}))
    expect((await failure(api.preview('bad/code'))).kind).toBe('invalid')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('parses the features response', async () => {
    const { api, fetchMock } = setup(json(200, { versus: true }))
    expect(await api.getFeatures()).toEqual({ versus: true })
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.test/api/features')
    expect(await setup(json(200, { versus: false })).api.getFeatures()).toEqual({ versus: false })
    expect((await failure(setup(json(200, { versus: 'yes' })).api.getFeatures())).kind).toBe('server')
  })

  it('maps typed errors, keeping the limit that applied', async () => {
    const quota = { kind: 'open-challenges', max: 3 }
    const e1 = await failure(setup(json(409, { error: 'quota-exceeded', limit: quota })).api.create('easy'))
    expect(e1.kind).toBe('quota-exceeded')
    expect(e1.limit).toEqual(quota)

    const rate = { kind: 'create-challenge', max: 10, windowSeconds: 3600 }
    const e2 = await failure(setup(json(429, { error: 'rate-limited', limit: rate, retryAfterSeconds: 42 })).api.create('easy'))
    expect(e2.kind).toBe('rate-limited')
    expect(e2.limit).toEqual(rate)
    expect(e2.retryAfterSeconds).toBe(42)

    expect((await failure(setup(json(401, { error: 'unauthorized' })).api.create('easy'))).kind).toBe('unauthorized')
    for (const error of ['not-found', 'expired', 'cancelled', 'full'] as const) {
      expect((await failure(setup(json(404, { error })).api.preview('aB3dE6gH9k'))).kind).toBe(error)
    }
  })

  it('tells an old web from a new web on 426', async () => {
    const old = await failure(setup(json(426, { error: 'version-unsupported', client: 'old' })).api.getFeatures())
    expect(old.kind).toBe('version-unsupported')
    expect(old.client).toBe('old')
    expect((await failure(setup(json(426, { error: 'version-unsupported', client: 'new' })).api.getFeatures())).client).toBe('new')
  })

  it('reports network failures and unreadable bodies', async () => {
    expect((await failure(setup(new TypeError('offline')).api.getFeatures())).kind).toBe('network')
    expect((await failure(setup(new Response('<html>', { status: 502 })).api.getFeatures())).kind).toBe('server')
  })

  it('aborts a request that takes too long as a network failure', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }))
      const api = createHttpMatchesApi({ baseUrl: 'https://api.test', fetch: fetchMock, timeoutMs: 1000 })
      const pending = failure(api.getFeatures())
      await vi.advanceTimersByTimeAsync(1000)
      expect((await pending).kind).toBe('network')
    } finally {
      vi.useRealTimers()
    }
  })
})
