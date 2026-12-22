import { CARD_FACE_IDS, PAIRS_BY_DIFFICULTY, createDeck, createMatchResponseSchema, joinAckSchema } from '@memory-game/game'
import { runCleanup } from '../cleanup/tasks'
import type { RealtimeHooks } from './realtime'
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

const boot = async (options: { hooks?: RealtimeHooks; heartbeatMs?: number; leaseLockTimeoutMs?: number; logger?: never } = {}) => {
  const clock = createManualClock()
  const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(3), ...options })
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

/** The deck and first turn the server deals with seed 3 (deck first, then the turn). */
const dealt = () => {
  const random = seededRandom(3)
  const deck = createDeck(PAIRS_BY_DIFFICULTY.easy, CARD_FACE_IDS, random)
  const first = random() < 0.5 ? 0 : 1
  const pairs = new Map<number, number[]>()
  deck.forEach((card, index) => pairs.set(card.pairId, [...(pairs.get(card.pairId) ?? []), index]))
  return { first: first as 0 | 1, pairs: [...pairs.values()] }
}
const gate = () => {
  let open: () => void = () => undefined
  let reachedNow: () => void = () => undefined
  const reached = new Promise<void>(resolve => (reachedNow = resolve))
  const wait = () => new Promise<void>(resolve => { reachedNow(); open = resolve })
  return { wait, reached, open: () => open() }
}

describe('an idle process and the heartbeat row', () => {
  it('a process idle for minutes that then starts a match is not swept as dead', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    await age(a.instanceId) // idle: it has not beaten for 3 minutes
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    expect(await b.realtime.sweep()).toBe(0)
    expect((await matchRow(matchId)).status).toBe('playing')
  })

  it('a registration purged by the cleanup does not break the next admission', async () => {
    const { server: a } = await boot()
    await database.pool.query('delete from server_instances where id = $1', [a.instanceId])
    const { matchId, clients } = await challenge(a, ['Ana', 'Beto'], false)
    expect(view(clients[0])).toBeDefined()
    expect((await matchRow(matchId)).owner_instance).toBe(a.instanceId)
  })

  it('a heartbeat that renews while the sweep waits for the instance row keeps the match', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId)
    // The owner's renewal is in progress (row updated, not yet committed) when the sweep looks.
    const holder = await lockHolder(database, 'update server_instances set heartbeat_at = clock_timestamp() where id = $1', [a.instanceId])
    try {
      const sweeping = b.realtime.sweep()
      await holder.blockedByHolder()
      await holder.commit()
      expect(await sweeping).toBe(0)
    } finally {
      await holder.release()
    }
    expect((await matchRow(matchId)).status).toBe('playing')
  })

  it('a sweep that already locked the dead owner wins over a late heartbeat, and the owner learns it', async () => {
    const reached = gate()
    const { server: a } = await boot()
    const { server: b } = await boot({ hooks: { afterSweepLock: reached.wait } })
    const { matchId, clients } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId)
    const sweeping = b.realtime.sweep()
    await reached.reached
    const beating = a.realtime.heartbeat() // blocks on the row the sweep holds
    reached.open()
    expect(await sweeping).toBe(1)
    await beating
    expect(await matchRow(matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'owner-lost' })
    for (const client of clients) await until('told', () => view(client).cancelReason === 'owner-lost')
  })
})

