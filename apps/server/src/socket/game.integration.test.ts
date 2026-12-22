import { CARD_FACE_IDS, PAIRS_BY_DIFFICULTY, createDeck, createMatchResponseSchema, joinAckSchema, type GameCard } from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, writeHeaders } from '../integration/identityApp'
import {
  closed, connectClient, createManualClock, lockHolder, opened, recorder, seededRandom, startServer, until,
  type TestServer, type TestSocket,
} from '../integration/socketApp'
import { createAdmissionRepository } from './admission'
import type { RealtimeHooks } from './realtime'

// The game loop on the server (phase 5, PR 6a): start with both seats live, flips, pause, grace, inactivity,
// forfeit and the result saved before it is announced. Time is moved by hand and the deck is rebuilt from the seed.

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
type View = { phase: string; turn: number; you: number; board: { state: string; pairId?: number }[]; players: { moves: number; pairs: number; connected: boolean }[]; result: unknown; summary: { durationMs: number; totalMoves: number } | null; deadlines: Record<string, string | number>; forfeitCause: string | null; cancelReason: string | null; version: number }

const SEED = 7
/** The deck and first turn the server deals with this seed: deck first, then the turn. */
const dealt = () => {
  const random = seededRandom(SEED)
  const deck = createDeck(PAIRS_BY_DIFFICULTY.easy, CARD_FACE_IDS, random)
  const first = random() < 0.5 ? 0 : 1
  const pairs = new Map<number, number[]>()
  deck.forEach((card: GameCard, index: number) => pairs.set(card.pairId, [...(pairs.get(card.pairId) ?? []), index]))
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
const matchRow = async (matchId: string) => (await database.pool.query('select * from matches where id = $1', [matchId])).rows[0]

const setup = async (options: { hooks?: RealtimeHooks; startGame?: boolean; logger?: Parameters<typeof startServer>[1] extends infer O ? (O extends { logger?: infer L } ? L : never) : never } = {}) => {
  const clock = createManualClock()
  const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(SEED), ...(options.hooks && { hooks: options.hooks }), ...(options.logger && { logger: options.logger }) })
  servers.push(server)
  const guests = [await guest(server, 'Cris'), await guest(server, 'Otro')]
  const response = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(guests[0]!.cookie), payload: { difficulty: 'easy' } })
  const { code, matchId } = createMatchResponseSchema.parse(response.json())
  const join = async (client: Client) => joinAckSchema.parse(await client.socket.emitWithAck('room:join', { code }))
  const clients = [await connect(server, guests[0]!), await connect(server, guests[1]!)] as [Client, Client]
  const deal = dealt()
  const ctx = {
    clock, server, guests, code, matchId, clients, deal, join,
    flip: (seat: 0 | 1, cardIndex: number) => clients[seat].socket.emitWithAck('card:flip', { matchId, cardIndex }),
    /** The seat on turn flips both cards of a pair. */
    takePair: async (seat: 0 | 1, pair: number[]) => {
      expect(await ctx.flip(seat, pair[0]!)).toEqual({ ok: true })
      expect(await ctx.flip(seat, pair[1]!)).toEqual({ ok: true })
    },
    reconnect: async (seat: 0 | 1) => {
      const client = await connect(server, guests[seat]!)
      expect(await join(client)).toMatchObject({ ok: true, seat })
      clients[seat] = client
      return client
    },
  }
  if (options.startGame !== false) {
    await join(clients[0])
    await join(clients[1])
    await until('the match started', () => view(clients[0])?.phase === 'playing')
  }
  return ctx
}
type Ctx = Awaited<ReturnType<typeof setup>>
const idle = (ctx: Ctx) => (ctx.deal.first === 0 ? 1 : 0) as 0 | 1

