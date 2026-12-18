import {
  CARD_FACE_IDS, PAIRS_BY_DIFFICULTY, REMATCH_OFFER_TTL_MS, createDeck, createMatchResponseSchema, joinAckSchema, rematchAckSchema,
} from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import type { RealtimeHooks } from './realtime'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import { closed, connectClient, createManualClock, lockHolder, opened, recorder, seededRandom, startServer, until, type TestServer, type TestSocket } from '../integration/socketApp'

// The rematch (phase 5, PR 7; ADR-0011, section 7): an offer with an id and a 30 s life, crossed requests that accept,
// one successor with both seats reserved, and the commands of the previous match that must not reach it.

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
type View = { phase: string; turn: number; board: { state: string }[]; rematch: { state: string; offerId?: string; offeredBy?: number; next?: { matchId: string; code: string } }; deadlines: Record<string, string> }

const SEED = 11
const dealt = () => {
  const random = seededRandom(SEED)
  const deck = createDeck(PAIRS_BY_DIFFICULTY.easy, CARD_FACE_IDS, random)
  const first = random() < 0.5 ? 0 : 1
  const pairs = new Map<number, number[]>()
  deck.forEach((card, index) => pairs.set(card.pairId, [...(pairs.get(card.pairId) ?? []), index]))
  return { first: first as 0 | 1, pairs: [...pairs.values()] }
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
/** The rematch states a client was sent, in order. */
const history = (client: Client) => client.rec.states().map(state => (state as unknown as View).rematch.state)
const row = async (matchId: string) => (await database.pool.query('select * from matches where id = $1', [matchId])).rows[0]

/** A match played to the end, both players still connected to its room. */
const finishedMatch = async (hooks?: RealtimeHooks) => {
  const clock = createManualClock()
  const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(SEED), ...(hooks && { hooks }) })
  servers.push(server)
  const guests = [await guest(server, 'Cris'), await guest(server, 'Otro')] as [Guest, Guest]
  const made = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(guests[0].cookie), payload: { difficulty: 'easy' } })
  const { code, matchId } = createMatchResponseSchema.parse(made.json())
  const clients = [await connect(server, guests[0]), await connect(server, guests[1])] as [Client, Client]
  const join = async (client: Client, to = code) => joinAckSchema.parse(await client.socket.emitWithAck('room:join', { code: to }))
  await join(clients[0])
  await join(clients[1])
  await until('started', () => view(clients[0])?.phase === 'playing')
  const deal = dealt()
  for (const pair of deal.pairs) {
    await clients[deal.first].socket.emitWithAck('card:flip', { matchId, cardIndex: pair[0]! })
    await clients[deal.first].socket.emitWithAck('card:flip', { matchId, cardIndex: pair[1]! })
  }
  await until('finished', () => clients.every(c => view(c).phase === 'finished'))
  const request = async (seat: 0 | 1, id = matchId) => rematchAckSchema.parse(await clients[seat].socket.emitWithAck('rematch:request', { matchId: id }))
  const respond = async (seat: 0 | 1, offerId: string, accept: boolean, id = matchId) =>
    rematchAckSchema.parse(await clients[seat].socket.emitWithAck('rematch:respond', { matchId: id, offerId, accept }))
  const successors = async () => (await database.pool.query('select * from matches where rematch_of = $1', [matchId])).rows
  const reconnect = async (seat: 0 | 1) => {
    const client = await connect(server, guests[seat])
    await join(client)
    clients[seat] = client
    return client
  }
  return { clock, server, guests, code, matchId, clients, join, request, respond, successors, reconnect }
}
type Finished = Awaited<ReturnType<typeof finishedMatch>>
const offerOf = async (ctx: Finished, seat: 0 | 1 = 1) => {
  await until('an offer is shown', () => view(ctx.clients[seat]).rematch.state === 'offered')
  return view(ctx.clients[seat]).rematch.offerId!
}

