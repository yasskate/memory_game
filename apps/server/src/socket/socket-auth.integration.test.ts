import { handshakeErrorSchema } from '@memory-game/game'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { WEB, cookieHeader, writeHeaders } from '../integration/identityApp'
import { closed, connectClient, opened, refusal, until, type TestServer, startServer } from '../integration/socketApp'

const database = connectTestDatabase()
const servers: TestServer[] = []
const sockets: ReturnType<typeof connectClient>[] = []
afterAll(() => database.close())
beforeEach(async () => {
  await database.pool.query('truncate rate_limit_windows')
  await database.pool.query('truncate matches cascade')
  await database.pool.query('truncate "user" cascade')
})
afterEach(async () => {
  sockets.splice(0).forEach(socket => socket.close())
  await Promise.all(servers.splice(0).map(server => server.close()))
})

const boot = async (options: { versusEnabled?: boolean } = {}) => {
  const server = await startServer(database, options)
  servers.push(server)
  return server
}
const guestCookie = async (server: TestServer, nickname = 'Ana') => {
  const response = await server.app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname } })
  expect(response.statusCode).toBe(201)
  return cookieHeader(response)
}
const client = (server: TestServer, options: Parameters<typeof connectClient>[1]) => {
  const socket = connectClient(server, options)
  sockets.push(socket)
  return socket
}
const refused = async (server: TestServer, options: Parameters<typeof connectClient>[1]) =>
  handshakeErrorSchema.parse(await refusal(client(server, options)))

describe('Socket.IO handshake', () => {
  it('accepts a valid session, origin, version and catalog', async () => {
    const server = await boot()
    await opened(client(server, { cookie: await guestCookie(server) }))
  })

  it('also connects over polling, the fallback behind proxies', async () => {
    const server = await boot()
    await opened(client(server, { cookie: await guestCookie(server), transports: ['polling'] }))
  })

  it('refuses a handshake without a session', async () => {
    const server = await boot()
    expect(await refused(server, {})).toEqual({ error: 'unauthorized' })
  })

  it('refuses a tampered session cookie', async () => {
    const server = await boot()
    const cookie = (await guestCookie(server)).replace(/=([^;]{3})/, '=xxx')
    expect(await refused(server, { cookie })).toEqual({ error: 'unauthorized' })
  })

  it('refuses a foreign or missing origin', async () => {
    const server = await boot()
    const cookie = await guestCookie(server)
    expect(await refused(server, { cookie, origin: 'https://evil.test' })).toEqual({ error: 'forbidden-origin' })
    expect(await refused(server, { cookie, origin: null })).toEqual({ error: 'forbidden-origin' })
  })

  it('refuses every handshake as unavailable while the switch is closed', async () => {
    const server = await boot({ versusEnabled: false })
    const cookie = await guestCookie(server)
    expect(await refused(server, { cookie })).toEqual({ error: 'unavailable' })
    expect(await refused(server, {})).toEqual({ error: 'unavailable' })
  })

  it('tells an old client from a new one', async () => {
    const server = await boot()
    const cookie = await guestCookie(server)
    const catalog = [1, 2, 3]
    expect(await refused(server, { cookie, auth: { protocolVersion: 0, cardFaceIds: catalog } })).toEqual({ error: 'version-unsupported', client: 'old' })
    expect(await refused(server, { cookie, auth: {} })).toEqual({ error: 'version-unsupported', client: 'old' })
    expect(await refused(server, { cookie, auth: { protocolVersion: 2, cardFaceIds: catalog } })).toEqual({ error: 'version-unsupported', client: 'new' })
  })

  it('refuses a malformed catalog', async () => {
    const server = await boot()
    const cookie = await guestCookie(server)
    for (const cardFaceIds of ['x', [1, 1], [0], [1.5], Array.from({ length: 300 }, (_, i) => i + 1)]) {
      expect(await refused(server, { cookie, auth: { protocolVersion: 1, cardFaceIds } })).toEqual({ error: 'invalid-request' })
    }
  })

  it('refuses a session revoked in the database', async () => {
    const server = await boot()
    const cookie = await guestCookie(server)
    await database.pool.query('delete from session')
    expect(await refused(server, { cookie })).toEqual({ error: 'unauthorized' })
  })
})

describe('commands', () => {
  it('answers a malformed command with a typed error and changes nothing', async () => {
    const server = await boot()
    const socket = client(server, { cookie: await guestCookie(server) })
    await opened(socket)
    const before = (await database.pool.query('select count(*)::int as n from match_players')).rows[0].n
    for (const payload of [undefined, null, 'x', {}, { code: 'short' }, { code: 'abcdefghi!' }, { code: 7 }, { code: 'abcdefghij', extra: 1 }.code]) {
      expect(await socket.emitWithAck('room:join', payload as never)).toEqual({ ok: false, error: 'invalid' })
    }
    expect(await socket.emitWithAck('room:leave', { matchId: 'nope' } as never)).toEqual({ ok: false, error: 'invalid' })
    expect(await socket.emitWithAck('card:flip', { matchId: 'nope', cardIndex: -1 } as never)).toEqual({ ok: false, error: 'invalid' })
    expect((await database.pool.query('select count(*)::int as n from match_players')).rows[0].n).toBe(before)
  })

  it('ignores a command that carries no acknowledgement', async () => {
    const server = await boot()
    const socket = client(server, { cookie: await guestCookie(server) })
    await opened(socket)
    ;(socket as unknown as { emit: (event: string, payload: unknown) => void }).emit('room:join', { code: 'abcdefghij' })
    expect(await socket.emitWithAck('room:join', { code: 'abcdefghij' })).toEqual({ ok: false, error: 'not-found' })
  })

  it('closes the connection on a message over 16 KB', async () => {
    const server = await boot()
    const socket = client(server, { cookie: await guestCookie(server) })
    await opened(socket)
    const gone = closed(socket)
    socket.emit('room:join', { code: 'x'.repeat(20 * 1024) } as never, () => undefined)
    await gone
    expect(socket.connected).toBe(false)
  })

  it('limits flips per connection and answers with the typed error', async () => {
    const server = await boot()
    const socket = client(server, { cookie: await guestCookie(server) })
    await opened(socket)
    const flip = { matchId: '00000000-0000-4000-8000-000000000000', cardIndex: 0 }
    const acks = await Promise.all(Array.from({ length: 12 }, () => socket.emitWithAck('card:flip', flip)))
    const limited = acks.filter(ack => !ack.ok && ack.error === 'rate-limited')
    expect(limited.length).toBeGreaterThanOrEqual(1)
    expect(acks.filter(ack => !ack.ok && ack.error === 'stale-match').length).toBe(10)
    await until('socket still connected', () => socket.connected)
  })
})