describe('starting', () => {
  it('flipBeforeOpponentJoinsIsRejected: a seated creator alone cannot flip, and nothing starts', async () => {
    const ctx = await setup({ startGame: false })
    await ctx.join(ctx.clients[0])
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' })
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
    // Seated is not enough: the challenger has a seat but no live connection.
    await database.pool.query('insert into match_players (match_id, seat, user_id) values ($1, 1, $2)', [ctx.matchId, ctx.guests[1]!.id])
    ctx.server.roomEvents.emit(ctx.code)
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' })
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
  })

  it('starts when both seats are live: deals the deck, draws the turn, snapshots nicknames and sends hidden boards', async () => {
    const ctx = await setup()
    const row = await matchRow(ctx.matchId)
    expect(row).toMatchObject({ status: 'playing', owner_instance: ctx.server.instanceId })
    expect(row.started_at).not.toBeNull()
    const nicknames = (await database.pool.query('select nickname from match_players where match_id = $1 order by seat', [ctx.matchId])).rows
    expect(nicknames.map(r => r.nickname)).toEqual(['Cris', 'Otro'])
    for (const client of ctx.clients) {
      const state = view(client)
      expect(state.board).toHaveLength(16)
      expect(state.board.every(card => card.state === 'down' && card.pairId === undefined)).toBe(true)
      expect(state.turn).toBe(ctx.deal.first)
    }
  })

  it('a player lost while the claim is in flight never starts the match: it stays waiting until they are back', async () => {
    let release: () => void = () => undefined
    let reached: () => void = () => undefined
    const atClaim = new Promise<void>(resolve => (reached = resolve))
    let held = true
    const ctx = await setup({ startGame: false, hooks: { beforeClaim: () => (held ? new Promise<void>(resolve => { reached(); release = resolve }) : Promise.resolve()) } })
    await ctx.join(ctx.clients[0])
    const joining = ctx.join(ctx.clients[1]).catch(() => undefined) // its own ack is lost with its connection
    await atClaim
    const id = ctx.clients[1].socket.id!
    ctx.clients[1].socket.close()
    await until('the server saw the player leave', () => !ctx.server.realtime.io.sockets.sockets.has(id))
    held = false
    release()
    await joining
    // Nothing started: no playing row, no game, no grace that could forfeit anybody.
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' })
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(false)
    ctx.clock.advance(5 * 60_000)
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' })
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
    // When the player comes back, the match starts normally.
    await ctx.reconnect(1)
    await until('started', () => view(ctx.clients[0]).phase === 'playing')
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
  })

  it('a disconnect while the claim waits on the database also leaves the match waiting', async () => {
    let claims = 0
    const ctx = await setup({ startGame: false, hooks: { beforeClaim: async () => void claims++ } })
    await ctx.join(ctx.clients[0])
    // Admission goes through; only the claim reads the players with a lock, so that is where it waits.
    const holder = await lockHolder(database, 'select 1 from match_players where match_id = $1 for update', [ctx.matchId])
    try {
      const joining = ctx.join(ctx.clients[1]).catch(() => undefined)
      await holder.blockedByHolder() // the claim is waiting inside its transaction
      const id = ctx.clients[1].socket.id!
      ctx.clients[1].socket.close()
      await until('the server saw the player leave', () => !ctx.server.realtime.io.sockets.sockets.has(id))
      await holder.release()
      await joining
    } finally {
      await holder.release()
    }
    // The ack of the lost player is gone with its connection, so the room queue is the barrier: this flip runs after the start attempt.
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' })
    expect(claims).toBe(1) // the claim did run, and was refused
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
    expect(ctx.server.realtime.hasGame(ctx.code)).toBe(false)
  })

  it('does not start when the common catalog is too small, and says why', async () => {
    const clock = createManualClock()
    const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(SEED) })
    servers.push(server)
    const [a, b] = [await guest(server, 'Cris'), await guest(server, 'Otro')]
    const made = await server.app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(a.cookie), payload: { difficulty: 'easy' } })
    const { code, matchId } = createMatchResponseSchema.parse(made.json())
    const small = connectClient(server, { cookie: b.cookie, auth: { protocolVersion: 1, cardFaceIds: CARD_FACE_IDS.slice(0, 3) } })
    sockets.push(small)
    await opened(small)
    const host = await connect(server, a)
    await host.socket.emitWithAck('room:join', { code })
    await small.emitWithAck('room:join', { code })
    await until('a blocked state', () => (host.rec.states().at(-1) as unknown as { startBlockedReason: string | null })?.startBlockedReason === 'catalog-insufficient')
    expect((await matchRow(matchId)).status).toBe('waiting')
  })
})

