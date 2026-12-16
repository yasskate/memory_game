import { createMatchResponseSchema, joinAckSchema } from '@memory-game/game'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import { closed, connectClient, opened, recorder, startServer, until, type TestServer, type TestSocket } from '../integration/socketApp'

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
  sockets.splice(0).forEach(socket => socket.close())
  await Promise.all(servers.splice(0).map(server => server.close()))
})

const boot = async () => {
  const server = await startServer(database)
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
    expect(new Date(row.lease_expires_at).getTime()).toBeGreaterThan(Date.now() + 60_000)

    const visitor = await connect(b, other)
    // Not an owner and the lease is alive: the typed answer the client already retries, and nothing changes.
    expect(await join(visitor.socket, code)).toEqual({ ok: false, error: 'invalid' })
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
    expect(new Date(renewed.lease_expires_at).getTime()).toBeGreaterThan(Date.now() + 60_000)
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
})
