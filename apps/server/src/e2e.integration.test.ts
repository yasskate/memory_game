import {
  CARD_FACE_IDS, PAIRS_BY_DIFFICULTY, createDeck, createMatchResponseSchema, featuresResponseSchema, joinAckSchema, matchFinishedSchema, matchPreviewSchema, rematchAckSchema, roomViewSchema,
} from '@memory-game/game'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from './integration/database'
import { WEB, cookieHeader, writeHeaders } from './integration/identityApp'
import { connectClient, createManualClock, opened, recorder, refusal, seededRandom, startServer, until, type TestServer, type TestSocket } from './integration/socketApp'

// The whole versus flow of phase 5 through the real surfaces: HTTP with real Better Auth cookies, two socket.io
// clients, and the throwaway Postgres. What each piece does is tested next to it; this is the one run that goes
// from an empty database to a played match and its rematch, and checks what no single piece can: that they agree.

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

const SEED = 21
const apiHeaders = { 'x-protocol-version': '1' }
type View = { phase: string; turn: number; board: { state: string; pairId?: number }[]; rematch: { state: string; next?: { matchId: string; code: string } } }
const dealt = () => {
  const random = seededRandom(SEED)
  const deck = createDeck(PAIRS_BY_DIFFICULTY.easy, CARD_FACE_IDS, random)
  const first = random() < 0.5 ? 0 : 1
  const pairs = new Map<number, number[]>()
  deck.forEach((card, index) => pairs.set(card.pairId, [...(pairs.get(card.pairId) ?? []), index]))
  return { first: first as 0 | 1, pairs: [...pairs.values()] }
}