describe('playing', () => {
  it('flipOutOfTurnIsRejected', async () => {
    const ctx = await setup()
    expect(await ctx.flip(idle(ctx), ctx.deal.pairs[0]![0]!)).toEqual({ ok: false, error: 'not-your-turn' })
    expect(await ctx.flip(ctx.deal.first, ctx.deal.pairs[0]![0]!)).toEqual({ ok: true })
  })

  it('flipWhilePausedIsRejected: the player who is not on turn leaves and the board pauses', async () => {
    const ctx = await setup()
    ctx.clients[idle(ctx)].socket.close()
    await until('paused', () => view(ctx.clients[ctx.deal.first]).phase === 'paused')
    expect(await ctx.flip(ctx.deal.first, ctx.deal.pairs[0]![0]!)).toEqual({ ok: false, error: 'paused' })
    expect(view(ctx.clients[ctx.deal.first]).deadlines.graceEndsAt).toBeDefined()
  })

  it('mismatchResolvesWhilePaused: the pending mismatch is covered after 900 ms even though the match is paused', async () => {
    const ctx = await setup()
    const [a, b] = [ctx.deal.pairs[0]![0]!, ctx.deal.pairs[1]![0]!]
    expect(await ctx.flip(ctx.deal.first, a)).toEqual({ ok: true })
    expect(await ctx.flip(ctx.deal.first, b)).toEqual({ ok: true })
    await until('resolving', () => view(ctx.clients[ctx.deal.first]).phase === 'resolving')
    ctx.clients[idle(ctx)].socket.close()
    await until('paused with the pair up', () => view(ctx.clients[ctx.deal.first]).phase === 'paused')
    ctx.clock.advance(900)
    await until('covered and turn passed', () => view(ctx.clients[ctx.deal.first]).board.every(card => card.state === 'down') && view(ctx.clients[ctx.deal.first]).turn === idle(ctx))
    expect(view(ctx.clients[ctx.deal.first]).phase).toBe('paused')
  })

  it('plays a full game to a win, saves it, and no payload carries a hidden face', async () => {
    const ctx = await setup()
    const winner = ctx.deal.first
    for (const pair of ctx.deal.pairs) await ctx.takePair(winner, pair)
    await until('finished', () => ctx.clients.every(c => view(c).phase === 'finished'))
    const row = await matchRow(ctx.matchId)
    expect(row).toMatchObject({ status: 'finished', end_reason: 'completed', forfeit_cause: null, total_moves: 8 })
    const players = (await database.pool.query('select seat, moves, pairs, outcome from match_players where match_id = $1 order by seat', [ctx.matchId])).rows
    expect(players[winner]).toMatchObject({ moves: 8, pairs: 8, outcome: 'win' })
    expect(players[idle(ctx)]).toMatchObject({ moves: 0, pairs: 0, outcome: 'loss' })
    for (const client of ctx.clients) {
      expect(client.rec.named('match:finished')).toEqual([{ name: 'match:finished', payload: { matchId: ctx.matchId, result: { kind: 'win', winner, reason: 'completed' }, totalMoves: 8, durationMs: 0 } }])
      for (const state of client.rec.states() as unknown as View[]) {
        for (const card of state.board) if (card.state === 'down') expect(Object.keys(card)).toEqual(['state'])
      }
    }
  })

  it('plays a draw: four pairs each', async () => {
    const ctx = await setup()
    const [first, second] = [ctx.deal.first, idle(ctx)]
    const pairs = ctx.deal.pairs
    for (const pair of pairs.slice(0, 4)) await ctx.takePair(first, pair)
    // The first player misses on purpose, the turn passes after the mismatch delay.
    await ctx.flip(first, pairs[4]![0]!)
    await ctx.flip(first, pairs[5]![0]!)
    await until('resolving', () => view(ctx.clients[first]).phase === 'resolving')
    ctx.clock.advance(900)
    await until('second on turn', () => view(ctx.clients[first]).turn === second && view(ctx.clients[first]).phase === 'playing')
    for (const pair of pairs.slice(4)) await ctx.takePair(second, pair)
    await until('finished', () => ctx.clients.every(c => view(c).phase === 'finished'))
    expect((await matchRow(ctx.matchId)).status).toBe('finished')
    expect(view(ctx.clients[0]).result).toEqual({ kind: 'draw' })
    const outcomes = (await database.pool.query('select outcome from match_players where match_id = $1', [ctx.matchId])).rows
    expect(outcomes.map(r => r.outcome)).toEqual(['draw', 'draw'])
  })

  it('durationIgnoresWaitingTime: counts from the first valid flip and leaves the pause out', async () => {
    const ctx = await setup({ startGame: false })
    await ctx.join(ctx.clients[0])
    ctx.clock.advance(40_000) // the creator waits alone
    await ctx.join(ctx.clients[1])
    await until('started', () => view(ctx.clients[0])?.phase === 'playing')
    ctx.clock.advance(100_000) // both sit there before the first flip
    const first = ctx.deal.first
    const [p0, ...rest] = ctx.deal.pairs
    expect(await ctx.flip(first, p0![0]!)).toEqual({ ok: true }) // first valid flip
    ctx.clock.advance(10_000)
    ctx.clients[idle(ctx)].socket.close()
    await until('paused', () => view(ctx.clients[first]).phase === 'paused')
    ctx.clock.advance(30_000)
    await ctx.reconnect(idle(ctx))
    await until('resumed', () => view(ctx.clients[first]).phase === 'playing')
    ctx.clock.advance(5_000)
    expect(await ctx.flip(first, p0![1]!)).toEqual({ ok: true })
    for (const pair of rest) await ctx.takePair(first, pair)
    await until('finished', () => view(ctx.clients[first]).phase === 'finished')
    expect((await matchRow(ctx.matchId)).duration_ms).toBe(15_000)
    expect(view(ctx.clients[first]).summary).toEqual({ durationMs: 15_000, totalMoves: 8 })
  })
})

