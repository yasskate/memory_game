import { matchFinishedSchema, roomViewSchema } from '@memory-game/game'
import { io as socketIo } from 'socket.io-client'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
// The web's own clients, unchanged, against the real server. They live in another package, so this file imports them
// by path and is left out of the server's `tsc` (they are typed for the browser); vitest runs them as they are.
import { createHttpIdentityApi } from '../../web/src/identity/identityClient'
import { MatchesError, createHttpMatchesApi } from '../../web/src/versus/matchesClient'
import { createVersusSocket } from '../../web/src/versus/socketClient'
import { connectTestDatabase } from './integration/database'
import { API, WEB } from './integration/identityApp'
import { createManualClock, seededRandom, startServer, until, type TestServer } from './integration/socketApp'

// The cross-boundary check of phase 5 (PR 11): the identity, matches and socket clients that the web ships, driven
// through a cookie-aware fetch (what a browser does with `credentials: 'include'`) and a socket that sends the same
// cookie and origin. If a path, a body, a header or a schema of either side drifts, this is where it shows.
//
// What this does NOT prove: the browser itself. The adapter honors `credentials` (it sends and keeps cookies only for
// `include`) and the CORS preflight is checked below with the headers and methods the clients really sent, but real
// browser behaviour (cookies across the web and API domains, CORS, WebSocket through Railway's proxy) is verified by
// hand on staging, with the table "Verificación manual en staging" of the phase 5 plan.

const database = connectTestDatabase()
const servers: TestServer[] = []
const closers: (() => void)[] = []
afterAll(() => database.close())
beforeEach(async () => {
  await database.pool.query('truncate rate_limit_windows')
  await database.pool.query('truncate matches cascade')
  await database.pool.query('truncate "user" cascade')
  await database.pool.query('truncate server_instances cascade')
})
afterEach(async () => {
  closers.splice(0).forEach(close => close())
  await Promise.all(servers.splice(0).map(server => server.close()))
})

/** A browser's view of the API: a cookie jar and `Origin` on writes, answered by the server in process. */
const browser = (server: TestServer) => {
  const jar = new Map<string, string>()
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
  /** What the clients put on the wire, for the preflight test: method, path and header names. */
  const sent: { method: string; path: string; headers: Record<string, string> }[] = []
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const headers: Record<string, string> = {}
    new Headers(init.headers).forEach((value, name) => (headers[name] = value))
    const method = (init.method ?? 'GET') as 'GET' | 'POST' | 'PATCH'
    sent.push({ method, path: url.pathname, headers: { ...headers } })
    // Like a browser, cookies go and come back only when the request asked for `credentials: 'include'`.
    const credentials = init.credentials === 'include'
    if (credentials && jar.size > 0) headers.cookie = cookie()
    // The web and the API are different origins: the browser sends Origin on every request, reads included.
    headers.origin = WEB
    const response = await server.app.inject({ method, url: url.pathname + url.search, headers, ...(init.body !== undefined && { payload: String(init.body) }) })
    // The browser enforces CORS on the real response before the page sees the body or the cookie is kept.
    const allowedOrigin = response.headers['access-control-allow-origin']
    if (allowedOrigin !== WEB || (credentials && response.headers['access-control-allow-credentials'] !== 'true')) {
      throw new TypeError('Failed to fetch (blocked by CORS)')
    }
    for (const line of credentials ? [response.headers['set-cookie']].flat() : []) {
      if (!line) continue
      const [pair = ''] = String(line).split(';')
      const [name = '', ...value] = pair.split('=')
      jar.set(name, value.join('='))
    }
    return new Response(response.body, { status: response.statusCode, headers: { 'content-type': String(response.headers['content-type'] ?? 'application/json') } })
  }
  return { fetch: fetch as typeof globalThis.fetch, cookie, sent }
}

