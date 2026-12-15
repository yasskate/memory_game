import { createMatchResponseSchema, joinAckSchema, roomViewSchema } from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import { closed, connectClient, opened, recorder, startServer, until, type TestServer, type TestSocket } from '../integration/socketApp'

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

const boot = async (instanceId?: string) => {
  const server = await startServer(database, instanceId ? { instanceId } : {})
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
  expect(response.statusCode).toBe(201)
  return createMatchResponseSchema.parse(response.json())
}
const connect = async (server: TestServer, who: Guest) => {
  const socket = connectClient(server, { cookie: who.cookie })
  sockets.push(socket)
  await opened(socket)
  return { socket, rec: recorder(socket) }
}
const join = async (socket: TestSocket, code: string) => joinAckSchema.parse(await socket.emitWithAck('room:join', { code }))
const seats = async (code: string) =>
  (await database.pool.query('select p.seat, p.user_id from match_players p join matches m on m.id = p.match_id where m.code = $1 order by p.seat', [code])).rows as { seat: number; user_id: string }[]

describe('room admission', () => {
  it('twoGuestsOneSeat: exactly one of two simultaneous guests reserves seat 1', async () => {
    const server = await boot()
    const [creator, one, two] = [await guest(server, 'Cris'), await guest(server, 'Uno'), await guest(server, 'Dos')]
    const { code } = await challenge(server, creator)
    const [a, b] = [await connect(server, one), await connect(server, two)]
    const acks = await Promise.all([join(a.socket, code), join(b.socket, code)])
    expect(acks.filter(ack => ack.ok)).toHaveLength(1)
    expect(acks.filter(ack => !ack.ok)).toEqual([{ ok: false, error: 'full' }])
    // Seat 0 is the creator's row; the winner holds seat 1 and the loser holds nothing.
    const winner = acks[0]!.ok ? one : two
    expect((await seats(code)).map(row => row.user_id)).toEqual([creator.id, winner.id])
  })

  it('sameIdentityCannotTakeBothSeats: the creator joining their own challenge keeps seat 0', async () => {
    const server = await boot()
    const creator = await guest(server, 'Cris')
    const { code } = await challenge(server, creator)
    const { socket } = await connect(server, creator)
    expect(await join(socket, code)).toEqual({ ok: true, seat: 0 })
    const second = await connect(server, creator)
    expect(await join(second.socket, code)).toEqual({ ok: true, seat: 0 })
    expect(await seats(code)).toHaveLength(1)
  })

  it('a guest who rejoins keeps seat 1 and never takes seat 0', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code } = await challenge(server, creator)
    const first = await connect(server, other)
    expect(await join(first.socket, code)).toEqual({ ok: true, seat: 1 })
    const again = await connect(server, other)
    expect(await join(again.socket, code)).toEqual({ ok: true, seat: 1 })
    expect(await seats(code)).toHaveLength(2)
  })

  it('answers join previews as typed errors: not-found, full, cancelled, expired', async () => {
    const server = await boot()
    const [creator, one, two] = [await guest(server, 'Cris'), await guest(server, 'Uno'), await guest(server, 'Dos')]
    const a = await connect(server, one)
    const b = await connect(server, two)
    expect(await join(b.socket, 'abcdefghij')).toEqual({ ok: false, error: 'not-found' })
    const full = await challenge(server, creator)
    await join(a.socket, full.code)
    expect(await join(b.socket, full.code)).toEqual({ ok: false, error: 'full' })
    const cancelled = await challenge(server, creator)
    await server.app.inject({ method: 'POST', url: `/api/matches/${cancelled.code}/cancel`, headers: writeHeaders(creator.cookie), payload: {} })
    expect(await join(b.socket, cancelled.code)).toEqual({ ok: false, error: 'cancelled' })
    const stale = await challenge(server, creator)
    await database.pool.query(`update matches set expires_at = now() - interval '1 second' where code = $1`, [stale.code])
    expect(await join(b.socket, stale.code)).toEqual({ ok: false, error: 'expired' })
  })

  it('counts the reservation against the quota of one active match', async () => {
    const server = await boot()
    const [creator, other, third] = [await guest(server, 'Cris'), await guest(server, 'Otro'), await guest(server, 'Tres')]
    const first = await challenge(server, creator)
    const second = await challenge(server, third)
    const { socket } = await connect(server, other)
    expect(await join(socket, first.code)).toEqual({ ok: true, seat: 1 })
    expect(await join(socket, second.code)).toEqual({
      ok: false,
      error: 'quota-exceeded',
      limit: { kind: 'active-matches', max: 1 },
    })
    expect((await seats(second.code)).map(row => row.seat)).toEqual([0])
  })

  it('limits joins per IP through Postgres and answers with the typed error', async () => {
    const server = await boot()
    const { socket } = await connect(server, await guest(server, 'Ana'))
    const acks = await Promise.all(Array.from({ length: 32 }, () => join(socket, 'abcdefghij')))
    const limited = acks.filter(ack => !ack.ok && ack.error === 'rate-limited')
    expect(limited.length).toBeGreaterThanOrEqual(1)
    expect(limited[0]).toMatchObject({ limit: { kind: 'room-join', max: 30, windowSeconds: 60 } })
  })

  it('sends each seat its own validated view and never a hidden face', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code } = await challenge(server, creator)
    const host = await connect(server, creator)
    const visitor = await connect(server, other)
    await join(host.socket, code)
    await join(visitor.socket, code)
    await until('the creator sees both players', () => host.rec.states().some(state => state.players.length === 2))
    const mine = roomViewSchema.parse(host.rec.states().at(-1))
    const theirs = roomViewSchema.parse(visitor.rec.states().at(-1))
    expect([mine.you, theirs.you]).toEqual([0, 1])
    expect(mine).toMatchObject({ phase: 'waiting', code, players: [{ nickname: 'Cris', connected: true }, { nickname: 'Otro', connected: true }] })
    for (const rec of [host.rec, visitor.rec]) expect(JSON.stringify(rec.events)).not.toContain('pairId')
  })
})

