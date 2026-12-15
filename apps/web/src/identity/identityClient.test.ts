import { PROTOCOL_VERSION } from '@memory-game/game'
import { describe, expect, it, vi } from 'vitest'
import { IdentityError, createHttpIdentityApi } from './identityClient'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const identity = { id: 'u1', nickname: 'ZorroVeloz42', isGuest: true }

const setup = (response: Response | Error) => {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response
    return response
  })
  const api = createHttpIdentityApi({ baseUrl: 'https://api.test', fetch: fetchMock })
  return { api, fetchMock }
}

const failure = async (promise: Promise<unknown>) => {
  try {
    await promise
  } catch (error) {
    return error as IdentityError
  }
  throw new Error('expected a rejection')
}

describe('createHttpIdentityApi', () => {
  it('sends credentials and the protocol version on every request', async () => {
    const { api, fetchMock } = setup(json(200, identity))
    await api.getSession()
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(/^https:\/\/api\.test\//)
    expect(init?.credentials).toBe('include')
    expect(new Headers(init?.headers).get('X-Protocol-Version')).toBe(String(PROTOCOL_VERSION))
  })

  it('returns the session identity, or null for no session', async () => {
    expect(await setup(json(200, identity)).api.getSession()).toEqual(identity)
    expect(await setup(json(200, null)).api.getSession()).toBeNull()
    expect(await setup(json(401, { error: 'unauthorized' })).api.getSession()).toBeNull()
  })

  it('creates a guest and updates a nickname with a JSON body', async () => {
    const created = setup(json(200, identity))
    expect(await created.api.createGuest('ZorroVeloz42')).toEqual(identity)
    const [, createInit] = created.fetchMock.mock.calls[0]
    expect(createInit?.method).toBe('POST')
    expect(JSON.parse(String(createInit?.body))).toEqual({ nickname: 'ZorroVeloz42' })

    const updated = setup(json(200, { ...identity, nickname: 'Nuevo99' }))
    expect((await updated.api.updateNickname('Nuevo99')).nickname).toBe('Nuevo99')
    expect(updated.fetchMock.mock.calls[0][1]?.method).toBe('PATCH')
  })

  it('checks availability with an encoded nickname', async () => {
    const { api, fetchMock } = setup(json(200, { available: false }))
    expect(await api.checkAvailability('Ñandú 1')).toBe(false)
    expect(String(fetchMock.mock.calls[0][0])).toContain(encodeURIComponent('Ñandú 1'))
  })

  it.each([
    [400, { error: 'invalid-request' }, 'invalid'],
    [401, { error: 'unauthorized' }, 'unauthorized'],
    [409, { error: 'nickname-taken' }, 'taken'],
    [500, { error: 'boom' }, 'server'],
    [502, 'not json', 'server'],
  ])('maps status %i to %s', async (status, body, kind) => {
    const error = await failure(setup(json(status, body)).api.createGuest('ZorroVeloz42'))
    expect(error).toBeInstanceOf(IdentityError)
    expect(error.kind).toBe(kind)
  })

  it('reports whether an unsupported version is the old or the new client', async () => {
    for (const client of ['old', 'new'] as const) {
      const error = await failure(setup(json(426, { error: 'version-unsupported', client })).api.getSession())
      expect(error.kind).toBe('version-unsupported')
      expect(error.client).toBe(client)
    }
  })

  it('maps a rejected fetch to network and a malformed success body to server', async () => {
    expect((await failure(setup(new TypeError('Failed to fetch')).api.getSession())).kind).toBe('network')
    expect((await failure(setup(json(200, { nope: true })).api.createGuest('ZorroVeloz42'))).kind).toBe('server')
  })

  it('never writes to web storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    await setup(json(200, identity)).api.createGuest('ZorroVeloz42')
    expect(setItem).not.toHaveBeenCalled()
    setItem.mockRestore()
  })
})