describe('the web clients against the real server', () => {
  it('identity, matches and sockets agree with the server from a new guest to a finished match', async () => {
    const clock = createManualClock()
    const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(5) })
    servers.push(server)
    const [pageA, pageB] = [browser(server), browser(server)]
    const identityA = createHttpIdentityApi({ baseUrl: API, fetch: pageA.fetch })
    const identityB = createHttpIdentityApi({ baseUrl: API, fetch: pageB.fetch })
    const matchesA = createHttpMatchesApi({ baseUrl: API, fetch: pageA.fetch })
    const matchesB = createHttpMatchesApi({ baseUrl: API, fetch: pageB.fetch })

    // Identity: no session, a free nickname, the guest, the same identity read back, a rename.
    expect(await identityA.getSession()).toBeNull()
    expect(await identityA.checkAvailability('Cris')).toBe(true)
    const guestA = await identityA.createGuest('Cris')
    expect(guestA).toEqual({ id: expect.any(String), nickname: 'Cris', isGuest: true })
    expect(await identityA.getSession()).toEqual(guestA)
    expect(await identityA.updateNickname('Cristina')).toEqual({ ...guestA, nickname: 'Cristina' })
    const guestB = await identityB.createGuest('Otro')

    // Matches: the switch, a challenge, its preview for somebody with no session, a mapped error.
    expect(await matchesA.getFeatures()).toEqual({ versus: true })
    const challenge = await matchesA.create('easy')
    expect(challenge.url).toBe(`${WEB}/r/${challenge.code}`)
    expect(await createHttpMatchesApi({ baseUrl: API, fetch: browser(server).fetch }).preview(challenge.code)).toMatchObject({ creatorNickname: 'Cristina', status: 'available' })
    await expect(matchesA.preview('abcDEF1234')).rejects.toMatchObject({ kind: 'not-found' })
    await expect(matchesB.release(challenge.code)).rejects.toBeInstanceOf(MatchesError) // B holds no seat yet
    const spare = await matchesA.create('easy')
    await matchesA.cancel(spare.code) // a POST with no body, as the client sends it
    expect((await matchesB.preview(spare.code)).status).toBe('cancelled')

    // Sockets: the web's own factory, with the cookie and origin a browser adds.
    const optionsSeen: Record<string, unknown>[] = []
    const open = (page: ReturnType<typeof browser>, transports?: ('websocket' | 'polling')[]) => {
      const socket = createVersusSocket({
        baseUrl: server.url,
        io: (url, options) => {
          optionsSeen.push(options)
          // A browser sends its cookies only when the socket asks for credentials; Node needs them put in by hand.
          const cookie = options.withCredentials === true ? page.cookie() : ''
          return socketIo(url, { ...options, reconnection: false, ...(transports && { transports }), extraHeaders: { ...(cookie && { cookie }), origin: WEB } }) as never
        },
      })
      const states: unknown[] = []
      const finished: unknown[] = []
      socket.on('room:state', (view: unknown) => states.push(view))
      socket.on('match:finished', (payload: unknown) => finished.push(payload))
      socket.connect()
      closers.push(() => socket.disconnect())
      return { socket, states, finished }
    }
    const [a, b] = [open(pageA), open(pageB)]
    // What the web asks of the transport: credentials, websocket first with polling behind it, no automatic connect.
    for (const options of optionsSeen) expect(options).toMatchObject({ withCredentials: true, transports: ['websocket', 'polling'], tryAllTransports: true, autoConnect: false })
    await until('both connected', () => a.socket.connected && b.socket.connected)
    const ask = <T,>(client: ReturnType<typeof open>, event: string, payload: unknown) =>
      new Promise<T>((resolve, reject) => client.socket.volatile.timeout(3000).emit(event, payload, (error, result) => (error ? reject(error) : resolve(result as T))))
    expect(await ask(a, 'room:join', { code: challenge.code })).toEqual({ ok: true, seat: 0 })
    expect(await ask(b, 'room:join', { code: challenge.code })).toEqual({ ok: true, seat: 1 })
    const last = (client: ReturnType<typeof open>) => roomViewSchema.parse(client.states.at(-1))
    await until('playing', () => client(a)?.phase === 'playing')
    function client(c: typeof a) {
      return c.states.length > 0 ? last(c) : undefined
    }
    // Every state the server sent is exactly what the web's schema reads: nothing extra gets past it.
    for (const c of [a, b]) for (const state of c.states) expect(roomViewSchema.parse(state)).toEqual(state)
    const turn = last(a).turn
    const mover = turn === 0 ? a : b
    expect(await ask(mover, 'card:flip', { matchId: challenge.matchId, cardIndex: 0 })).toEqual({ ok: true })
    const other = turn === 0 ? b : a
    expect(await ask(other, 'room:leave', { matchId: challenge.matchId })).toEqual({ ok: true })
    await until('finished', () => a.finished.length === 1 && b.finished.length === 1)
    for (const c of [a, b]) expect(matchFinishedSchema.parse(c.finished[0])).toEqual(c.finished[0])
    expect(guestB.nickname).toBe('Otro')

    // The browser asks first: a preflight with exactly the methods and headers the clients above sent.
    const SAFELISTED = new Set(['accept', 'accept-language', 'content-language'])
    const wire = [...pageA.sent, ...pageB.sent]
    expect(wire.length).toBeGreaterThan(8)
    const combos = new Map<string, { method: string; path: string; names: string[] }>()
    for (const request of wire) {
      // `Content-Type: application/json` is not safelisted, so it is listed too; the forbidden ones (cookie, origin) never are.
      const names = Object.keys(request.headers).filter(name => !SAFELISTED.has(name) && name !== 'cookie' && name !== 'origin').sort()
      combos.set(`${request.method} ${names.join(',')}`, { method: request.method, path: request.path, names })
    }
    expect([...combos.values()].some(combo => combo.names.includes('x-protocol-version'))).toBe(true)
    for (const combo of combos.values()) {
      const preflight = (origin: string) =>
        server.app.inject({
          method: 'OPTIONS',
          url: combo.path,
          headers: { origin, 'access-control-request-method': combo.method, ...(combo.names.length > 0 && { 'access-control-request-headers': combo.names.join(', ') }) },
        })
      const allowed = await preflight(WEB)
      expect([combo.method, allowed.statusCode]).toEqual([combo.method, 204])
      expect(allowed.headers['access-control-allow-origin']).toBe(WEB)
      expect(allowed.headers['access-control-allow-credentials']).toBe('true')
      const methods = String(allowed.headers['access-control-allow-methods']).split(',').map(value => value.trim().toUpperCase())
      expect(methods).toContain(combo.method)
      const headersAllowed = String(allowed.headers['access-control-allow-headers']).split(',').map(value => value.trim().toLowerCase())
      for (const name of combo.names) expect(headersAllowed).toContain(name)
      const foreign = await preflight('https://evil.test')
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined()
      expect(foreign.headers['access-control-allow-credentials']).toBeUndefined()
    }
    // The polling fallback of Socket.IO is answered by its own CORS settings.
    const polling = await fetch(`${server.url}/socket.io/?EIO=4&transport=polling`, { method: 'OPTIONS', headers: { origin: WEB, 'access-control-request-method': 'GET' } })
    expect(polling.headers.get('access-control-allow-origin')).toBe(WEB)
    expect(polling.headers.get('access-control-allow-credentials')).toBe('true')
    const pollingForeign = await fetch(`${server.url}/socket.io/?EIO=4&transport=polling`, { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET' } })
    expect(pollingForeign.headers.get('access-control-allow-origin')).not.toBe('https://evil.test')
    expect((await database.pool.query('select status, forfeit_cause from matches where id = $1', [challenge.matchId])).rows[0]).toEqual({ status: 'finished', forfeit_cause: 'leave' })
  })

  it('the web socket client falls back to polling when the WebSocket cannot be used, with its own settings', async () => {
    const server = await startServer(database, {})
    servers.push(server)
    // The proxy in front refuses the WebSocket: the server stops offering it, so the upgrade request is rejected.
    ;(server.realtime.io.engine as unknown as { opts: { transports: string[] } }).opts.transports = ['polling']
    const page = browser(server)
    await createHttpIdentityApi({ baseUrl: API, fetch: page.fetch }).createGuest('Poll')
    const seen: Record<string, unknown>[] = []
    // The client's options are the web's own (websocket first, polling behind it, `tryAllTransports`): only the headers a browser adds are put in.
    const socket = createVersusSocket({
      baseUrl: server.url,
      io: (url, options) => {
        seen.push(options)
        return socketIo(url, { ...options, reconnection: false, extraHeaders: { cookie: options.withCredentials === true ? page.cookie() : '', origin: WEB } }) as never
      },
    })
    closers.push(() => socket.disconnect())
    socket.connect()
    await until('connected', () => socket.connected, 8000)
    expect(seen[0]).toMatchObject({ transports: ['websocket', 'polling'], tryAllTransports: true, withCredentials: true })
    expect((socket as unknown as { io: { engine: { transport: { name: string } } } }).io.engine.transport.name).toBe('polling')
    expect(await new Promise(resolve => socket.volatile.timeout(3000).emit('room:join', { code: 'abcDEF1234' }, (error, result) => resolve(error ? 'timeout' : result)))).toEqual({ ok: false, error: 'not-found' })
  })
})