describe('presence and forfeit', () => {
  it('a mismatch covered during a pause does not push the inactivity deadline forward', async () => {
    const ctx = await setup()
    const [taker, next] = [ctx.deal.first, idle(ctx)]
    await ctx.flip(taker, ctx.deal.pairs[0]![0]!)
    await ctx.flip(taker, ctx.deal.pairs[1]![0]!)
    await until('resolving', () => view(ctx.clients[taker]).phase === 'resolving')
    ctx.clients[next].socket.close() // the player who will be on turn goes away
    await until('paused', () => view(ctx.clients[taker]).phase === 'paused')
    ctx.clock.advance(900) // covered while paused
    await until('turn passed', () => view(ctx.clients[taker]).turn === next)
    ctx.clock.advance(10_000)
    await ctx.reconnect(next)
    await until('resumed', () => view(ctx.clients[taker]).phase === 'playing')
    // The count starts again at the reconnection: 180 s later, not a moment more.
    ctx.clock.advance(179_900)
    expect(await ctx.join(ctx.clients[next])).toMatchObject({ ok: true })
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
    ctx.clock.advance(100)
    await until('forfeit', async () => (await matchRow(ctx.matchId)).status === 'finished')
    expect(await matchRow(ctx.matchId)).toMatchObject({ forfeit_cause: 'inactivity' })
  })

  it('reconnectBeforeDeadlineWinsQueue: a reconnection queued before the grace expiry keeps the match', async () => {
    const ctx = await setup()
    const away = idle(ctx)
    ctx.clients[away].socket.close()
    await until('paused', () => view(ctx.clients[ctx.deal.first]).phase === 'paused')
    // The reconnection is in the room queue (waiting on its session) when the grace period runs out.
    const holder = await lockHolder(database, 'select 1 from session where user_id = $1 for update', [ctx.guests[away]!.id])
    try {
      const back = await connect(ctx.server, ctx.guests[away]!)
      const joining = ctx.join(back)
      await holder.blockedByHolder()
      ctx.clock.advance(61_000)
      await holder.release()
      expect(await joining).toMatchObject({ ok: true, seat: away })
      ctx.clients[away] = back
    } finally {
      await holder.release()
    }
    // This flip is queued after the expiry task: it works only if nobody was forfeited.
    expect(await ctx.flip(ctx.deal.first, ctx.deal.pairs[0]![0]!)).toEqual({ ok: true })
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
  })

  it('a grace period that runs out forfeits the absent player', async () => {
    const ctx = await setup()
    const away = idle(ctx)
    ctx.clients[away].socket.close()
    await until('paused', () => view(ctx.clients[ctx.deal.first]).phase === 'paused')
    ctx.clock.advance(60_000)
    await until('finished', () => view(ctx.clients[ctx.deal.first]).phase === 'finished')
    expect(await matchRow(ctx.matchId)).toMatchObject({ status: 'finished', end_reason: 'forfeit', forfeit_cause: 'disconnect' })
    expect(view(ctx.clients[ctx.deal.first]).result).toEqual({ kind: 'win', winner: ctx.deal.first, reason: 'forfeit' })
  })

  it('bothAbsentCancels: nobody back when the first period ends cancels without a result', async () => {
    const ctx = await setup()
    ctx.clients[0].socket.close()
    ctx.clients[1].socket.close()
    await until('both absent registered', () => ctx.server.realtime.absentSeats(ctx.code).length === 2)
    ctx.clock.advance(60_000)
    await until('cancelled', async () => (await matchRow(ctx.matchId)).status === 'cancelled')
    expect(await matchRow(ctx.matchId)).toMatchObject({ cancel_reason: 'both-absent', end_reason: null })
  })

  it('leaveForfeits: leaving a match in progress loses it at once', async () => {
    const ctx = await setup()
    const leaver = idle(ctx)
    expect(await ctx.clients[leaver].socket.emitWithAck('room:leave', { matchId: ctx.matchId })).toEqual({ ok: true })
    expect(await matchRow(ctx.matchId)).toMatchObject({ status: 'finished', end_reason: 'forfeit', forfeit_cause: 'leave' })
    await until('the rival sees the result', () => ctx.clients[ctx.deal.first].rec.named('match:finished').length === 1)
    expect(view(ctx.clients[ctx.deal.first]).result).toEqual({ kind: 'win', winner: ctx.deal.first, reason: 'forfeit' })
  })

  it('inactivityStopsDuringPause: the idle count freezes while paused and forfeits the player on turn at 3 minutes', async () => {
    const ctx = await setup()
    ctx.clock.advance(100_000) // 100 s without a flip, before the warning
    const away = idle(ctx)
    ctx.clients[away].socket.close()
    await until('paused', () => view(ctx.clients[ctx.deal.first]).phase === 'paused')
    ctx.clock.advance(50_000)
    await ctx.reconnect(away)
    await until('resumed', () => view(ctx.clients[ctx.deal.first]).phase === 'playing')
    ctx.clock.advance(79_000) // 179 s of idle time, not 229
    // An idempotent join goes through the room queue after any timer task: it is the barrier for "nothing happened".
    expect(await ctx.join(ctx.clients[away])).toMatchObject({ ok: true })
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
    ctx.clock.advance(2_000)
    await until('finished', () => view(ctx.clients[away]).phase === 'finished')
    expect(await matchRow(ctx.matchId)).toMatchObject({ end_reason: 'forfeit', forfeit_cause: 'inactivity' })
    expect(view(ctx.clients[away]).result).toEqual({ kind: 'win', winner: away, reason: 'forfeit' })
  })
})