describe('SIGTERM in detail', () => {
  it('a start whose claim is in flight when SIGTERM arrives is cancelled with server-update', async () => {
    const claim = gate()
    const { server } = await boot({ hooks: { beforeClaim: claim.wait } })
    const guests = [await guest(server, 'Ana'), await guest(server, 'Beto')] as [Guest, Guest]
    const made = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(guests[0].cookie), payload: { difficulty: 'easy' } })
    const { code, matchId } = createMatchResponseSchema.parse(made.json())
    const clients = [await connect(server, guests[0]), await connect(server, guests[1])] as [Client, Client]
    await clients[0].socket.emitWithAck('room:join', { code })
    void clients[1].socket.emitWithAck('room:join', { code }).catch(() => undefined)
    await claim.reached
    const draining = server.realtime.drain()
    claim.open()
    await draining
    expect(await matchRow(matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'server-update' })
    for (const client of clients) expect(view(client)).toMatchObject({ phase: 'cancelled', cancelReason: 'server-update' })
  })

  const drainWithRetries = async (hooks: RealtimeHooks) => {
    const { server, clock } = await boot({ hooks })
    const played = await challenge(server, ['Ana', 'Beto'])
    let done = false
    const draining = server.realtime.drain().then(() => void (done = true))
    await until('drained', () => { clock.advance(1_000); return done })
    await draining
    return { server, ...played }
  }

  it('waits for a cancellation that failed once, and tells the players before closing', async () => {
    let attempts = 0
    const { matchId, clients } = await drainWithRetries({ beforeCancel: async () => { if (attempts++ === 0) throw new Error('database blip') } })
    expect(await matchRow(matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'server-update' })
    for (const client of clients) expect(view(client)).toMatchObject({ phase: 'cancelled', cancelReason: 'server-update' })
  })

  it('waits for a final publication that failed once', async () => {
    let armed = false
    const { server, clock } = await boot({ hooks: { beforeStatePublish: async () => { if (armed) { armed = false; throw new Error('publish blip') } } } })
    const { clients } = await challenge(server, ['Ana', 'Beto'])
    armed = true
    let done = false
    const draining = server.realtime.drain().then(() => void (done = true))
    await until('drained', () => { clock.advance(1_000); return done })
    await draining
    for (const client of clients) expect(view(client)).toMatchObject({ phase: 'cancelled', cancelReason: 'server-update' })
  })

  it('a result being saved at SIGTERM is saved and announced, not cancelled', async () => {
    const save = gate()
    const { server, clock } = await boot({ hooks: { beforeResultPersist: save.wait } })
    const { matchId, clients } = await challenge(server, ['Ana', 'Beto'])
    const deal = dealt()
    const first = deal.first
    const flip = (index: number) => clients[first].socket.emitWithAck('card:flip', { matchId, cardIndex: index })
    for (const pair of deal.pairs.slice(0, -1)) { await flip(pair[0]!); await flip(pair[1]!) }
    const last = deal.pairs.at(-1)!
    await flip(last[0]!)
    const finalFlip = flip(last[1]!)
    await save.reached
    let done = false
    const draining = server.realtime.drain().then(() => void (done = true))
    save.open()
    expect(await finalFlip).toEqual({ ok: true })
    await until('drained', () => { clock.advance(1_000); return done })
    await draining
    expect((await matchRow(matchId)).status).toBe('finished')
    for (const client of clients) expect(client.rec.named('match:finished')).toHaveLength(1)
  })

  it('gives up after the bound, leaving the match to the owner-lost sweep', async () => {
    const { server, clock } = await boot({ hooks: { beforeCancel: async () => { throw new Error('database down') } } })
    const { matchId, clients } = await challenge(server, ['Ana', 'Beto'])
    let done = false
    void server.realtime.drain().then(() => void (done = true))
    await until('gave up', () => { clock.advance(1_000); return done })
    expect((await matchRow(matchId)).status).toBe('playing')
    await until('sockets closed', () => clients.every(client => !client.socket.connected))
  })
})

describe('the periodic sweep while idle', () => {
  const ticks = (store: boolean[]): RealtimeHooks => ({ onSweepTick: active => void store.push(active) })

  it('an idle process does nothing on its minutes and an active one sweeps', async () => {
    const store: boolean[] = []
    const { server: dead } = await boot()
    const { matchId } = await challenge(dead, ['Ana', 'Beto'])
    // The owner dies only after the idle process has started: its single sweep at boot must not see a dead owner,
    // or this test would race that sweep.
    let booted = false
    const { server, clock } = await boot({ hooks: { ...ticks(store), onBootSweep: () => void (booted = true) }, heartbeatMs: 20_000 })
    await until('the boot sweep finished', () => booted)
    await age(dead.instanceId)
    const step = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const before = store.length
        clock.advance(60_000)
        await until('a tick', () => store.length > before)
      }
    }
    await step(3)
    expect(store).toEqual([false, false, false])
    expect((await matchRow(matchId)).status).toBe('playing') // nothing swept: no query was made
    // A player connects: the process is active and the next minute sweeps the dead owner's match.
    const other = await guest(server, 'Cris')
    await connect(server, other)
    await step(1)
    expect(store.at(-1)).toBe(true)
    await until('swept', async () => (await matchRow(matchId)).status === 'cancelled')
  })
})

