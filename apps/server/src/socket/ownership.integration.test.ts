import { spawn } from 'node:child_process'
import { createMatchResponseSchema, joinAckSchema } from '@memory-game/game'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import { closed, connectClient, lockHolder, opened, recorder, startServer, until, type TestServer, type TestSocket } from '../integration/socketApp'

// Cross-process ownership of waiting rooms (phase 5, PR 5b): two servers on one database, the lease in
// matches.owner_instance + lease_expires_at, and every race observed through the database.

const database = connectTestDatabase()
const servers: TestServer[] = []
const sockets: TestSocket[] = []
afterAll(() => database.close())
beforeEach(async () => {
  await database.pool.query('truncate rate_limit_windows')
  await database.pool.query('truncate matches cascade')
  await database.pool.query('truncate "user" cascade')
  await database.pool.query('truncate server_instances cascade')
})
afterEach(async () => {
  vi.restoreAllMocks()
  sockets.splice(0).forEach(socket => socket.close())
  await Promise.all(servers.splice(0).map(server => server.close()))
})

const boot = async (options: Parameters<typeof startServer>[1] = {}) => {
  const server = await startServer(database, options)
  servers.push(server)
  return server
}
interface Guest {
  id: string
  cookie: string
}
const guest = async (server: TestServer, nickname: string): Promise<Guest> => {
  const response = await server.app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname } })
  expect(response.statusCode).toBe(201)
  return { id: response.json().id, cookie: cookieHeader(response) }
}
const challenge = async (server: TestServer, who: Guest) => {
  const response = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(who.cookie), payload: { difficulty: 'easy' } })
  return createMatchResponseSchema.parse(response.json())
}
const connect = async (server: TestServer, who: Guest) => {
  const socket = connectClient(server, { cookie: who.cookie })
  sockets.push(socket)
  await opened(socket)
  return { socket, rec: recorder(socket) }
}
const join = async (socket: TestSocket, code: string) => joinAckSchema.parse(await socket.emitWithAck('room:join', { code }))
const matchRow = async (matchId: string) => (await database.pool.query('select * from matches where id = $1', [matchId])).rows[0]
const expireLease = (matchId: string) => database.pool.query(`update matches set lease_expires_at = now() - interval '1 second' where id = $1`, [matchId])
const lastState = (rec: ReturnType<typeof recorder>) => rec.states().at(-1) as unknown as { phase: string; version: number; players: { connected: boolean }[] } | undefined

const setup = async () => {
  const [a, b] = [await boot(), await boot()]
  const [creator, other] = [await guest(a, 'Cris'), await guest(a, 'Otro')]
  const match = await challenge(a, creator)
  return { a, b, creator, other, ...match }
}