describe('the result', () => {
  const playToLastFlip = async (ctx: Ctx) => {
    const winner = ctx.deal.first
    const pairs = ctx.deal.pairs
    for (const pair of pairs.slice(0, -1)) await ctx.takePair(winner, pair)
    const last = pairs.at(-1)!
    expect(await ctx.flip(winner, last[0]!)).toEqual({ ok: true })
    return { winner, last }
  }

  it('resultSavedBeforeBroadcast: nothing is announced until the result is committed', async () => {
    let release: () => void = () => undefined
    let reached: () => void = () => undefined
    const atSave = new Promise<void>(resolve => (reached = resolve))
    const ctx = await setup({ hooks: { beforeResultPersist: () => new Promise<void>(resolve => { reached(); release = resolve }) } })
    const { winner, last } = await playToLastFlip(ctx)
    const versionBefore = (await matchRow(ctx.matchId)).state_version
    const finalFlip = ctx.flip(winner, last[1]!)
    await atSave
    // Publishing bumps the match version in the database, so this is an exact check that nothing went out yet.
    expect((await matchRow(ctx.matchId)).state_version).toBe(versionBefore)
    // The save has not happened: no client may have been told the result, and the row is still in progress.
    for (const client of ctx.clients) {
      expect(client.rec.named('match:finished')).toEqual([])
      expect(view(client).phase).not.toBe('finished')
    }
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
    // A flip that arrives meanwhile waits in the room queue and is refused once the match is over.
    const late = ctx.flip(winner, 0)
    release()
    expect(await finalFlip).toEqual({ ok: true })
    expect(await late).toEqual({ ok: false, error: 'invalid' })
    await until('announced', () => ctx.clients.every(client => client.rec.named('match:finished').length === 1))
    expect((await matchRow(ctx.matchId)).status).toBe('finished')
  })

  it('resultRetryIsIdempotent: a commit whose answer was lost is retried and announced once', async () => {
    const repository = createAdmissionRepository({ db: database.db })
    let attempts = 0
    const ctx = await setup({ hooks: { afterResultCommitted: async () => { if (attempts++ === 0) throw new Error('connection lost after commit') } } })
    const { winner, last } = await playToLastFlip(ctx)
    const finalFlip = ctx.flip(winner, last[1]!)
    await until('retried', () => { ctx.clock.advance(1_000); return attempts >= 2 })
    expect(await finalFlip).toEqual({ ok: true })
    for (const client of ctx.clients) expect(client.rec.named('match:finished')).toHaveLength(1)
    expect((await matchRow(ctx.matchId)).status).toBe('finished')
    // Saving the same result again changes nothing.
    const again = await repository.finishMatch({
      matchId: ctx.matchId, instanceId: ctx.server.instanceId, result: { kind: 'win', winner, reason: 'completed' }, forfeitCause: null,
      players: winner === 0 ? [{ moves: 8, pairs: 8 }, { moves: 0, pairs: 0 }] : [{ moves: 0, pairs: 0 }, { moves: 8, pairs: 8 }],
      totalMoves: 8,
      durationMs: 0,
    })
    expect(again).toMatchObject({ ok: true })
    expect((await database.pool.query('select count(*)::int as n from matches where status = \'finished\'')).rows[0].n).toBe(1)
  })

  it('after three failed saves the match is cancelled and no result is ever announced', async () => {
    const ctx = await setup({ hooks: { beforeResultPersist: async () => { throw new Error('database down') } } })
    const { winner, last } = await playToLastFlip(ctx)
    const finalFlip = ctx.flip(winner, last[1]!)
    await until('cancelled', async () => { ctx.clock.advance(5_000); return (await matchRow(ctx.matchId)).status === 'cancelled' })
    await finalFlip
    expect(await matchRow(ctx.matchId)).toMatchObject({ cancel_reason: 'persistence-failure', end_reason: null })
    await until('told', () => ctx.clients.every(client => view(client).cancelReason === 'persistence-failure'))
    for (const client of ctx.clients) expect(client.rec.named('match:finished')).toEqual([])
  })

  it('a cancellation that fails is kept and retried: the match stays closed until the database confirms it', async () => {
    let attempts = 0
    const ctx = await setup({ hooks: { beforeCancel: async () => { if (attempts++ === 0) throw new Error('database down') } } })
    ctx.clients[0].socket.close()
    ctx.clients[1].socket.close()
    await until('both absent registered', () => ctx.server.realtime.absentSeats(ctx.code).length === 2)
    ctx.clock.advance(60_000)
    await until('the first cancellation failed', () => attempts >= 1)
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
    expect(ctx.server.realtime.absentSeats(ctx.code)).toEqual([0, 1]) // the match is still known, not playable
    await until('cancelled by the retry', async () => { ctx.clock.advance(1_000); return (await matchRow(ctx.matchId)).status === 'cancelled' })
    expect(await matchRow(ctx.matchId)).toMatchObject({ cancel_reason: 'both-absent' })
    await until('forgotten once confirmed', () => ctx.server.realtime.absentSeats(ctx.code).length === 0)
  })

  it('when every answer of the save was lost, the committed result is announced instead of a cancellation', async () => {
    const ctx = await setup({ hooks: { afterResultCommitted: async () => { throw new Error('connection lost after commit') } } })
    const { winner, last } = await playToLastFlip(ctx)
    const finalFlip = ctx.flip(winner, last[1]!)
    await until('announced', () => { ctx.clock.advance(5_000); return ctx.clients.every(client => client.rec.named('match:finished').length === 1) })
    await finalFlip
    const row = await matchRow(ctx.matchId)
    expect(row.status).toBe('finished')
    for (const client of ctx.clients) {
      expect(client.rec.named('match:finished')[0]!.payload).toMatchObject({ matchId: ctx.matchId, totalMoves: 8, durationMs: row.duration_ms })
      expect(view(client).phase).toBe('finished')
      expect(view(client).cancelReason).toBeNull()
    }
  })

  it('a publish that fails after the result is saved is retried, and the result is announced once', async () => {
    let attempts = 0
    const ctx = await setup({ hooks: { beforeAnnounce: async () => { if (attempts++ === 0) throw new Error('database down while publishing') } } })
    const { winner, last } = await playToLastFlip(ctx)
    expect(await ctx.flip(winner, last[1]!)).toEqual({ ok: true })
    expect((await matchRow(ctx.matchId)).status).toBe('finished') // saved
    for (const client of ctx.clients) expect(client.rec.named('match:finished')).toEqual([])
    await until('announced by the retry', () => { ctx.clock.advance(1_000); return ctx.clients.every(client => client.rec.named('match:finished').length === 1) })
    for (const client of ctx.clients) expect(view(client).phase).toBe('finished')
    ctx.clock.advance(60_000)
    for (const client of ctx.clients) expect(client.rec.named('match:finished')).toHaveLength(1)
  })

  it('the same holds when the reconciliation after lost answers is what announces', async () => {
    let attempts = 0
    const ctx = await setup({
      hooks: { afterResultCommitted: async () => { throw new Error('lost') }, beforeAnnounce: async () => { if (attempts++ === 0) throw new Error('publish failed') } },
    })
    const { winner, last } = await playToLastFlip(ctx)
    const finalFlip = ctx.flip(winner, last[1]!)
    await until('announced', () => { ctx.clock.advance(5_000); return ctx.clients.every(client => client.rec.named('match:finished').length === 1) })
    await finalFlip
    expect((await matchRow(ctx.matchId)).status).toBe('finished')
  })

  it('a finished match keeps its result for a player who comes back after the room was forgotten', async () => {
    const ctx = await setup()
    const winner = ctx.deal.first
    for (const pair of ctx.deal.pairs) await ctx.takePair(winner, pair)
    await until('finished', () => ctx.clients.every(c => view(c).phase === 'finished'))
    ctx.clients[0].socket.close()
    ctx.clients[1].socket.close()
    ctx.clock.advance(5 * 60_000 + 1)
    await until('forgotten', () => !ctx.server.realtime.hasGame(ctx.code))
    const back = await ctx.reconnect(idle(ctx))
    const state = view(back)
    expect(state).toMatchObject({ phase: 'finished', result: { kind: 'win', winner, reason: 'completed' }, forfeitCause: null, summary: { durationMs: 0, totalMoves: 8 } })
    expect(state.players.map(p => [p.moves, p.pairs])).toEqual(winner === 0 ? [[8, 8], [0, 0]] : [[0, 0], [8, 8]])
  })

  it('after the room was forgotten a forfeit still shows who won and why', async () => {
    const ctx = await setup()
    const leaver = idle(ctx)
    expect(await ctx.clients[leaver].socket.emitWithAck('room:leave', { matchId: ctx.matchId })).toEqual({ ok: true })
    ctx.clients[ctx.deal.first].socket.close()
    ctx.clock.advance(5 * 60_000 + 1)
    await until('forgotten', () => !ctx.server.realtime.hasGame(ctx.code))
    const back = await ctx.reconnect(ctx.deal.first)
    expect(view(back)).toMatchObject({ phase: 'finished', forfeitCause: 'leave', result: { kind: 'win', winner: ctx.deal.first, reason: 'forfeit' } })
  })

  it('a start whose commit answer was lost still becomes a playable, finishable match', async () => {
    let calls = 0
    const ctx = await setup({ hooks: { afterStartCommit: async () => { if (calls++ === 0) throw new Error('answer lost after the start commit') } } })
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
    const winner = ctx.deal.first
    for (const pair of ctx.deal.pairs) await ctx.takePair(winner, pair)
    await until('finished', () => ctx.clients.every(c => view(c).phase === 'finished'))
    expect(await matchRow(ctx.matchId)).toMatchObject({ status: 'finished', end_reason: 'completed' })
  })

  it('a finished match can be recovered through another process', async () => {
    const ctx = await setup()
    const winner = ctx.deal.first
    for (const pair of ctx.deal.pairs) await ctx.takePair(winner, pair)
    await until('finished', () => ctx.clients.every(c => view(c).phase === 'finished'))
    // A new process (a deploy, a restart) serves the player who comes back: not the owner, and nothing to fence.
    const other = await startServer(database, { autostart: true })
    servers.push(other)
    const back = await connect(other, ctx.guests[winner]!)
    expect(await ctx.join(back)).toMatchObject({ ok: true, seat: winner })
    await until('the saved result', () => view(back)?.phase === 'finished')
    expect(view(back)).toMatchObject({ result: { kind: 'win', winner, reason: 'completed' }, summary: { totalMoves: 8 } })
    expect(back.socket.connected).toBe(true)
  })

  it('a transient publish failure after an accepted flip is acknowledged and the state arrives by retry', async () => {
    let armed = false
    const ctx = await setup({ hooks: { beforeStatePublish: async attempt => { if (armed && attempt === 0) { armed = false; throw new Error('database blip') } } } })
    armed = true
    const card = ctx.deal.pairs[0]![0]!
    expect(await ctx.flip(ctx.deal.first, card)).toEqual({ ok: true })
    expect(view(ctx.clients[ctx.deal.first]).board[card]!.state).toBe('down') // not published yet
    await until('the card shows up', () => { ctx.clock.advance(1_000); return view(ctx.clients[ctx.deal.first]).board[card]!.state === 'up' })
    expect(view(ctx.clients[idle(ctx)]).board[card]!.state).toBe('up')
  })

  it('a failed start is retried while both players stay, and the match starts without anybody rejoining', async () => {
    let claims = 0
    const ctx = await setup({ startGame: false, hooks: { beforeClaim: async () => { if (claims++ === 0) throw new Error('database down at the claim') } } })
    await ctx.join(ctx.clients[0])
    await ctx.join(ctx.clients[1])
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
    await until('started by the retry', () => { ctx.clock.advance(1_000); return view(ctx.clients[0])?.phase === 'playing' })
    expect((await matchRow(ctx.matchId)).status).toBe('playing')
    expect(claims).toBe(2)
  })

  it('the start retry stops when a player is no longer there', async () => {
    let claims = 0
    const ctx = await setup({ startGame: false, hooks: { beforeClaim: async () => { claims++; throw new Error('database down at the claim') } } })
    await ctx.join(ctx.clients[0])
    await ctx.join(ctx.clients[1])
    const id = ctx.clients[1].socket.id!
    ctx.clients[1].socket.close()
    await until('the server saw the player leave', () => !ctx.server.realtime.io.sockets.sockets.has(id))
    ctx.clock.advance(60_000)
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' }) // queue barrier: the retry task has run
    ctx.clock.advance(60_000)
    expect(await ctx.flip(0, 0)).toEqual({ ok: false, error: 'invalid' })
    expect(claims).toBe(1)
    expect((await matchRow(ctx.matchId)).status).toBe('waiting')
  })

  it('a cancellation whose publication fails once still reaches both players', async () => {
    let armed = false
    const ctx = await setup({
      hooks: { beforeResultPersist: async () => { throw new Error('database down') }, beforeStatePublish: async attempt => { if (armed && attempt === 0) { armed = false; throw new Error('blip') } } },
    })
    const { winner, last } = await playToLastFlip(ctx)
    armed = true
    const finalFlip = ctx.flip(winner, last[1]!)
    await until('cancelled and told', () => { ctx.clock.advance(5_000); return ctx.clients.every(client => view(client).cancelReason === 'persistence-failure') })
    await finalFlip
    expect((await matchRow(ctx.matchId)).status).toBe('cancelled')
  })

  describe('the log of how a match ends', () => {
    const capture = () => {
      const lines: Record<string, unknown>[] = []
      const logger = { logger: { level: 'info', stream: { write: (line: string) => void lines.push(JSON.parse(line)) } } }
      return { lines, logger: logger as never, named: (msg: string) => lines.filter(line => line.msg === msg) }
    }

    it('logs match.finished for a result and match.forfeit with its cause, with ids only', async () => {
      const log = capture()
      const ctx = await setup({ logger: log.logger })
      const leaver = idle(ctx)
      expect(await ctx.clients[leaver].socket.emitWithAck('room:leave', { matchId: ctx.matchId })).toEqual({ ok: true })
      expect(log.named('match.finished')).toEqual([expect.objectContaining({ matchId: ctx.matchId, level: 30 })])
      expect(log.named('match.forfeit')).toEqual([expect.objectContaining({ matchId: ctx.matchId, cause: 'leave' })])
      // Never the invitation code, a cookie or a URL (ADR-0018).
      const text = JSON.stringify(log.lines)
      expect(text).not.toContain(ctx.code)
      for (const guest of ctx.guests) expect(text).not.toContain(guest.cookie.split('=')[1]!.slice(0, 20))
    })

    it('logs a match played to the end without a forfeit', async () => {
      const log = capture()
      const ctx = await setup({ logger: log.logger })
      for (const pair of ctx.deal.pairs) await ctx.takePair(ctx.deal.first, pair)
      await until('finished', () => ctx.clients.every(c => view(c).phase === 'finished'))
      expect(log.named('match.finished')).toHaveLength(1)
      expect(log.named('match.forfeit')).toEqual([])
    })

    it('logs match.cancelled with its reason when both players are gone', async () => {
      const log = capture()
      const ctx = await setup({ logger: log.logger })
      ctx.clients[0].socket.close()
      ctx.clients[1].socket.close()
      await until('both absent registered', () => ctx.server.realtime.absentSeats(ctx.code).length === 2)
      ctx.clock.advance(60_000)
      await until('cancelled', () => log.named('match.cancelled').length === 1)
      expect(log.named('match.cancelled')[0]).toMatchObject({ matchId: ctx.matchId, reason: 'both-absent' })
      expect(JSON.stringify(log.lines)).not.toContain(ctx.code)
    })
  })
})
