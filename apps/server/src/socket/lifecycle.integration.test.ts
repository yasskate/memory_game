import { createMatchResponseSchema, joinAckSchema } from '@memory-game/game'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import {
  closed, connectClient, createManualClock, lockHolder, opened, recorder, refusal, seededRandom, startServer, until,
  type TestServer, type TestSocket,
} from '../integration/socketApp'

// The instance lifecycle (phase 5, PR 6b): the heartbeat of a process that owns matches, the sweep of matches whose
// owner died, SIGTERM cancelling only the matches this process owns, and the periodic session revalidation.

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

interface Guest { id: string; cookie: string }
type Client = { socket: TestSocket; rec: ReturnType<typeof recorder> }
type View = { phase: string; cancelReason: string | null }

const boot = async () => {
  const clock = createManualClock()
  const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(3) })
  servers.push(server)
  return { server, clock }
}
const guest = async (server: TestServer, nickname: string): Promise<Guest> => {
  const response = await server.app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname } })
  return { id: response.json().id, cookie: cookieHeader(response) }
}
const connect = async (server: TestServer, who: Guest): Promise<Client> => {
  const socket = connectClient(server, { cookie: who.cookie })
  sockets.push(socket)
  await opened(socket)
  return { socket, rec: recorder(socket) }
}
const view = (client: Client) => client.rec.states().at(-1) as unknown as View
const matchRow = async (matchId: string) => (await database.pool.query('select * from matches where id = $1', [matchId])).rows[0]
const heartbeatOf = async (instanceId: string) => new Date((await database.pool.query('select heartbeat_at from server_instances where id = $1', [instanceId])).rows[0].heartbeat_at).getTime()

/** A challenge on `server` between two new guests; with `play` both join and the match starts. */
const challenge = async (server: TestServer, names: [string, string], play = true) => {
  const guests = [await guest(server, names[0]), await guest(server, names[1])] as [Guest, Guest]
  const made = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(guests[0].cookie), payload: { difficulty: 'easy' } })
  const { code, matchId } = createMatchResponseSchema.parse(made.json())
  const clients = [await connect(server, guests[0]), await connect(server, guests[1])] as [Client, Client]
  const join = async (client: Client) => joinAckSchema.parse(await client.socket.emitWithAck('room:join', { code }))
  await join(clients[0])
  if (play) {
    await join(clients[1])
    await until('started', () => view(clients[0])?.phase === 'playing')
  }
  return { guests, code, matchId, clients, join }
}
const age = (instanceId: string, interval = '3 minutes') =>
  database.pool.query(`update server_instances set heartbeat_at = now() - $2::interval where id = $1`, [instanceId, interval])

describe('the heartbeat of an instance with matches', () => {
  it('heartbeatKeepsPlayingMatchesAlive: a process that owns a match in progress keeps beating, so the sweep leaves it alone', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId)
    await a.realtime.heartbeat()
    expect(Date.now() - (await heartbeatOf(a.instanceId))).toBeLessThan(30_000)
    expect(await b.realtime.sweep()).toBe(0)
    expect((await matchRow(matchId)).status).toBe('playing')
  })

  it('an idle process does not beat, so staging can sleep', async () => {
    const { server } = await boot()
    await age(server.instanceId, '1 hour')
    const before = await heartbeatOf(server.instanceId)
    await server.realtime.heartbeat()
    expect(await heartbeatOf(server.instanceId)).toBe(before)
  })
})

describe('the sweep of dead owners', () => {
  it('ownerLost: a match whose owner stopped beating 2 minutes ago is cancelled with owner-lost', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    expect(await b.realtime.sweep()).toBe(0) // the owner is alive
    await age(a.instanceId, '119 seconds')
    expect(await b.realtime.sweep()).toBe(0)
    await age(a.instanceId, '121 seconds')
    expect(await b.realtime.sweep()).toBe(1)
    expect(await matchRow(matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'owner-lost', end_reason: null })
    expect(await b.realtime.sweep()).toBe(0)
  })

  it('sweepIsIdempotentAcrossInstances: two instances sweeping at once cancel the match exactly once', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const { server: c } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId)
    const holder = await lockHolder(database, 'select 1 from matches where id = $1 for update', [matchId])
    try {
      const sweeps = Promise.all([b.realtime.sweep(), c.realtime.sweep()])
      await holder.blocked(2)
      await holder.release()
      const [x, y] = await sweeps
      expect(x + y).toBe(1)
    } finally {
      await holder.release()
    }
    expect((await matchRow(matchId)).status).toBe('cancelled')
  })
})

describe('SIGTERM', () => {
  it('sigtermCancelsOnlyOwnedMatches: this process cancels its own matches, tells the players, and keeps waiting rooms', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const mine = await challenge(a, ['Ana', 'Beto'])
    const theirs = await challenge(b, ['Cris', 'Dani'])
    const waiting = await challenge(a, ['Eva', 'Fito'], false)
    await a.realtime.drain()
    expect(await matchRow(mine.matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'server-update' })
    for (const client of mine.clients) {
      await until('told', () => view(client).cancelReason === 'server-update')
      expect(view(client).phase).toBe('cancelled')
    }
    expect((await matchRow(theirs.matchId)).status).toBe('playing')
    // Rule 29: the waiting room is not lost; it is handed over.
    expect(await matchRow(waiting.matchId)).toMatchObject({ status: 'waiting', owner_instance: null, lease_expires_at: null })
    await until('the players of the match are disconnected', () => mine.clients.every(client => !client.socket.connected))
  })
})

describe('session revalidation', () => {
  it('revokedSessionDisconnects: a revoked or expired session is disconnected like a normal absence', async () => {
    const { server } = await boot()
    const { guests, code, matchId, clients } = await challenge(server, ['Ana', 'Beto'])
    // A guest deleted by the cleanup, or a sign-out elsewhere: the session is gone. The other one just expired.
    await database.pool.query('delete from session where user_id = $1', [guests[1].id])
    await server.realtime.revalidateSessions()
    await until('the revoked one is disconnected', () => !clients[1].socket.connected)
    expect(clients[0].socket.connected).toBe(true)
    await until('the match paused', () => view(clients[0]).phase === 'paused')
    expect(server.realtime.absentSeats(code)).toEqual([1])
    expect((await matchRow(matchId)).status).toBe('playing')
    // It cannot come back: the handshake says so.
    const again = connectClient(server, { cookie: guests[1].cookie })
    sockets.push(again)
    expect(await refusal(again)).toEqual({ error: 'unauthorized' })
    await database.pool.query(`update session set expires_at = now() - interval '1 second' where user_id = $1`, [guests[0].id])
    await server.realtime.revalidateSessions()
    await closed(clients[0].socket)
  })

  it('leaves valid sessions alone', async () => {
    const { server } = await boot()
    const { clients } = await challenge(server, ['Ana', 'Beto'])
    await server.realtime.revalidateSessions()
    expect(clients.every(client => client.socket.connected)).toBe(true)
  })
})