describe('a player whose owner died', () => {
  it('is told to wait until the owner can be swept, then the join sweeps and shows the owner-lost state', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const { guests, code, matchId } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId, '90 seconds') // killed right after a beat: 30 s from being sweepable
    const back = await connect(b, guests[1])
    const moved = await back.socket.emitWithAck('room:join', { code })
    expect(moved).toMatchObject({ ok: false, error: 'moved' })
    expect((moved as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThanOrEqual(30)
    expect((moved as { retryAfterSeconds: number }).retryAfterSeconds).toBeLessThanOrEqual(35)
    await age(a.instanceId, '121 seconds') // the time has passed
    expect(await back.socket.emitWithAck('room:join', { code })).toEqual({ ok: true, seat: 1 })
    expect(await matchRow(matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'owner-lost' })
    await until('the owner-lost state', () => view(back)?.phase === 'cancelled' && view(back).cancelReason === 'owner-lost')
    // Someone who was not in the match gets no view of it.
    const stranger = await connect(b, await guest(b, 'Cris'))
    expect(await stranger.socket.emitWithAck('room:join', { code })).toEqual({ ok: false, error: 'cancelled' })
  })
})

describe('the daily cleanup and the heartbeat', () => {
  it('a heartbeat that commits before the cleanup updates keeps the match', async () => {
    const { server: a } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId)
    const holder = await lockHolder(database, 'update server_instances set heartbeat_at = clock_timestamp() where id = $1', [a.instanceId])
    try {
      const cleaning = runCleanup(database.pool)
      await holder.blockedByHolder()
      await holder.commit()
      expect((await cleaning).cancelledOrphans).toBe(0)
    } finally {
      await holder.release()
    }
    expect((await matchRow(matchId)).status).toBe('playing')
  })
})

describe('shutdown details', () => {
  it('a delayed start confirmation that succeeds while shutting down is cancelled with server-update', async () => {
    let confirms = 0
    const { server, clock } = await boot({ hooks: { afterStartCommit: async () => { throw new Error('answer lost') }, beforeConfirmStart: async () => { if (confirms++ === 0) throw new Error('database blip') } } })
    const guests = [await guest(server, 'Ana'), await guest(server, 'Beto')] as [Guest, Guest]
    const made = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(guests[0].cookie), payload: { difficulty: 'easy' } })
    const { code, matchId } = createMatchResponseSchema.parse(made.json())
    const clients = [await connect(server, guests[0]), await connect(server, guests[1])] as [Client, Client]
    await clients[0].socket.emitWithAck('room:join', { code })
    await clients[1].socket.emitWithAck('room:join', { code })
    expect((await matchRow(matchId)).status).toBe('playing') // committed; nobody knows yet
    let done = false
    const draining = server.realtime.drain().then(() => void (done = true))
    await until('drained', () => { clock.advance(1_000); return done })
    await draining
    expect(await matchRow(matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'server-update' })
    for (const client of clients) expect(view(client)).toMatchObject({ phase: 'cancelled', cancelReason: 'server-update' })
  })

  it('a match swept by another instance is shown cancelled to both players when its last flip arrives first', async () => {
    const { server: a } = await boot()
    const { server: b } = await boot()
    const { matchId, clients } = await challenge(a, ['Ana', 'Beto'])
    const deal = dealt()
    const flip = (index: number) => clients[deal.first].socket.emitWithAck('card:flip', { matchId, cardIndex: index })
    for (const pair of deal.pairs.slice(0, -1)) { await flip(pair[0]!); await flip(pair[1]!) }
    const last = deal.pairs.at(-1)!
    await flip(last[0]!)
    await age(a.instanceId)
    expect(await b.realtime.sweep()).toBe(1)
    await flip(last[1]!) // before any heartbeat of A could notice
    for (const client of clients) await until('told', () => view(client).cancelReason === 'owner-lost')
    expect((await matchRow(matchId)).status).toBe('cancelled')
  })

  it('a lease release that fails does not abort the shutdown', async () => {
    const { server } = await boot({ hooks: { beforeReleaseLease: async () => { throw new Error('database down') } } })
    await challenge(server, ['Ana', 'Beto'], false)
    await expect(server.realtime.drain()).resolves.toBeUndefined()
    await expect(server.realtime.drain()).resolves.toBeUndefined()
  })
})