describe('the rematch', () => {
  it('is not available before the match is over, nor to somebody who is not in it', async () => {
    const ctx = await finishedMatch()
    const stranger = await connect(ctx.server, await guest(ctx.server, 'Tercero'))
    expect(rematchAckSchema.parse(await stranger.socket.emitWithAck('rematch:request', { matchId: ctx.matchId }))).toEqual({ ok: false, error: 'stale-match' })
    expect(await ctx.request(0, randomUUID())).toEqual({ ok: false, error: 'stale-match' })
  })

  it('crossedRequestsCreateOneSuccessor: two requests at once make one match with both seats reserved', async () => {
    const ctx = await finishedMatch()
    const acks = await Promise.all([ctx.request(0), ctx.request(1)])
    const next = acks.flatMap(ack => (ack.ok && ack.next ? [ack.next] : []))
    expect(next).toHaveLength(1)
    const successors = await ctx.successors()
    expect(successors).toHaveLength(1)
    expect(successors[0]).toMatchObject({ id: next[0]!.matchId, code: next[0]!.code, difficulty: 'easy', status: 'waiting', mode: 'versus' })
    const seats = (await database.pool.query('select seat, user_id from match_players where match_id = $1 order by seat', [next[0]!.matchId])).rows
    expect(seats.map(r => r.user_id)).toEqual(ctx.guests.map(g => g.id))
    for (const client of ctx.clients) {
      await until('accepted', () => view(client).rematch.state === 'accepted')
      expect(view(client).rematch.next).toEqual(next[0])
      expect(client.rec.named('rematch:started')).toHaveLength(1)
    }
    // Both follow the new room; the match starts as any other, with a fresh deal.
    await ctx.join(ctx.clients[0], next[0]!.code)
    await ctx.join(ctx.clients[1], next[0]!.code)
    await until('the successor started', () => view(ctx.clients[0]).phase === 'playing' && view(ctx.clients[0]).board.length === 16)
    expect((await row(next[0]!.matchId)).status).toBe('playing')
  })

  it('duplicateAcceptReturnsSameMatch: accepting again, or asking after it, returns the same successor', async () => {
    const ctx = await finishedMatch()
    expect(await ctx.request(0)).toEqual({ ok: true, next: null })
    const offerId = await offerOf(ctx)
    const first = await ctx.respond(1, offerId, true)
    const second = await ctx.respond(1, offerId, true)
    expect(first.ok && first.next).toBeTruthy()
    expect(second).toEqual(first)
    expect(await ctx.request(0)).toEqual(first)
    expect(await ctx.successors()).toHaveLength(1)
    for (const client of ctx.clients) expect(client.rec.named('rematch:started')).toHaveLength(1)
  })

  it('offerExpires: an unanswered offer lapses after 30 s and its id is stale', async () => {
    const ctx = await finishedMatch()
    await ctx.request(0)
    const offerId = await offerOf(ctx)
    expect(view(ctx.clients[1]).deadlines.rematchExpiresAt).toBeDefined()
    ctx.clock.advance(REMATCH_OFFER_TTL_MS)
    for (const client of ctx.clients) await until('expired', () => view(client).rematch.state === 'expired')
    expect(await ctx.respond(1, offerId, true)).toEqual({ ok: false, error: 'stale-offer' })
    expect(await ctx.successors()).toHaveLength(0)
    // A new offer can be made after one lapsed.
    expect(await ctx.request(1)).toEqual({ ok: true, next: null })
    await until('a new offer', () => view(ctx.clients[0]).rematch.state === 'offered' && view(ctx.clients[0]).rematch.offerId !== offerId)
  })

  it('the one who offered cannot answer their own offer, and a refusal ends it', async () => {
    const ctx = await finishedMatch()
    await ctx.request(0)
    const offerId = await offerOf(ctx)
    expect(await ctx.respond(0, offerId, true)).toEqual({ ok: false, error: 'invalid' })
    expect(await ctx.respond(1, randomUUID(), true)).toEqual({ ok: false, error: 'stale-offer' })
    expect(await ctx.respond(1, offerId, false)).toEqual({ ok: true, next: null })
    for (const client of ctx.clients) await until('rejected', () => view(client).rematch.state === 'rejected')
    expect(await ctx.successors()).toHaveLength(0)
  })

  it('disconnectCancelsOffer: the other player leaving the room or the connection cancels the offer', async () => {
    const ctx = await finishedMatch()
    await ctx.request(0)
    await offerOf(ctx)
    const gone = closed(ctx.clients[1].socket)
    ctx.clients[1].socket.close()
    await gone
    await until('cancelled', () => view(ctx.clients[0]).rematch.state === 'cancelled')
    expect(await ctx.successors()).toHaveLength(0)
  })

  it('a leave cancels the offer too', async () => {
    const ctx = await finishedMatch()
    await ctx.request(1)
    await offerOf(ctx, 0)
    expect(await ctx.clients[0].socket.emitWithAck('room:leave', { matchId: ctx.matchId })).toEqual({ ok: true })
    await until('cancelled', () => view(ctx.clients[1]).rematch.state === 'cancelled')
    expect(await ctx.request(1)).toEqual({ ok: false, error: 'not-available' })
  })

  it('staleFlipCannotAffectRematch: a flip aimed at the previous match is refused and the new one is untouched', async () => {
    const ctx = await finishedMatch()
    await ctx.request(0)
    const ack = await ctx.respond(1, await offerOf(ctx), true)
    if (!ack.ok || !ack.next) throw new Error('no successor')
    const next = ack.next
    await ctx.join(ctx.clients[0], next.code)
    await ctx.join(ctx.clients[1], next.code)
    await until('started', () => view(ctx.clients[0]).phase === 'playing')
    const versionBefore = (await row(next.matchId)).state_version
    for (const seat of [0, 1] as const) {
      expect(await ctx.clients[seat].socket.emitWithAck('card:flip', { matchId: ctx.matchId, cardIndex: 0 })).toEqual({ ok: false, error: 'stale-match' })
    }
    expect((await row(next.matchId)).state_version).toBe(versionBefore)
    expect(view(ctx.clients[0]).board.every(card => card.state === 'down')).toBe(true)
  })

  it('rematchRespectsQuotaForBothIdentities: a player with another match in progress or reserved blocks the rematch', async () => {
    const ctx = await finishedMatch()
    const third = await guest(ctx.server, 'Cuarto')
    const reserveElsewhere = async (who: Guest) => {
      const made = await ctx.server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(third.cookie), payload: { difficulty: 'easy' } })
      const { matchId } = createMatchResponseSchema.parse(made.json())
      await database.pool.query('insert into match_players (match_id, seat, user_id) values ($1, 1, $2)', [matchId, who.id])
      return matchId
    }
    const free = (matchId: string) => database.pool.query('delete from match_players where match_id = $1 and seat = 1', [matchId])
    const quota = { ok: false, error: 'quota-exceeded', limit: { kind: 'active-matches', max: 1 } }

    await ctx.request(0)
    const offerId = await offerOf(ctx)
    for (const blocked of [ctx.guests[1], ctx.guests[0]]) {
      const held = await reserveElsewhere(blocked)
      expect(await ctx.respond(1, offerId, true)).toEqual(quota)
      expect(await ctx.successors()).toHaveLength(0)
      await free(held)
    }
    const ok = await ctx.respond(1, offerId, true)
    expect(ok.ok && ok.next).toBeTruthy()
  })

  /** The rematch accepted, and the successor's code. */
  const accepted = async (ctx: Finished) => {
    await ctx.request(0)
    const ack = await ctx.respond(1, await offerOf(ctx), true)
    if (!ack.ok || !ack.next) throw new Error('no successor')
    return ack.next
  }
  const http = (ctx: Finished, who: 0 | 1, code: string, action: 'cancel' | 'release') =>
    ctx.server.app.inject({ method: 'POST', url: `/api/matches/${code}/${action}`, headers: writeHeaders(ctx.guests[who].cookie), payload: {} })

  it('the successor belongs to the two players: a stranger is refused even when a seat is free', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    const stranger = await connect(ctx.server, await guest(ctx.server, 'Tercero'))
    expect(await ctx.join(stranger, next.code).catch(() => null)).toEqual({ ok: false, error: 'full' })
    await database.pool.query('delete from match_players where match_id = $1 and seat = 1', [next.matchId]) // a seat that is free
    expect(await ctx.join(stranger, next.code).catch(() => null)).toEqual({ ok: false, error: 'full' })
  })

  it('a player releasing the successor over HTTP cancels it instead of freeing the seat', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    expect((await http(ctx, 1, next.code, 'release')).statusCode).toBe(200)
    expect(await row(next.matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'creator-cancelled' })
    expect((await database.pool.query('select count(*)::int as n from match_players where match_id = $1', [next.matchId])).rows[0].n).toBe(2)
  })

  it('the second player leaving the successor room before it starts cancels it for both', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    await ctx.join(ctx.clients[1], next.code)
    expect(await ctx.clients[1].socket.emitWithAck('room:leave', { matchId: next.matchId })).toEqual({ ok: true })
    expect(await row(next.matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'creator-cancelled' })
    // The other player, coming to the successor, finds how it ended.
    expect(await ctx.join(ctx.clients[0], next.code)).toMatchObject({ ok: true, seat: 0 })
    await until('told', () => view(ctx.clients[0]).phase === 'cancelled')
  })

  it('the creator cancelling the successor over HTTP cancels it', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    expect((await http(ctx, 0, next.code, 'cancel')).statusCode).toBe(200)
    expect((await row(next.matchId)).status).toBe('cancelled')
  })

  it('a waiting successor counts as the active match of both players, in either order', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    // Order 1: the successor exists, then each player tries to take another match.
    const another = await guest(ctx.server, 'Cuarto')
    const made = await ctx.server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(another.cookie), payload: { difficulty: 'easy' } })
    const elsewhere = createMatchResponseSchema.parse(made.json())
    for (const who of [0, 1] as const) {
      const create = await ctx.server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(ctx.guests[who].cookie), payload: { difficulty: 'easy' } })
      expect(create.statusCode).toBe(409)
      expect(create.json()).toMatchObject({ error: 'quota-exceeded', limit: { kind: 'active-matches' } })
      const joiner = await connect(ctx.server, ctx.guests[who])
      expect(await ctx.join(joiner, elsewhere.code)).toMatchObject({ ok: false, error: 'quota-exceeded' })
    }
    expect((await row(next.matchId)).status).toBe('waiting')
  })

  it('an acceptance that is waiting on the database when a player leaves creates nothing', async () => {
    const ctx = await finishedMatch()
    await ctx.request(0)
    const offerId = await offerOf(ctx)
    const holder = await lockHolder(database, 'select 1 from matches where id = $1 for update', [ctx.matchId])
    try {
      const accepting = ctx.respond(1, offerId, true)
      await holder.blockedByHolder()
      const id = ctx.clients[0].socket.id!
      ctx.clients[0].socket.close()
      await until('the server saw the player leave', () => !ctx.server.realtime.io.sockets.sockets.has(id))
      await holder.release()
      expect(await accepting).toEqual({ ok: false, error: 'not-available' })
    } finally {
      await holder.release()
    }
    expect(await ctx.successors()).toHaveLength(0)
    await until('the offer is cancelled', () => view(ctx.clients[1]).rematch.state === 'cancelled')
  })

  it('an offer past its 30 s cannot be accepted even if its timer has not run yet', async () => {
    const ctx = await finishedMatch()
    await ctx.request(0)
    const offerId = await offerOf(ctx)
    // The room's queue is busy with a join that waits on a lock; the acceptance queues behind it, the clock passes the
    // deadline, and the expiry task queues behind the acceptance.
    const stranger = await guest(ctx.server, 'Tercero')
    const holder = await lockHolder(database, 'select 1 from session where user_id = $1 for update', [stranger.id])
    try {
      const blocker = await connect(ctx.server, stranger)
      void ctx.join(blocker).catch(() => undefined)
      await holder.blockedByHolder()
      const accepting = ctx.respond(1, offerId, true)
      // Packets of one socket are handled in order: once this stale command is answered, the acceptance is in the queue.
      await ctx.clients[1].socket.emitWithAck('room:leave', { matchId: randomUUID() })
      ctx.clock.advance(REMATCH_OFFER_TTL_MS)
      await holder.release()
      expect(await accepting).toEqual({ ok: false, error: 'stale-offer' })
    } finally {
      await holder.release()
    }
    expect(await ctx.successors()).toHaveLength(0)
    await until('expired', () => view(ctx.clients[0]).rematch.state === 'expired')
  })

  it('a player who comes back through another process still sees the accepted rematch and can follow it', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    const other = await startServer(database, { autostart: true })
    servers.push(other)
    const back = await connect(other, ctx.guests[0])
    expect(await ctx.join(back)).toMatchObject({ ok: true })
    await until('the accepted state', () => view(back)?.rematch.state === 'accepted')
    expect(view(back).rematch.next).toEqual(next)
    // The successor is served by its owner.
    const follower = await connect(ctx.server, ctx.guests[0])
    expect(await ctx.join(follower, next.code)).toMatchObject({ ok: true, seat: 0 })
  })

  it('either player leaving the waiting successor cancels it', async () => {
    for (const leaver of [0, 1] as const) {
      const ctx = await finishedMatch()
      const next = await accepted(ctx)
      await ctx.join(ctx.clients[leaver], next.code)
      expect(await ctx.clients[leaver].socket.emitWithAck('room:leave', { matchId: next.matchId })).toEqual({ ok: true })
      expect(await row(next.matchId)).toMatchObject({ status: 'cancelled', cancel_reason: 'creator-cancelled' })
    }
  })

  it('an acceptance is judged once more as the last step before it commits', async () => {
    let reached: () => void = () => undefined
    let proceed: () => void = () => undefined
    const atCheck = new Promise<void>(resolve => (reached = resolve))
    const ctx = await finishedMatch({ afterRematchValidation: () => new Promise<void>(resolve => { reached(); proceed = resolve }) })
    await ctx.request(0)
    const offerId = await offerOf(ctx)
    const accepting = ctx.respond(1, offerId, true)
    await atCheck // the first check passed; the insert is next
    const id = ctx.clients[0].socket.id!
    ctx.clients[0].socket.close()
    await until('the server saw the player leave', () => !ctx.server.realtime.io.sockets.sockets.has(id))
    proceed()
    expect(await accepting).toEqual({ ok: false, error: 'not-available' })
    expect(await ctx.successors()).toHaveLength(0)
  })

  it('a finished match rebuilt without its game says the rematch is unavailable', async () => {
    const ctx = await finishedMatch()
    ctx.clients[0].socket.close()
    ctx.clients[1].socket.close()
    ctx.clock.advance(5 * 60_000 + 1)
    await until('forgotten', () => !ctx.server.realtime.hasGame(ctx.code))
    const back = await ctx.reconnect(1)
    expect(view(back).rematch).toEqual({ state: 'unavailable' })
    const other = await startServer(database, { autostart: true })
    servers.push(other)
    const elsewhere = await connect(other, ctx.guests[0])
    await ctx.join(elsewhere)
    await until('the finished view', () => view(elsewhere)?.phase === 'finished')
    expect(view(elsewhere).rematch).toEqual({ state: 'unavailable' })
  })

  it('an offer made near the retention boundary is not erased before it ends', async () => {
    const ctx = await finishedMatch()
    ctx.clock.advance(290_000)
    await ctx.request(0)
    const offerId = await offerOf(ctx)
    ctx.clock.advance(11_000) // the retention time passes while the offer is open
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(true)
    expect(view(ctx.clients[1]).rematch.state).toBe('offered')
    const ack = await ctx.respond(1, offerId, true)
    expect(ack.ok && ack.next).toBeTruthy()
    await until('dropped once the offer ended', () => !ctx.server.realtime.hasGame(ctx.code))
  })

  it('an offer that ends by expiring is published before the game is dropped', async () => {
    const ctx = await finishedMatch()
    ctx.clock.advance(290_000)
    await ctx.request(0)
    await offerOf(ctx)
    ctx.clock.advance(REMATCH_OFFER_TTL_MS)
    // Both are told it expired, then (the retention was due) that the rematch is unavailable.
    for (const client of ctx.clients) await until('unavailable', () => view(client).rematch.state === 'unavailable')
    for (const client of ctx.clients) expect(history(client)).toEqual(expect.arrayContaining(['offered', 'expired', 'unavailable']))
    expect(history(ctx.clients[0]).indexOf('expired')).toBeLessThan(history(ctx.clients[0]).indexOf('unavailable'))
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(false)
  })

  it('a process that lost the lease of the waiting successor cannot cancel it by a leave', async () => {
    const ctx = await finishedMatch()
    const next = await accepted(ctx)
    await ctx.join(ctx.clients[0], next.code)
    await database.pool.query(`update matches set lease_expires_at = now() - interval '1 second' where id = $1`, [next.matchId])
    expect(await ctx.clients[0].socket.emitWithAck('room:leave', { matchId: next.matchId })).toEqual({ ok: false, error: 'stale-match' })
    expect((await row(next.matchId)).status).toBe('waiting')
  })

  it('a late request that finds a lapsed offer replaces it with a new one even when the retention is due', async () => {
    const ctx = await finishedMatch()
    ctx.clock.advance(290_000)
    await ctx.request(0)
    await offerOf(ctx)
    ctx.clock.advance(11_000) // the retention is due while the first offer is open
    const stranger = await guest(ctx.server, 'Tercero')
    const holder = await lockHolder(database, 'select 1 from session where user_id = $1 for update', [stranger.id])
    try {
      void ctx.join(await connect(ctx.server, stranger)).catch(() => undefined) // keeps the room's queue busy
      await holder.blockedByHolder()
      const asking = ctx.request(1)
      await ctx.clients[1].socket.emitWithAck('room:leave', { matchId: randomUUID() }) // the request is in the queue
      ctx.clock.advance(20_000) // the first offer lapses; its timer queues behind the request
      await holder.release()
      expect(await asking).toEqual({ ok: true, next: null })
    } finally {
      await holder.release()
    }
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(true)
    await until('a new offer', () => view(ctx.clients[0]).rematch.state === 'offered')
    const ack = await ctx.respond(0, view(ctx.clients[0]).rematch.offerId!, true)
    expect(ack.ok && ack.next).toBeTruthy()
  })

  it('the game is dropped only after the end of the offer was published, even if the first publication fails', async () => {
    let armed = false
    let failed = false
    const ctx = await finishedMatch({ beforeStatePublish: async () => { if (armed) { armed = false; failed = true; throw new Error('publish blip') } } })
    ctx.clock.advance(290_000)
    await ctx.request(0)
    await offerOf(ctx)
    ctx.clock.advance(11_000) // retention due
    armed = true
    ctx.clock.advance(20_000) // the offer expires; its publication fails
    await until('the publication failed', () => failed)
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(true)
    for (const client of ctx.clients) expect(view(client).rematch.state).toBe('offered') // nobody was told yet
    await until('told and dropped', () => { ctx.clock.advance(1_000); return ctx.clients.every(client => view(client).rematch.state === 'unavailable') && !ctx.server.realtime.hasGame(ctx.code) })
    for (const client of ctx.clients) expect(history(client)).toContain('expired') // the end of the offer was published first
  })

  it('a retry of the end of an offer never deletes a newer open offer', async () => {
    let armed = false
    let failed = false
    const ctx = await finishedMatch({ beforeStatePublish: async () => { if (armed) { armed = false; failed = true; throw new Error('publish blip') } } })
    ctx.clock.advance(290_000)
    await ctx.request(0)
    await offerOf(ctx)
    ctx.clock.advance(11_000) // retention due
    armed = true
    ctx.clock.advance(20_000) // the offer expires; its publication fails
    await until('the publication failed', () => failed)
    // Before the retry, somebody makes a fresh offer: the old retry must not take the game away from it.
    expect(await ctx.request(1)).toEqual({ ok: true, next: null })
    const fresh = view(ctx.clients[0]).rematch
    await until('the retry and the new offer settled', () => { ctx.clock.advance(1_000); return view(ctx.clients[0]).rematch.state === 'offered' })
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(true)
    const ack = await ctx.respond(0, view(ctx.clients[0]).rematch.offerId!, true)
    expect(ack.ok && ack.next).toBeTruthy()
    expect(fresh).toBeDefined()
  })

  it('when the room is forgotten after the retention, both players are told the rematch is unavailable', async () => {
    const ctx = await finishedMatch()
    ctx.clock.advance(5 * 60_000 + 1)
    for (const client of ctx.clients) await until('unavailable', () => view(client).rematch.state === 'unavailable')
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(false)
    expect(await ctx.request(0)).toEqual({ ok: false, error: 'not-available' })
  })

  it('an offer that ended across the retention leaves unavailable, not an invitation to ask again', async () => {
    const ctx = await finishedMatch()
    ctx.clock.advance(290_000)
    await ctx.request(0)
    await offerOf(ctx)
    ctx.clock.advance(11_000)
    ctx.clock.advance(20_000)
    for (const client of ctx.clients) await until('unavailable', () => view(client).rematch.state === 'unavailable')
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(false)
  })
})