describe('the versus flow, end to end', () => {
  it('goes from two new guests to a played, saved match and a rematch that starts', async () => {
    const clock = createManualClock()
    const server = await startServer(database, { autostart: true, clock: clock.now, scheduler: clock.scheduler, random: seededRandom(SEED) })
    servers.push(server)
    const http = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie?: string, payload?: object) => {
      const headers: Record<string, string> = method === 'GET' ? { ...apiHeaders, ...(cookie && { cookie }) } : writeHeaders(cookie)
      return server.app.inject({ method, url, headers, ...(payload !== undefined && { payload }) })
    }

    // The web asks first, then identities: a guest per player, a nickname change, the session as the UI reads it.
    expect(featuresResponseSchema.parse((await http('GET', '/api/features')).json())).toEqual({ versus: true })
    const created = await Promise.all(['Cris', 'Otro'].map(nickname => http('POST', '/api/guests', undefined, { nickname })))
    expect(created.map(response => response.statusCode)).toEqual([201, 201])
    const [cookieA, cookieB] = created.map(cookieHeader) as [string, string]
    const idA = created[0]!.json().id as string
    // Exactly the public identity: a token or an internal field would show up as an extra key.
    for (const body of [created[0]!.json(), created[1]!.json()]) expect(Object.keys(body).sort()).toEqual(['id', 'isGuest', 'nickname'])
    expect(created[0]!.json()).toEqual({ id: idA, nickname: 'Cris', isGuest: true })
    const renamed = await http('PATCH', '/api/me', cookieA, { nickname: 'Cristina' })
    expect(renamed.json()).toEqual({ id: idA, nickname: 'Cristina', isGuest: true })
    const session = await http('GET', '/api/auth/get-session', cookieB)
    expect(Object.keys(session.json()).sort()).toEqual(['id', 'isGuest', 'nickname'])
    expect(session.json()).toEqual({ id: created[1]!.json().id, nickname: 'Otro', isGuest: true })
    expect(Object.keys(renamed.json()).sort()).toEqual(['id', 'isGuest', 'nickname'])
    expect((await http('GET', '/api/auth/get-session')).json()).toBeNull()

    // A challenge, its link and the public preview, which reserves nothing.
    const made = await http('POST', '/api/matches', cookieA, { difficulty: 'easy' })
    expect(made.statusCode).toBe(201)
    const challenge = createMatchResponseSchema.parse(made.json())
    expect(challenge.url).toBe(`${WEB}/r/${challenge.code}`)
    const preview = matchPreviewSchema.parse((await http('GET', `/api/matches/${challenge.code}`)).json())
    expect(preview).toMatchObject({ difficulty: 'easy', creatorNickname: 'Cristina', status: 'available' })

    // Both connect with their cookies, join with the code, and the match starts by itself.
    const connect = async (cookie: string) => {
      const socket = connectClient(server, { cookie })
      sockets.push(socket)
      await opened(socket)
      return { socket, rec: recorder(socket) }
    }
    const [a, b] = [await connect(cookieA), await connect(cookieB)]
    const view = (client: typeof a) => client.rec.states().at(-1) as unknown as View
    const join = async (client: typeof a, code: string) => joinAckSchema.parse(await client.socket.emitWithAck('room:join', { code }))
    expect(await join(a, challenge.code)).toEqual({ ok: true, seat: 0 })
    expect(await join(b, challenge.code)).toEqual({ ok: true, seat: 1 })
    await until('playing', () => view(a)?.phase === 'playing' && view(b)?.phase === 'playing')
    expect(matchPreviewSchema.parse((await http('GET', `/api/matches/${challenge.code}`)).json()).status).toBe('full')

    // Play it: the player on turn takes every pair; the clock moves only by hand.
    const deal = dealt()
    const players = [a, b] as const
    const flip = (index: number) => players[deal.first].socket.emitWithAck('card:flip', { matchId: challenge.matchId, cardIndex: index })
    await flip(deal.pairs[0]![0]!)
    clock.advance(7_000)
    await flip(deal.pairs[0]![1]!)
    for (const pair of deal.pairs.slice(1)) {
      await flip(pair[0]!)
      await flip(pair[1]!)
    }
    await until('finished', () => view(a).phase === 'finished' && view(b).phase === 'finished')

    // What was saved is what the players saw.
    const match = (await database.pool.query('select * from matches where id = $1', [challenge.matchId])).rows[0]
    expect(match).toMatchObject({ status: 'finished', end_reason: 'completed', total_moves: 8, duration_ms: 7_000 })
    const rows = (await database.pool.query('select seat, nickname, moves, pairs, outcome from match_players where match_id = $1 order by seat', [challenge.matchId])).rows
    const [winner, loser] = deal.first === 0 ? [rows[0], rows[1]] : [rows[1], rows[0]]
    expect(winner).toMatchObject({ moves: 8, pairs: 8, outcome: 'win' })
    expect(loser).toMatchObject({ moves: 0, pairs: 0, outcome: 'loss' })
    expect(rows.map(row => row.nickname)).toEqual(['Cristina', 'Otro'])
    for (const client of players) {
      expect(client.rec.named('match:finished')[0]!.payload).toMatchObject({ matchId: challenge.matchId, totalMoves: 8, durationMs: 7_000 })
    }
    // Both players' final views, read with the web's own schema, say the same as the rows.
    for (const client of players) {
      const final = roomViewSchema.parse(view(client))
      expect(final.result).toEqual({ kind: 'win', winner: deal.first, reason: 'completed' })
      expect(final.summary).toEqual({ durationMs: match.duration_ms, totalMoves: match.total_moves })
      expect(final.players.map(player => [player.moves, player.pairs])).toEqual(rows.map(row => [row.moves, row.pairs]))
      const notice = matchFinishedSchema.parse(client.rec.named('match:finished')[0]!.payload)
      expect(notice).toEqual({ matchId: challenge.matchId, result: final.result, totalMoves: match.total_moves, durationMs: match.duration_ms })
    }

    // The rematch: one successor, with both seats, that starts as any match.
    const request = rematchAckSchema.parse(await a.socket.emitWithAck('rematch:request', { matchId: challenge.matchId }))
    expect(request).toEqual({ ok: true, next: null })
    await until('the offer', () => view(b).rematch.state === 'offered')
    const offerId = (view(b).rematch as unknown as { offerId: string }).offerId
    const accepted = rematchAckSchema.parse(await b.socket.emitWithAck('rematch:respond', { matchId: challenge.matchId, offerId, accept: true }))
    if (!accepted.ok || !accepted.next) throw new Error('no successor')
    expect(await join(a, accepted.next.code)).toMatchObject({ ok: true, seat: 0 })
    expect(await join(b, accepted.next.code)).toMatchObject({ ok: true, seat: 1 })
    await until('the successor started', () => view(a).phase === 'playing' && view(a).board.length === 16 && view(a).board.every(card => card.state === 'down'))
    expect((await database.pool.query('select status, rematch_of from matches where id = $1', [accepted.next.matchId])).rows[0]).toEqual({ status: 'playing', rematch_of: challenge.matchId })

    // In the whole run no payload showed a face that was not turned up, and every payload is exactly what the web's
    // schemas read: the parsed value equals what was sent, so nothing extra (a token, an id, a hidden face) got through.
    for (const client of players) {
      for (const state of client.rec.states()) expect(roomViewSchema.parse(state)).toEqual(state)
      for (const notice of client.rec.named('match:finished')) expect(matchFinishedSchema.parse(notice.payload)).toEqual(notice.payload)
      for (const state of client.rec.states() as unknown as View[]) {
        for (const card of state.board) if (card.state === 'down') expect(Object.keys(card)).toEqual(['state'])
      }
      const apart = client.rec.events.filter(event => event.name !== 'room:state')
      expect(JSON.stringify(apart)).not.toContain('pairId')
    }
    expect(JSON.stringify([made.json(), preview])).not.toContain('pairId')
  })

  it('with the switch closed, the routes do not exist and the handshake is refused as unavailable', async () => {
    const server = await startServer(database, { versusEnabled: false })
    servers.push(server)
    const guest = await server.app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname: 'Cris' } })
    const cookie = cookieHeader(guest)
    expect(featuresResponseSchema.parse((await server.app.inject({ method: 'GET', url: '/api/features', headers: apiHeaders })).json())).toEqual({ versus: false })
    for (const [method, url] of [['POST', '/api/matches'], ['GET', '/api/matches/abcDEF1234'], ['POST', '/api/matches/abcDEF1234/cancel'], ['POST', '/api/matches/abcDEF1234/release']] as const) {
      const response = await server.app.inject({ method, url, headers: method === 'GET' ? apiHeaders : writeHeaders(cookie), ...(method !== 'GET' && { payload: {} }) })
      expect([url, response.statusCode, response.json()]).toEqual([url, 404, { error: 'not-found' }])
    }
    const socket = connectClient(server, { cookie })
    sockets.push(socket)
    expect(await refusal(socket)).toEqual({ error: 'unavailable' })
  })
})