describe('connections per seat', () => {
  it('replacedConnectionGetsNotice: a new connection of the seat replaces the old one', async () => {
    const server = await boot()
    const creator = await guest(server, 'Cris')
    const { code, matchId } = await challenge(server, creator)
    const old = await connect(server, creator)
    await join(old.socket, code)
    const gone = closed(old.socket)
    const fresh = await connect(server, creator)
    expect(await join(fresh.socket, code)).toEqual({ ok: true, seat: 0 })
    await gone
    expect(old.rec.named('connection:replaced')).toEqual([{ name: 'connection:replaced', payload: { matchId } }])
    expect(fresh.rec.named('connection:replaced')).toEqual([])
    expect(fresh.socket.connected).toBe(true)
  })

  it('rejoinSameConnectionIsIdempotent: answers a fresh room:state without replacing itself', async () => {
    const server = await boot()
    const creator = await guest(server, 'Cris')
    const { code } = await challenge(server, creator)
    const { socket, rec } = await connect(server, creator)
    await join(socket, code)
    await join(socket, code)
    await join(socket, code)
    expect(rec.states()).toHaveLength(3)
    expect(rec.named('connection:replaced')).toEqual([])
    expect(socket.connected).toBe(true)
  })

  it('oldDisconnectDoesNotEvictReplacement: the replaced socket closing leaves the seat connected', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code } = await challenge(server, creator)
    const old = await connect(server, creator)
    await join(old.socket, code)
    const gone = closed(old.socket)
    const fresh = await connect(server, creator)
    await join(fresh.socket, code)
    await gone
    const visitor = await connect(server, other)
    await join(visitor.socket, code)
    expect(visitor.rec.states().at(-1)?.players[0]).toMatchObject({ seat: 0, connected: true })
  })

  it('a real disconnect of the current connection marks the seat absent for the other player', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code } = await challenge(server, creator)
    const host = await connect(server, creator)
    const visitor = await connect(server, other)
    await join(host.socket, code)
    await join(visitor.socket, code)
    host.socket.close()
    await until('the visitor sees the creator absent', () => visitor.rec.states().at(-1)?.players[0]?.connected === false)
  })
})

describe('leaving a waiting room', () => {
  it('releases the challenger reservation so another guest can take the seat', async () => {
    const server = await boot()
    const [creator, one, two] = [await guest(server, 'Cris'), await guest(server, 'Uno'), await guest(server, 'Dos')]
    const { code, matchId } = await challenge(server, creator)
    const [a, b] = [await connect(server, one), await connect(server, two)]
    await join(a.socket, code)
    expect(await a.socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: true })
    expect(await seats(code)).toHaveLength(1)
    expect(await join(b.socket, code)).toEqual({ ok: true, seat: 1 })
  })

  it('lets the creator leave without cancelling the challenge, and refuses a stale match id', async () => {
    const server = await boot()
    const creator = await guest(server, 'Cris')
    const { code, matchId } = await challenge(server, creator)
    const { socket } = await connect(server, creator)
    await join(socket, code)
    expect(await socket.emitWithAck('room:leave', { matchId: randomUUID() })).toEqual({ ok: false, error: 'stale-match' })
    expect(await socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: true })
    expect((await database.pool.query('select status from matches where code = $1', [code])).rows[0].status).toBe('waiting')
    expect(await join(socket, code)).toEqual({ ok: true, seat: 0 })
  })
})

describe('ownership across processes', () => {
  it('twoInstancesCannotStartSameMatch: the database lets exactly one instance claim the start', async () => {
    const [a, b] = [await boot(randomUUID()), await boot(randomUUID())]
    const [creator, other] = [await guest(a, 'Cris'), await guest(a, 'Otro')]
    const { code, matchId } = await challenge(a, creator)
    // The overlap of a deploy: the creator is on the old instance, the guest on the new one.
    const host = await connect(a, creator)
    const visitor = await connect(b, other)
    await join(host.socket, code)
    expect(await join(visitor.socket, code)).toEqual({ ok: true, seat: 1 })

    const claims = await Promise.all([a.realtime.claimStart(matchId), b.realtime.claimStart(matchId)])
    expect(claims.filter(claim => claim.ok)).toHaveLength(1)
    expect(claims.filter(claim => !claim.ok)).toEqual([{ ok: false, error: 'not-waiting' }])
    const winner = claims[0]!.ok ? a : b
    const row = (await database.pool.query('select status, owner_instance, started_at from matches where id = $1', [matchId])).rows[0]
    expect(row).toMatchObject({ status: 'playing', owner_instance: winner.instanceId })
    expect(row.started_at).not.toBeNull()
    expect(await a.realtime.claimStart(matchId)).toEqual({ ok: false, error: 'not-waiting' })
  })

  it('does not start a match whose challenger seat is empty', async () => {
    const server = await boot()
    const creator = await guest(server, 'Cris')
    const { matchId } = await challenge(server, creator)
    expect(await server.realtime.claimStart(matchId)).toEqual({ ok: false, error: 'not-ready' })
    expect((await database.pool.query('select status from matches where id = $1', [matchId])).rows[0].status).toBe('waiting')
  })

  it('registers the instance so a match can reference it', async () => {
    const server = await boot()
    const { rows } = await database.pool.query('select id from server_instances')
    expect(rows.map(row => row.id)).toEqual([server.instanceId])
  })
})