describe('waiting-room ownership', () => {
  it('the first join takes the lease; another process is told to retry and seats nobody', async () => {
    const { a, b, creator, other, code, matchId } = await setup()
    const host = await connect(a, creator)
    expect(await join(host.socket, code)).toEqual({ ok: true, seat: 0 })
    const row = await matchRow(matchId)
    expect(row.owner_instance).toBe(a.instanceId)
    expect(new Date(row.lease_expires_at).getTime()).toBeGreaterThan(Date.now() + 30_000)

    const visitor = await connect(b, other)
    // Not an owner and the lease is alive: the typed `moved` answer, and nothing changes.
    const moved = await join(visitor.socket, code)
    expect(moved).toMatchObject({ ok: false, error: 'moved' })
    expect((moved as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0)
    expect((moved as { retryAfterSeconds: number }).retryAfterSeconds).toBeLessThanOrEqual(60)
    expect((await database.pool.query('select count(*)::int as n from match_players where match_id = $1', [matchId])).rows[0].n).toBe(1)
    expect((await matchRow(matchId)).owner_instance).toBe(a.instanceId)
  })

  it('an emptied room releases its lease so any process can take it', async () => {
    const { a, b, creator, other, code, matchId } = await setup()
    const host = await connect(a, creator)
    await join(host.socket, code)
    expect(await host.socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: true })
    expect(await matchRow(matchId)).toMatchObject({ owner_instance: null, lease_expires_at: null })
    const visitor = await connect(b, other)
    expect(await join(visitor.socket, code)).toEqual({ ok: true, seat: 1 })
    expect((await matchRow(matchId)).owner_instance).toBe(b.instanceId)
  })

  it('SIGTERM handover: drain releases the leases, closes the room sockets and the next process serves the room', async () => {
    const { a, b, creator, other, code, matchId } = await setup()
    const host = await connect(a, creator)
    await join(host.socket, code)
    const gone = closed(host.socket)
    await a.realtime.drain()
    await gone
    expect(await matchRow(matchId)).toMatchObject({ owner_instance: null, lease_expires_at: null })
    // A draining process admits nobody.
    const late = await connect(a, other).catch(() => undefined)
    if (late) expect(await join(late.socket, code)).toEqual({ ok: false, error: 'invalid' })

    const [again, visitor] = [await connect(b, creator), await connect(b, other)]
    expect(await join(again.socket, code)).toEqual({ ok: true, seat: 0 })
    expect(await join(visitor.socket, code)).toEqual({ ok: true, seat: 1 })
    expect((await matchRow(matchId)).owner_instance).toBe(b.instanceId)
  })

  it('owner loss and recovery: an expired lease is taken over, the stale process is fenced and cannot publish', async () => {
    const { a, b, creator, other, code, matchId } = await setup()
    const [oldTab, visitor] = [await connect(a, creator), await connect(a, other)]
    await join(oldTab.socket, code)
    await join(visitor.socket, code)
    // A stops heartbeating: its lease runs out while its sockets stay up.
    await expireLease(matchId)

    const newTab = await connect(b, creator)
    expect(await join(newTab.socket, code)).toEqual({ ok: true, seat: 0 })
    expect((await matchRow(matchId)).owner_instance).toBe(b.instanceId)
    // Presence across processes: B has only the creator's new connection; the guest is still on A.
    expect(lastState(newTab.rec)?.players).toMatchObject([{ connected: true }, { connected: false }])

    // The stale owner tries to publish: nothing goes out, the version does not move, its occupants are dropped.
    const before = Number((await matchRow(matchId)).state_version)
    const staleClosed = Promise.all([closed(oldTab.socket), closed(visitor.socket)])
    const statesBefore = oldTab.rec.states().length
    a.roomEvents.emit(code)
    await staleClosed
    expect(oldTab.rec.states()).toHaveLength(statesBefore)
    expect(Number((await matchRow(matchId)).state_version)).toBe(before)

    // The guest reconnects to the new owner and the room is whole again.
    const back = await connect(b, other)
    expect(await join(back.socket, code)).toEqual({ ok: true, seat: 1 })
    expect(lastState(newTab.rec)?.players).toMatchObject([{ connected: true }, { connected: true }])
    expect(await a.realtime.claimStart(matchId)).toEqual({ ok: false, error: 'not-owner' })
    expect(await b.realtime.claimStart(matchId)).toEqual({ ok: true })
  })

  it('the heartbeat renews live leases and drops the rooms whose lease was lost', async () => {
    const { a, b, creator, code, matchId } = await setup()
    const host = await connect(a, creator)
    await join(host.socket, code)
    await database.pool.query(`update matches set lease_expires_at = now() + interval '1 second' where id = $1`, [matchId])
    await database.pool.query(`update server_instances set heartbeat_at = now() - interval '1 hour' where id = $1`, [a.instanceId])
    await a.realtime.heartbeat()
    const renewed = await matchRow(matchId)
    expect(new Date(renewed.lease_expires_at).getTime()).toBeGreaterThan(Date.now() + 30_000)
    expect((await database.pool.query('select heartbeat_at > now() - interval \'1 minute\' as fresh from server_instances where id = $1', [a.instanceId])).rows[0].fresh).toBe(true)

    // B takes the lease over after it expired; A's next heartbeat finds it lost and closes A's sockets.
    await expireLease(matchId)
    const other = await connect(b, creator)
    expect(await join(other.socket, code)).toEqual({ ok: true, seat: 0 })
    const gone = closed(host.socket)
    await a.realtime.heartbeat()
    await gone
  })

  it('an HTTP cancel or release served by another process reaches the owner of the room', async () => {
    const { a, b, creator, other, code, matchId } = await setup()
    const [host, visitor] = [await connect(a, creator), await connect(a, other)]
    await join(host.socket, code)
    await join(visitor.socket, code)
    await until('both seated', () => lastState(host.rec)?.players.length === 2)

    // Release through B: the owner (A) drops the challenger's seat and tells the creator.
    const released = await b.app.inject({ method: 'POST', url: `/api/matches/${code}/release`, headers: writeHeaders(other.cookie), payload: {} })
    expect(released.statusCode).toBe(200)
    await until('the creator sees one player', () => lastState(host.rec)?.players.length === 1)
    expect(await visitor.socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: false, error: 'stale-match' })

    const cancelled = await b.app.inject({ method: 'POST', url: `/api/matches/${code}/cancel`, headers: writeHeaders(creator.cookie), payload: {} })
    expect(cancelled.statusCode).toBe(200)
    await until('a cancelled state', () => lastState(host.rec)?.phase === 'cancelled')
  })

  /** A client that reconnects by itself, as the real one does; `switchTo` points its next connection at another process. */
  const reconnecting = async (server: TestServer, who: Guest) => {
    const socket = connectClient(server, { cookie: who.cookie, reconnect: true })
    sockets.push(socket)
    await opened(socket)
    return { socket, rec: recorder(socket), switchTo: (to: TestServer) => void ((socket.io as unknown as { uri: string }).uri = to.url) }
  }
  const reconnected = (socket: TestSocket) => new Promise<void>(resolve => socket.io.once('reconnect', () => resolve()))

  it('drain closes the transport, so the real client reconnects to the new process and rejoins', async () => {
    const { a, b, creator, code, matchId } = await setup()
    const host = await reconnecting(a, creator)
    await join(host.socket, code)
    host.switchTo(b)
    const back = reconnected(host.socket)
    await a.realtime.drain()
    await back
    expect(await join(host.socket, code)).toEqual({ ok: true, seat: 0 })
    expect((await matchRow(matchId)).owner_instance).toBe(b.instanceId)
  })

  it('a lease-loss eviction also lets the client reconnect to the process that serves the room', async () => {
    const { a, b, creator, code, matchId } = await setup()
    const host = await reconnecting(a, creator)
    await join(host.socket, code)
    await expireLease(matchId)
    const owner = await connect(b, creator)
    await join(owner.socket, code)
    host.switchTo(b)
    const back = reconnected(host.socket)
    await a.realtime.heartbeat()
    await back
    // The room is now served by B, where the reconnected client finds its seat again (replacing the other tab).
    expect(await join(host.socket, code)).toEqual({ ok: true, seat: 0 })
  })

  it('never emits after the local lease deadline, even if the database check passed before a pause', async () => {
    let gate: () => void = () => undefined
    let paused: () => void = () => undefined
    const reached = new Promise<void>(resolve => (paused = resolve))
    // Nothing pauses until the room is set up.
    let used = true
    let skewMs = 0
    const a = await boot({
      clock: () => Date.now() + skewMs,
      hooks: { afterPublishable: () => (used ? Promise.resolve() : ((used = true), new Promise<void>(resolve => { paused(); gate = resolve }))) },
    })
    const b = await boot()
    const creator = await guest(a, 'Cris')
    const { code, matchId } = await challenge(a, creator)
    const host = await connect(a, creator)
    await join(host.socket, code)
    used = false // only the next publication pauses
    const before = host.rec.states().length
    a.roomEvents.emit(code)
    await reached
    // While A is stalled past its own deadline, the lease expires and B takes the room over and publishes.
    skewMs = 61_000
    await expireLease(matchId)
    const owner = await connect(b, creator)
    expect(await join(owner.socket, code)).toEqual({ ok: true, seat: 0 })
    const gone = closed(host.socket)
    gate()
    await gone
    expect(host.rec.states()).toHaveLength(before)
  })

  it('judges its lease deadline on a monotonic clock: a wall clock jumping back cannot let a stale owner emit', async () => {
    let gate: () => void = () => undefined
    let paused: () => void = () => undefined
    const reached = new Promise<void>(resolve => (paused = resolve))
    let used = true
    // The default clock: no injection, so the real choice of clock is what is under test.
    const a = await boot({ hooks: { afterPublishable: () => (used ? Promise.resolve() : ((used = true), new Promise<void>(resolve => { paused(); gate = resolve }))) } })
    const b = await boot()
    const creator = await guest(a, 'Cris')
    const { code, matchId } = await challenge(a, creator)
    const host = await connect(a, creator)
    await join(host.socket, code)
    used = false
    const before = host.rec.states().length
    a.roomEvents.emit(code)
    await reached
    // While A is stalled the lease runs out and B takes over; A's monotonic time moves on, its wall clock goes back an hour.
    const monotonic = performance.now.bind(performance)
    const wall = Date.now.bind(Date)
    vi.spyOn(performance, 'now').mockImplementation(() => monotonic() + 61_000)
    vi.spyOn(Date, 'now').mockImplementation(() => wall() - 3_600_000)
    await expireLease(matchId)
    const owner = await connect(b, creator)
    expect(await join(owner.socket, code)).toEqual({ ok: true, seat: 0 })
    const gone = closed(host.socket)
    gate()
    await gone
    expect(host.rec.states()).toHaveLength(before)
  })

  it('a failed admission leaves no lease behind', async () => {
    const { a, creator, other, code, matchId } = await setup()
    const third = await guest(a, 'Tres')
    const mine = await challenge(a, third)
    // `other` reserves a seat in the first challenge, so joining a second one exceeds the quota.
    const taker = await connect(a, other)
    await join(taker.socket, code)
    await database.pool.query('update matches set owner_instance = null, lease_expires_at = null')
    expect(await join(taker.socket, mine.code)).toMatchObject({ ok: false, error: 'quota-exceeded' })
    expect((await matchRow(mine.matchId)).owner_instance).toBeNull()
    expect(creator.id).toBeDefined()
    expect(matchId).toBeDefined()
  })

  it('a join whose socket went away in flight gives its new lease back', async () => {
    const { a, other, code, matchId } = await setup()
    const visitor = await connect(a, other)
    const holder = await lockHolder(database, 'select 1 from session where user_id = $1 for update', [other.id])
    try {
      const joining = visitor.socket.emitWithAck('room:join', { code }).catch(() => undefined)
      await holder.blockedByHolder()
      const id = visitor.socket.id!
      visitor.socket.close()
      await until('the server saw the socket leave', () => !a.realtime.io.sockets.sockets.has(id))
      await holder.release()
      await joining
      await until('the admission committed', async () => (await database.pool.query('select count(*)::int as n from match_players where match_id = $1', [matchId])).rows[0].n === 2)
      await until('the lease was given back', async () => (await matchRow(matchId)).owner_instance === null)
    } finally {
      await holder.release()
    }
  })

  it('a heartbeat that finds the match terminal tells the occupants instead of evicting them', async () => {
    const { a, creator, other, code, matchId } = await setup()
    const [host, visitor] = [await connect(a, creator), await connect(a, other)]
    await join(host.socket, code)
    await join(visitor.socket, code)
    // The notification was lost: the match is cancelled in the database and nobody told this process.
    await database.pool.query(`update matches set status = 'cancelled', cancel_reason = 'creator-cancelled' where id = $1`, [matchId])
    await a.realtime.heartbeat()
    await until('a cancelled state', () => lastState(host.rec)?.phase === 'cancelled' && lastState(visitor.rec)?.phase === 'cancelled')
    expect(host.socket.connected && visitor.socket.connected).toBe(true)
  })

  it('a leave from a socket of a process that lost the room cannot release the new owner reservation', async () => {
    const { a, b, creator, other, code, matchId } = await setup()
    const [host, guestTab] = [await connect(a, creator), await connect(a, other)]
    await join(host.socket, code)
    await join(guestTab.socket, code)
    await expireLease(matchId)
    const owner = await connect(b, creator)
    await join(owner.socket, code)
    const gone = closed(guestTab.socket)
    expect(await guestTab.socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: false, error: 'stale-match' })
    // The stale socket is then dropped, so its client reconnects to the owner.
    await gone
    expect((await database.pool.query('select count(*)::int as n from match_players where match_id = $1 and seat = 1', [matchId])).rows[0].n).toBe(1)
  })

  it('the heartbeat timer renews leases by itself', async () => {
    const a = await boot({ heartbeatMs: 40 })
    const creator = await guest(a, 'Cris')
    const { code, matchId } = await challenge(a, creator)
    const host = await connect(a, creator)
    await join(host.socket, code)
    await database.pool.query(`update matches set lease_expires_at = now() + interval '2 seconds' where id = $1`, [matchId])
    await until('the timer renewed the lease', async () => new Date((await matchRow(matchId)).lease_expires_at).getTime() > Date.now() + 30_000)
  })

  it('SIGTERM on the real entry point hands the room over: lease released, socket closed, clean exit', async () => {
    const [creator, owner] = [await guest(await boot(), 'Cris'), undefined]
    void owner
    const port = 40000 + Math.floor(Math.random() * 2000)
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: new URL('../..', import.meta.url).pathname,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        BETTER_AUTH_SECRET: 'integration-test-secret-0123456789abcdef',
        BETTER_AUTH_URL: 'https://api.test',
        WEB_ORIGIN: 'https://web.test',
        VERSUS_ENABLED: 'true',
        LOG_LEVEL: 'silent',
      },
      stdio: 'ignore',
    })
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    try {
      const url = `http://127.0.0.1:${port}`
      await until('the server answered', async () => (await fetch(`${url}/health`).then(r => r.ok, () => false)), 15_000)
      const made = await fetch(`${url}/api/guests`, { method: 'POST', headers: writeHeaders(), body: JSON.stringify({ nickname: 'Sig' }) })
      const cookie = (made.headers.getSetCookie() ?? []).map(c => c.split(';')[0]).join('; ')
      const host = { id: ((await made.json()) as { id: string }).id, cookie }
      const matchMade = await fetch(`${url}/api/matches`, { method: 'POST', headers: writeHeaders(cookie), body: JSON.stringify({ difficulty: 'easy' }) })
      const { code, matchId } = createMatchResponseSchema.parse(await matchMade.json())
      const socket = connectClient({ url }, { cookie })
      sockets.push(socket)
      await opened(socket)
      expect(await join(socket, code)).toEqual({ ok: true, seat: 0 })
      expect((await matchRow(matchId)).owner_instance).not.toBeNull()
      const gone = closed(socket)
      child.kill('SIGTERM')
      await gone
      expect(await exited).toBe(0)
      expect(await matchRow(matchId)).toMatchObject({ owner_instance: null, lease_expires_at: null })
      void host
      void creator
    } finally {
      child.kill('SIGKILL')
    }
  }, 40_000)

  it('a renewal that returns after the last occupant left does not recreate the room', async () => {
    let gate: () => void = () => undefined
    let paused: () => void = () => undefined
    const reached = new Promise<void>(resolve => (paused = resolve))
    const a = await boot({ hooks: { afterRenew: () => new Promise<void>(resolve => { paused(); gate = resolve }) } })
    const creator = await guest(a, 'Cris')
    const { code, matchId } = await challenge(a, creator)
    const host = await connect(a, creator)
    await join(host.socket, code)
    expect(a.realtime.roomCodes()).toEqual([code])
    const beating = a.realtime.heartbeat()
    await reached
    expect(await host.socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: true })
    expect(a.realtime.roomCodes()).toEqual([])
    gate()
    await beating
    expect(a.realtime.roomCodes()).toEqual([])
  })
})
