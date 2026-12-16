import { createMatchResponseSchema, joinAckSchema, roomViewSchema } from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import type { RealtimeHooks } from './realtime'
import { closed, connectClient, lockHolder, opened, recorder, startServer, until, type TestServer, type TestSocket } from '../integration/socketApp'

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

const boot = async (instanceId?: string, logger?: Parameters<typeof startServer>[1] extends infer O ? (O extends { logger?: infer L } ? L : never) : never, hooks?: RealtimeHooks) => {
  const server = await startServer(database, { ...(instanceId && { instanceId }), ...(logger && { logger }), ...(hooks && { hooks }) })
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
  it('twoInstancesCannotStartSameMatch: only the process holding the lease can claim the start, once', async () => {
    const [a, b] = [await boot(randomUUID()), await boot(randomUUID())]
    const [creator, other] = [await guest(a, 'Cris'), await guest(a, 'Otro')]
    const { code, matchId } = await challenge(a, creator)
    const host = await connect(a, creator)
    const visitor = await connect(a, other)
    await join(host.socket, code)
    expect(await join(visitor.socket, code)).toEqual({ ok: true, seat: 1 })

    // Both claims reach the match row together: they wait on a lock held by another transaction, then race.
    const holder = await lockHolder(database, 'select 1 from matches where id = $1 for update', [matchId])
    const racing = Promise.all([a.realtime.claimStart(matchId), b.realtime.claimStart(matchId)])
    await holder.blocked(2)
    await holder.release()
    const claims = await racing
    // Whichever order the database serializes them in, B is never the one that starts the match.
    expect(claims[0]).toEqual({ ok: true })
    expect(['not-owner', 'not-waiting']).toContain(claims[1].ok ? 'started' : claims[1].error)
    const row = (await database.pool.query('select status, owner_instance, started_at, lease_expires_at from matches where id = $1', [matchId])).rows[0]
    expect(row).toMatchObject({ status: 'playing', owner_instance: a.instanceId, lease_expires_at: null })
    expect(row.started_at).not.toBeNull()
    expect(await a.realtime.claimStart(matchId)).toEqual({ ok: false, error: 'not-waiting' })
    expect(await b.realtime.claimStart(matchId)).toEqual({ ok: false, error: 'not-waiting' })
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

const lockSessionOf = (who: Guest) => lockHolder(database, 'select 1 from session where user_id = $1 for update', [who.id])
const http = (server: TestServer, who: Guest, code: string, action: 'cancel' | 'release') =>
  server.app.inject({ method: 'POST', url: `/api/matches/${code}/${action}`, headers: writeHeaders(who.cookie), payload: {} })

describe('review round 1', () => {
  it('claimStart enforces one active match for both players when starts race', async () => {
    const server = await boot()
    const [creator, one, two] = [await guest(server, 'Cris'), await guest(server, 'Uno'), await guest(server, 'Dos')]
    const [a, b] = [await challenge(server, creator), await challenge(server, creator)]
    await join((await connect(server, one)).socket, a.code)
    await join((await connect(server, two)).socket, b.code)
    const holder = await lockHolder(database, 'select 1 from "user" where id = $1 for update', [creator.id])
    try {
      const claims = Promise.all([server.realtime.claimStart(a.matchId), server.realtime.claimStart(b.matchId)])
      await holder.blocked(2)
      await holder.release()
      const results = await claims
      expect(results.filter(result => result.ok)).toHaveLength(1)
      expect(results.filter(result => !result.ok)).toEqual([{ ok: false, error: 'quota-exceeded', limit: { kind: 'active-matches', max: 1 } }])
      expect((await database.pool.query(`select count(*)::int as n from matches where status = 'playing'`)).rows[0].n).toBe(1)
    } finally {
      await holder.release()
    }
  })

  it('a queued departure from one room never deletes the membership of another', async () => {
    const server = await boot()
    const [creator, visitor] = [await guest(server, 'Cris'), await guest(server, 'Visita')]
    const [a, b] = [await challenge(server, creator), await challenge(server, creator)]
    const host = await connect(server, creator)
    const other = await connect(server, visitor)
    await join(host.socket, a.code)
    // Room A's queue is busy with a join that waits on the visitor's session lock.
    const holder = await lockSessionOf(visitor)
    try {
      const pending = join(other.socket, a.code)
      await holder.blocked()
      // Switching to room B queues the departure from A behind that join.
      expect(await join(host.socket, b.code)).toEqual({ ok: true, seat: 0 })
      await holder.release()
      expect(await pending).toEqual({ ok: true, seat: 1 })
      await until('the departure from A ran', () => other.rec.states().at(-1)?.players[0]?.connected === false)
      expect(await host.socket.emitWithAck('room:leave', { matchId: b.matchId })).toEqual({ ok: true })
    } finally {
      await holder.release()
    }
  })

  it('an HTTP cancel reaches the connected rooms as a cancelled state', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code } = await challenge(server, creator)
    const host = await connect(server, creator)
    const visitor = await connect(server, other)
    await join(host.socket, code)
    await join(visitor.socket, code)
    expect((await http(server, creator, code, 'cancel')).statusCode).toBe(200)
    for (const side of [host, visitor]) {
      await until('a cancelled state', () => (side.rec.states().at(-1) as { phase?: string } | undefined)?.phase === 'cancelled')
      expect(side.rec.states().at(-1)).toMatchObject({ cancelReason: 'creator-cancelled' })
    }
  })

  it('an HTTP release drops the challenger seat and tells the creator', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code, matchId } = await challenge(server, creator)
    const host = await connect(server, creator)
    const visitor = await connect(server, other)
    await join(host.socket, code)
    await join(visitor.socket, code)
    expect((await http(server, other, code, 'release')).statusCode).toBe(200)
    await until('the creator sees one player', () => host.rec.states().at(-1)?.players.length === 1)
    // The released socket no longer holds a seat.
    expect(await visitor.socket.emitWithAck('room:leave', { matchId })).toEqual({ ok: false, error: 'stale-match' })
  })

  it('a cancel that lands while a join waits in the queue wins over the join', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code } = await challenge(server, creator)
    const host = await connect(server, creator)
    const visitor = await connect(server, other)
    await join(host.socket, code)
    const holder = await lockSessionOf(other)
    try {
      const pending = join(visitor.socket, code)
      await holder.blocked()
      expect((await http(server, creator, code, 'cancel')).statusCode).toBe(200)
      await holder.release()
      expect(await pending).toEqual({ ok: false, error: 'cancelled' })
      await until('a cancelled state', () => (host.rec.states().at(-1) as { phase?: string } | undefined)?.phase === 'cancelled')
    } finally {
      await holder.release()
    }
  })

  it('versions only grow, also when another process rebuilds the room', async () => {
    const [a, b] = [await boot(randomUUID()), await boot(randomUUID())]
    const [creator, other] = [await guest(a, 'Cris'), await guest(a, 'Otro')]
    const { code } = await challenge(a, creator)
    const host = await connect(a, creator)
    const visitor = await connect(a, other)
    await join(host.socket, code)
    await join(visitor.socket, code)
    await join(host.socket, code)
    // A version far above any clock reading: the rebuilt room must continue from the database, not from a seed.
    await database.pool.query('update matches set state_version = 10000000000000 where code = $1', [code])
    const seen = 10000000000000
    // A hands the room over (shutdown) and B rebuilds it from the database.
    await a.realtime.drain()
    const rebuilt = await connect(b, creator)
    await join(rebuilt.socket, code)
    const fresh = (rebuilt.rec.states().at(-1) as unknown as { version: number }).version
    expect(fresh).toBeGreaterThan(seen)
    const versions = host.rec.states().map(state => (state as unknown as { version: number }).version)
    expect(versions).toEqual([...versions].sort((x, y) => x - y))
    expect(new Set(versions).size).toBe(versions.length)
  })

  it('logs a sanitized warning for an invalid event: name and connection id, never the payload', async () => {
    const lines: string[] = []
    const server = await boot(undefined, { logger: { level: 'info', stream: { write: (line: string) => void lines.push(line) } } } as never)
    const { socket } = await connect(server, await guest(server, 'Ana'))
    await socket.emitWithAck('room:join', { code: 'SECRETCODE!' } as never)
    const entry = lines.map(line => JSON.parse(line)).find(line => line.msg === 'socket.invalid-command')
    expect(entry).toMatchObject({ event: 'room:join', level: 40 })
    expect(typeof entry.connectionId).toBe('string')
    expect(lines.join('')).not.toContain('SECRETCODE')
  })

  it('a state built before a newer one commits never carries a higher version', async () => {
    const server = await boot()
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code, matchId } = await challenge(server, creator)
    const host = await connect(server, creator)
    const visitor = await connect(server, other)
    await join(host.socket, code)
    await join(visitor.socket, code)
    // Another writer holds the match row and commits a newer state (a cancel) while this process builds its own.
    const holder = await lockHolder(database, 'select 1 from matches where id = $1 for update', [matchId])
    try {
      const { rows } = await holder.query(
        `update matches set status = 'cancelled', cancel_reason = 'creator-cancelled', state_version = state_version + 1 where id = $1 returning state_version`,
        [matchId],
      )
      const newer = Number(rows[0].state_version)
      host.socket.close()
      await holder.blocked()
      await holder.commit()
      await until('a state newer than the cancel', () => visitor.rec.states().some(state => (state as unknown as { version: number }).version > newer))
      for (const state of visitor.rec.states() as unknown as { phase: string; version: number }[]) {
        if (state.phase === 'waiting') expect(state.version).toBeLessThan(newer)
      }
      expect(visitor.rec.states().at(-1)).toMatchObject({ phase: 'cancelled' })
    } finally {
      await holder.release()
    }
  })

  it('switching rooms during an HTTP refresh keeps the new membership', async () => {
    const server = await boot()
    const [creator, visitor] = [await guest(server, 'Cris'), await guest(server, 'Visita')]
    const [a, b] = [await challenge(server, creator), await challenge(server, visitor)]
    const host = await connect(server, creator)
    const walker = await connect(server, visitor)
    await join(host.socket, a.code)
    expect(await join(walker.socket, a.code)).toEqual({ ok: true, seat: 1 })
    await until('the creator sees both', () => host.rec.states().at(-1)?.players.length === 2)
    const holder = await lockHolder(database, 'select 1 from matches where id = $1 for update', [a.matchId])
    try {
      await holder.query('delete from match_players where match_id = $1 and seat = 1', [a.matchId])
      // The refresh queues in room A and waits for the match row; meanwhile the socket moves to room B.
      server.roomEvents.emit(a.code)
      await holder.blocked()
      expect(await join(walker.socket, b.code)).toEqual({ ok: true, seat: 0 })
      await holder.commit()
      await until('the refresh published room A', () => host.rec.states().at(-1)?.players.length === 1)
      expect(await walker.socket.emitWithAck('room:leave', { matchId: b.matchId })).toEqual({ ok: true })
    } finally {
      await holder.release()
    }
  })

  it('a seat released over HTTP and taken does not tell the old socket it was replaced', async () => {
    const server = await boot()
    const [creator, first, second] = [await guest(server, 'Cris'), await guest(server, 'Uno'), await guest(server, 'Dos')]
    const { code, matchId } = await challenge(server, creator)
    const old = await connect(server, first)
    const next = await connect(server, second)
    await join(old.socket, code)
    // The next challenger's join waits in room A's queue; the release commits first, its refresh queues behind the join.
    const holder = await lockSessionOf(second)
    try {
      const pending = join(next.socket, code)
      await holder.blocked()
      expect((await http(server, first, code, 'release')).statusCode).toBe(200)
      await holder.release()
      expect(await pending).toEqual({ ok: true, seat: 1 })
      await until('the old socket lost the room', async () => (await old.socket.emitWithAck('room:leave', { matchId })).ok === false)
      expect(old.rec.named('connection:replaced')).toEqual([])
      expect(old.socket.connected).toBe(true)
    } finally {
      await holder.release()
    }
  })

  it('leaving while the socket moves to another room keeps the new membership', async () => {
    let gate: () => void = () => undefined
    let paused: () => void = () => undefined
    let used = false
    const reached = new Promise<void>(resolve => (paused = resolve))
    const server = await boot(undefined, undefined, {
      // Pauses the first leave only.
      afterLeaveSnapshot: () => (used ? Promise.resolve() : ((used = true), new Promise<void>(resolve => { paused(); gate = resolve }))),
    })
    const creator = await guest(server, 'Cris')
    const [a, b] = [await challenge(server, creator), await challenge(server, creator)]
    const { socket } = await connect(server, creator)
    await join(socket, a.code)
    const leaving = socket.emitWithAck('room:leave', { matchId: a.matchId })
    await reached
    expect(await join(socket, b.code)).toEqual({ ok: true, seat: 0 })
    gate()
    expect(await leaving).toEqual({ ok: true })
    expect(await socket.emitWithAck('room:leave', { matchId: b.matchId })).toEqual({ ok: true })
  })

  it('a replacement queued in room A does not hit a socket that moved to room B', async () => {
    const queued: string[] = []
    const occupied: number[][] = []
    let server!: TestServer
    server = await boot(undefined, undefined, {
      joinQueued: code => queued.push(code),
      beforeOccupy: code => occupied.push(server.realtime.occupantsOf(code).map(entry => entry.seat)),
    })
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const [a, b] = [await challenge(server, creator), await challenge(server, creator)]
    const [tab1, tab2] = [await connect(server, creator), await connect(server, creator)]
    const visitor = await connect(server, other)
    await join(tab1.socket, a.code)
    const holder = await lockSessionOf(other)
    try {
      const blocked = join(visitor.socket, a.code)
      await holder.blocked()
      // Room A's queue is busy: tab 2's replacing join waits behind it.
      const replacing = join(tab2.socket, a.code)
      await until('the replacing join entered room A', () => queued.filter(code => code === a.code).length >= 3)
      expect(await join(tab1.socket, b.code)).toEqual({ ok: true, seat: 0 })
      await holder.release()
      expect(await blocked).toEqual({ ok: true, seat: 1 })
      expect(await replacing).toEqual({ ok: true, seat: 0 })
      // When the replacement ran, the old occupant was still registered (and the visitor's seat too).
      expect(occupied.at(-1)).toEqual([0, 1])
      expect(tab1.rec.named('connection:replaced')).toEqual([])
      expect(tab1.socket.connected).toBe(true)
      expect(await tab1.socket.emitWithAck('room:leave', { matchId: b.matchId })).toEqual({ ok: true })
    } finally {
      await holder.release()
    }
  })

  it('a stale departure cannot evict a seat taken after the room was rebuilt', async () => {
    let gate: () => void = () => undefined
    let paused: () => void = () => undefined
    let used = false
    const reached = new Promise<void>(resolve => (paused = resolve))
    const queued: string[] = []
    const server = await boot(undefined, undefined, {
      afterLeaveSnapshot: () => (used ? Promise.resolve() : ((used = true), new Promise<void>(resolve => { paused(); gate = resolve }))),
      joinQueued: code => queued.push(code),
    })
    const [creator, other] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const { code, matchId } = await challenge(server, creator)
    const [tab1, tab2, visitor] = [await connect(server, creator), await connect(server, creator), await connect(server, other)]
    await join(tab1.socket, code)
    // The sole occupant's leave pauses; another tab's join queues behind it; then the first tab goes away.
    void tab1.socket.emitWithAck('room:leave', { matchId }).catch(() => undefined)
    await reached
    const joining = join(tab2.socket, code)
    await until('the second tab entered the room queue', () => queued.filter(entry => entry === code).length >= 2)
    const firstId = tab1.socket.id!
    tab1.socket.close()
    await until('the server saw the first tab leave', () => !server.realtime.io.sockets.sockets.has(firstId))
    gate()
    expect(await joining).toEqual({ ok: true, seat: 0 })
    // The visitor's join queues after the first tab's stale departure: it must still see the second tab seated.
    expect(await join(visitor.socket, code)).toEqual({ ok: true, seat: 1 })
    expect(visitor.rec.states().at(-1)?.players[0]).toMatchObject({ seat: 0, connected: true })
    await until('the second tab saw the visitor', () => tab2.rec.states().at(-1)?.players.length === 2)
  })
})