describe('shutdown bound', () => {
  it('a lease release that never answers does not hold the shutdown past the bound', async () => {
    const stalled = gate()
    const { server, clock } = await boot({ hooks: { beforeReleaseLease: stalled.wait } })
    await challenge(server, ['Ana', 'Beto'], false)
    let done = false
    void server.realtime.drain().then(() => void (done = true))
    await until('drained within the bound', () => { clock.advance(1_000); return done })
  })
})

describe('the heartbeat and the lease renewal', () => {
  it('a waiting room whose row is locked never stops the heartbeat of a process with a match in progress', async () => {
    const { server: a } = await boot({ leaseLockTimeoutMs: 200 })
    const { server: b } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    const waiting = await challenge(a, ['Cris', 'Dani'], false) // a waiting room, with its lease
    await age(a.instanceId)
    const holder = await lockHolder(database, 'select 1 from matches where id = $1 for update', [waiting.matchId])
    try {
      // The renewal of the locked room gives up after its short bound; the beat has landed and the call returns.
      await Promise.race([a.realtime.heartbeat(), new Promise((_, reject) => setTimeout(() => reject(new Error('the heartbeat is stuck behind the locked room')), 3_000))])
      expect(Date.now() - (await heartbeatOf(a.instanceId))).toBeLessThan(30_000)
      expect(await b.realtime.sweep()).toBe(0)
      expect((await matchRow(matchId)).status).toBe('playing')
    } finally {
      await holder.release()
    }
  })
})

describe('the sweep at boot', () => {
  it('a process that starts with nobody connected still cancels the match of an owner that is already dead', async () => {
    const { server: a } = await boot()
    const { matchId } = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId, '5 minutes')
    await boot({ heartbeatMs: 20_000 }) // no sockets, no rooms: only the boot sweep can see it
    await until('cancelled at boot', async () => (await matchRow(matchId)).status === 'cancelled')
    expect(await matchRow(matchId)).toMatchObject({ cancel_reason: 'owner-lost' })
  })
})

describe('the log of the matches the sweep and SIGTERM cancel', () => {
  it('logs match.cancelled with owner-lost for each match the sweep cancels, and server-update on SIGTERM', async () => {
    const lines: Record<string, unknown>[] = []
    const logger = { logger: { level: 'info', stream: { write: (line: string) => void lines.push(JSON.parse(line)) } } } as never
    const { server: a } = await boot({ logger })
    const { server: b } = await boot({ logger })
    const lost = await challenge(a, ['Ana', 'Beto'])
    await age(a.instanceId)
    expect(await b.realtime.sweep()).toBe(1)
    const mine = await challenge(b, ['Cris', 'Dani'])
    await b.realtime.drain()
    const cancelled = lines.filter(line => line.msg === 'match.cancelled')
    expect(cancelled).toEqual(expect.arrayContaining([expect.objectContaining({ matchId: lost.matchId, reason: 'owner-lost' }), expect.objectContaining({ matchId: mine.matchId, reason: 'server-update' })]))
    expect(JSON.stringify(lines)).not.toContain(lost.code)
  })
})

describe('the cause logged for a cancellation', () => {
  it('when the sweep cancelled the match first, the grace that ends later logs nothing of its own', async () => {
    const lines: Record<string, unknown>[] = []
    const logger = { logger: { level: 'info', stream: { write: (line: string) => void lines.push(JSON.parse(line)) } } } as never
    const { server: a, clock } = await boot({ logger })
    const { server: b } = await boot({ logger })
    const { matchId, code, clients } = await challenge(a, ['Ana', 'Beto'])
    clients[0].socket.close()
    clients[1].socket.close()
    await until('both absent registered', () => a.realtime.absentSeats(code).length === 2)
    // The owner stops beating and another instance's sweep gets there before the 60 s grace of the owner ends.
    await age(a.instanceId)
    expect(await b.realtime.sweep()).toBe(1)
    clock.advance(60_000)
    await until('the owner forgot the match', () => a.realtime.absentSeats(code).length === 0)
    const cancelled = lines.filter(line => line.msg === 'match.cancelled')
    expect(cancelled).toEqual([expect.objectContaining({ matchId, reason: 'owner-lost' })])
    expect(lines.filter(line => line.reason === 'both-absent')).toEqual([])
    expect((await matchRow(matchId)).cancel_reason).toBe('owner-lost')
  })
})
