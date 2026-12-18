import { describe, expect, it } from 'vitest'
import { CARD_FACE_IDS } from './cards'
import { apiErrorSchema } from './nickname'
import {
  CARD_FACE_IDS_MAX,
  INVITE_CODE_LENGTH,
  LIMITS,
  PROTOCOL_VERSION,
  boardCardViewSchema,
  cardFlipPayloadSchema,
  createMatchRequestSchema,
  createMatchResponseSchema,
  featuresResponseSchema,
  flipAckSchema,
  handshakeAuthSchema,
  handshakeErrorSchema,
  httpErrorSchema,
  inviteCodeSchema,
  joinAckSchema,
  joinPayloadSchema,
  matchCodeParamsSchema,
  matchPreviewSchema,
  rematchAckSchema,
  rematchRespondPayloadSchema,
  serializeRoomView,
  roomViewSchema,
  type RoomView,
} from './protocol'
import { createVersusGame, toBoardView, type BoardCardView } from './versus'
import {
  DISCONNECT_GRACE_MS,
  FINISHED_ROOM_RETENTION_MS,
  INACTIVITY_FORFEIT_MS,
  INACTIVITY_WARNING_MS,
  INSTANCE_HEARTBEAT_MS,
  MOVED_RETRY_HARD_CAP_MS,
  MOVED_RETRY_MAX_MS,
  ROOM_LEASE_MS,
  INVITE_TTL_MS,
  MISMATCH_DELAY_MS,
  OWNER_LOST_AFTER_MS,
  REMATCH_OFFER_TTL_MS,
  WAITING_FOR_CHALLENGER_MS,
} from './timing'

const MATCH_ID = '3f2b8a52-9d7e-4c1a-8b6f-0a1b2c3d4e5f'
const OFFER_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const CODE = 'aB3dE5gH7k'
const NOW = '2026-12-15T10:00:00.000Z'

const validView = (): RoomView => ({
  matchId: MATCH_ID,
  code: CODE,
  difficulty: 'easy',
  phase: 'playing',
  cancelReason: null,
  forfeitCause: null,
  startBlockedReason: null,
  board: [{ state: 'down' }, { state: 'up', pairId: 3 }, { state: 'matched', pairId: 5, by: 1 }],
  players: [
    { seat: 0, nickname: 'Ana', isGuest: true, moves: 1, pairs: 1, connected: true },
    { seat: 1, nickname: 'Beto', isGuest: false, moves: 0, pairs: 0, connected: false },
  ],
  turn: 0,
  you: 0,
  result: null,
  summary: null,
  deadlines: { absentSeat: 1, graceEndsAt: NOW },
  rematch: { state: 'none' },
  serverNow: NOW,
  version: 4,
})

describe('PROTOCOL_VERSION', () => {
  it('stays at 1 (first published protocol)', () => expect(PROTOCOL_VERSION).toBe(1))
})

describe('inviteCodeSchema', () => {
  it('accepts exactly 10 base62 characters', () => {
    expect(INVITE_CODE_LENGTH).toBe(10)
    expect(inviteCodeSchema.safeParse(CODE).success).toBe(true)
    expect(inviteCodeSchema.safeParse('0123456789').success).toBe(true)
    expect(inviteCodeSchema.safeParse('ABCDEFGHIJ').success).toBe(true)
  })

  it.each([
    ['too short', 'aB3dE5gH7'],
    ['too long', 'aB3dE5gH7kZ'],
    ['empty', ''],
    ['non base62 symbol', 'aB3dE5gH7_'],
    ['space', 'aB3dE5gH7 '],
    ['non ascii', 'aB3dE5gH7ñ'],
    ['newline suffix', 'aB3dE5gH7\n'],
    ['not a string', 1234567890],
    ['null', null],
  ])('rejects %s', (_name, value) => {
    expect(inviteCodeSchema.safeParse(value).success).toBe(false)
  })
})

describe('HTTP contracts', () => {
  it('accepts a difficulty and rejects anything else when creating a match', () => {
    expect(createMatchRequestSchema.parse({ difficulty: 'hard' })).toEqual({ difficulty: 'hard' })
    for (const body of [{}, { difficulty: 'impossible' }, { difficulty: 1 }, null, 'easy']) {
      expect(createMatchRequestSchema.safeParse(body).success).toBe(false)
    }
  })

  it('validates the create response', () => {
    const body = { matchId: MATCH_ID, code: CODE, url: 'https://memo-clash.example/r/aB3dE5gH7k', expiresAt: NOW }
    expect(createMatchResponseSchema.parse(body)).toEqual(body)
    expect(createMatchResponseSchema.safeParse({ ...body, matchId: 'not-a-uuid' }).success).toBe(false)
    expect(createMatchResponseSchema.safeParse({ ...body, code: 'short' }).success).toBe(false)
    expect(createMatchResponseSchema.safeParse({ ...body, url: 'not a url' }).success).toBe(false)
    expect(createMatchResponseSchema.safeParse({ ...body, expiresAt: 'tomorrow' }).success).toBe(false)
  })

  it('validates the code path parameter', () => {
    expect(matchCodeParamsSchema.parse({ code: CODE })).toEqual({ code: CODE })
    expect(matchCodeParamsSchema.safeParse({ code: '../etc/passwd' }).success).toBe(false)
    expect(matchCodeParamsSchema.safeParse({}).success).toBe(false)
  })

  it('previews a challenge without a board or ids', () => {
    for (const status of ['available', 'full', 'expired', 'cancelled'] as const) {
      const preview = { difficulty: 'medium', creatorNickname: 'Ana', status, expiresAt: NOW }
      expect(matchPreviewSchema.parse(preview)).toEqual(preview)
    }
    expect(matchPreviewSchema.safeParse({ difficulty: 'medium', creatorNickname: 'Ana', status: 'playing', expiresAt: NOW }).success).toBe(false)
    const withLeak = matchPreviewSchema.parse({
      difficulty: 'medium',
      creatorNickname: 'Ana',
      status: 'available',
      expiresAt: NOW,
      board: [{ state: 'down' }],
      matchId: MATCH_ID,
    })
    expect(withLeak).not.toHaveProperty('board')
    expect(withLeak).not.toHaveProperty('matchId')
  })

  it('reports the versus feature flag', () => {
    expect(featuresResponseSchema.parse({ versus: false })).toEqual({ versus: false })
    expect(featuresResponseSchema.safeParse({ versus: 'true' }).success).toBe(false)
    expect(featuresResponseSchema.safeParse({}).success).toBe(false)
  })
})

describe('typed HTTP errors', () => {
  it.each(['unauthorized', 'not-found', 'expired', 'cancelled', 'full'])('accepts the bare %s error', error => {
    expect(httpErrorSchema.safeParse({ error }).success).toBe(true)
  })

  it('carries the limit that applied to quota-exceeded and rate-limited', () => {
    const quota = { error: 'quota-exceeded', limit: { kind: 'open-challenges', max: LIMITS.openChallenges } }
    expect(httpErrorSchema.parse(quota)).toEqual(quota)
    const rate = { error: 'rate-limited', limit: { kind: 'create-challenge', max: 10, windowSeconds: 3600 }, retryAfterSeconds: 120 }
    expect(httpErrorSchema.parse(rate)).toEqual(rate)
    expect(httpErrorSchema.safeParse({ error: 'quota-exceeded' }).success).toBe(false)
    expect(httpErrorSchema.safeParse({ error: 'quota-exceeded', limit: { kind: 'made-up', max: 3 } }).success).toBe(false)
    expect(httpErrorSchema.safeParse({ error: 'rate-limited', limit: { kind: 'create-challenge', max: 0, windowSeconds: 3600 } }).success).toBe(false)
  })

  it('still includes the phase 4 errors and rejects unknown codes', () => {
    expect(httpErrorSchema.safeParse({ error: 'version-unsupported', client: 'old' }).success).toBe(true)
    expect(httpErrorSchema.safeParse({ error: 'invalid-request', details: [{ field: 'code', code: 'invalid' }] }).success).toBe(true)
    expect(httpErrorSchema.safeParse({ error: 'teapot' }).success).toBe(false)
    expect(apiErrorSchema.safeParse({ error: 'unauthorized' }).success).toBe(true)
  })
})

describe('Socket.IO handshake', () => {
  it('accepts a version and a card catalog', () => {
    const auth = { protocolVersion: PROTOCOL_VERSION, cardFaceIds: [...CARD_FACE_IDS] }
    expect(handshakeAuthSchema.parse(auth)).toEqual(auth)
  })

  it('accepts other versions: the server answers version-unsupported itself', () => {
    expect(handshakeAuthSchema.safeParse({ protocolVersion: 99, cardFaceIds: [1] }).success).toBe(true)
  })

  it.each([
    ['missing version', { cardFaceIds: [1] }],
    ['fractional version', { protocolVersion: 1.5, cardFaceIds: [1] }],
    ['string version', { protocolVersion: '1', cardFaceIds: [1] }],
    ['missing catalog', { protocolVersion: 1 }],
    ['catalog not an array', { protocolVersion: 1, cardFaceIds: 'abc' }],
    ['fractional face', { protocolVersion: 1, cardFaceIds: [1.5] }],
    ['zero face', { protocolVersion: 1, cardFaceIds: [0] }],
    ['negative face', { protocolVersion: 1, cardFaceIds: [-1] }],
    ['string face', { protocolVersion: 1, cardFaceIds: ['1'] }],
    ['duplicate faces', { protocolVersion: 1, cardFaceIds: [1, 2, 2] }],
    ['oversized catalog', { protocolVersion: 1, cardFaceIds: Array.from({ length: CARD_FACE_IDS_MAX + 1 }, (_, i) => i + 1) }],
    ['null', null],
  ])('rejects %s', (_name, auth) => {
    expect(handshakeAuthSchema.safeParse(auth).success).toBe(false)
  })

  it('accepts a catalog at the size limit', () => {
    const cardFaceIds = Array.from({ length: CARD_FACE_IDS_MAX }, (_, i) => i + 1)
    expect(handshakeAuthSchema.safeParse({ protocolVersion: 1, cardFaceIds }).success).toBe(true)
  })

  it('types the reasons a handshake is refused', () => {
    expect(handshakeErrorSchema.safeParse({ error: 'version-unsupported', client: 'new' }).success).toBe(true)
    for (const error of ['unauthorized', 'forbidden-origin', 'invalid-request', 'unavailable']) {
      expect(handshakeErrorSchema.safeParse({ error }).success).toBe(true)
    }
    expect(handshakeErrorSchema.safeParse({ error: 'version-unsupported' }).success).toBe(false)
    expect(handshakeErrorSchema.safeParse({ error: 'other' }).success).toBe(false)
  })
})

describe('client commands', () => {
  it('validates room:join', () => {
    expect(joinPayloadSchema.parse({ code: CODE })).toEqual({ code: CODE })
    expect(joinPayloadSchema.safeParse({ code: 'nope' }).success).toBe(false)
    expect(joinPayloadSchema.safeParse(undefined).success).toBe(false)
  })

  it('validates card:flip: matchId and an integer index in range of the biggest deck', () => {
    expect(cardFlipPayloadSchema.parse({ matchId: MATCH_ID, cardIndex: 0 })).toEqual({ matchId: MATCH_ID, cardIndex: 0 })
    expect(cardFlipPayloadSchema.safeParse({ matchId: MATCH_ID, cardIndex: 31 }).success).toBe(true)
    for (const cardIndex of [-1, 32, 1.5, '3', null, Number.NaN, Infinity]) {
      expect(cardFlipPayloadSchema.safeParse({ matchId: MATCH_ID, cardIndex }).success).toBe(false)
    }
    expect(cardFlipPayloadSchema.safeParse({ cardIndex: 1 }).success).toBe(false)
    expect(cardFlipPayloadSchema.safeParse({ matchId: 'abc', cardIndex: 1 }).success).toBe(false)
  })

  it('validates rematch:respond', () => {
    const payload = { matchId: MATCH_ID, offerId: OFFER_ID, accept: true }
    expect(rematchRespondPayloadSchema.parse(payload)).toEqual(payload)
    expect(rematchRespondPayloadSchema.safeParse({ ...payload, accept: 'yes' }).success).toBe(false)
    expect(rematchRespondPayloadSchema.safeParse({ ...payload, offerId: 1 }).success).toBe(false)
    expect(rematchRespondPayloadSchema.safeParse({ matchId: MATCH_ID, accept: true }).success).toBe(false)
  })
})

describe('typed acks', () => {
  it('types the join ack', () => {
    expect(joinAckSchema.safeParse({ ok: true, seat: 1 }).success).toBe(true)
    for (const error of ['not-found', 'expired', 'cancelled', 'full', 'invalid']) {
      expect(joinAckSchema.safeParse({ ok: false, error }).success).toBe(true)
    }
    // `moved`: another process serves the room; it says when to ask again.
    expect(joinAckSchema.safeParse({ ok: false, error: 'moved', retryAfterSeconds: 3 }).success).toBe(true)
    expect(joinAckSchema.safeParse({ ok: false, error: 'moved' }).success).toBe(false)
    expect(joinAckSchema.safeParse({ ok: true, seat: 2 }).success).toBe(false)
    expect(joinAckSchema.safeParse({ ok: false, error: 'boom' }).success).toBe(false)
  })

  it('types the flip ack with the five documented errors', () => {
    expect(flipAckSchema.safeParse({ ok: true }).success).toBe(true)
    for (const error of ['not-your-turn', 'paused', 'invalid', 'stale-match']) {
      expect(flipAckSchema.safeParse({ ok: false, error }).success).toBe(true)
    }
    expect(flipAckSchema.safeParse({ ok: false, error: 'full' }).success).toBe(false)
    expect(flipAckSchema.safeParse({ ok: false }).success).toBe(false)
  })
})

const RATE = { kind: 'card-flip', max: 10, windowSeconds: 1 }
const QUOTA = { kind: 'active-matches', max: 1 }

describe('limit details in acks', () => {
  it('carries the quota on the join ack', () => {
    const ack = { ok: false, error: 'quota-exceeded', limit: QUOTA }
    expect(joinAckSchema.parse(ack)).toEqual(ack)
    expect(joinAckSchema.safeParse({ ok: false, error: 'quota-exceeded' }).success).toBe(false)
  })

  it.each([
    ['join', joinAckSchema],
    ['flip', flipAckSchema],
    ['rematch', rematchAckSchema],
  ])('carries the rate limit on the %s ack', (_name, schema) => {
    const ack = { ok: false, error: 'rate-limited', limit: RATE, retryAfterSeconds: 1 }
    expect(schema.parse(ack)).toEqual(ack)
    expect(schema.safeParse({ ok: false, error: 'rate-limited', limit: RATE }).success).toBe(true)
    expect(schema.safeParse({ ok: false, error: 'rate-limited' }).success).toBe(false)
    expect(schema.safeParse({ ok: false, error: 'rate-limited', limit: { ...RATE, kind: 'nope' } }).success).toBe(false)
  })
})

describe('rematch acks', () => {
  it.each(['accepting an offer (rematch:respond)', 'crossed requests (rematch:request)'])(
    'report quota-exceeded with the applied limit on %s',
    () => {
      const ack = { ok: false, error: 'quota-exceeded', limit: QUOTA }
      expect(rematchAckSchema.parse(ack)).toEqual(ack)
      expect(rematchAckSchema.safeParse({ ok: false, error: 'quota-exceeded' }).success).toBe(false)
      expect(rematchAckSchema.safeParse({ ok: false, error: 'quota-exceeded', limit: { kind: 'x', max: 1 } }).success).toBe(false)
    },
  )

  it('return the successor when it exists, so a repeated accept gets it too', () => {
    const next = { matchId: MATCH_ID, code: CODE }
    expect(rematchAckSchema.parse({ ok: true, next })).toEqual({ ok: true, next })
    expect(rematchAckSchema.parse({ ok: true, next: null })).toEqual({ ok: true, next: null })
    expect(rematchAckSchema.safeParse({ ok: true, next: { matchId: MATCH_ID } }).success).toBe(false)
    expect(rematchAckSchema.safeParse({ ok: false, error: 'stale-offer' }).success).toBe(true)
  })
})

describe('rematch state', () => {
  const finished = (rematch: unknown, deadlines: unknown = { rematchExpiresAt: NOW }) =>
    ({ ...validView(), phase: 'finished', rematch, deadlines }) as unknown as RoomView
  const next = { matchId: OFFER_ID, code: CODE }

  it('serializeRoomView rejects incomplete accepted and offered states', () => {
    const incomplete = [
      { state: 'accepted' },
      { state: 'accepted', next: null },
      { state: 'offered' },
      { state: 'offered', offerId: OFFER_ID },
      { state: 'offered', offeredBy: 1 },
    ]
    for (const rematch of incomplete) expect(() => serializeRoomView(finished(rematch)), JSON.stringify(rematch)).toThrow()
  })

  it('requires the expiry deadline while an offer is open', () => {
    const offered = { state: 'offered', offerId: OFFER_ID, offeredBy: 1 }
    expect(() => serializeRoomView(finished(offered, {}))).toThrow()
    expect(serializeRoomView(finished(offered)).rematch).toEqual(offered)
  })

  it('serializeRoomView accepts complete states and strips data that does not belong', () => {
    expect(serializeRoomView(finished({ state: 'accepted', next })).rematch).toEqual({ state: 'accepted', next })
    for (const state of ['none', 'rejected', 'expired', 'cancelled', 'unavailable']) {
      const out = serializeRoomView(finished({ state, offerId: OFFER_ID, next }, {})).rematch
      expect(out).toEqual({ state })
    }
  })
})

describe('outgoing boundary', () => {
  it('serializeRoomView strips unknown keys, including on summary and rematch', () => {
    const dirty = {
      ...validView(),
      summary: { durationMs: 1, totalMoves: 2, secret: 'x' },
      rematch: { state: 'none', internal: 1 },
    }
    const out = serializeRoomView(dirty as unknown as RoomView)
    expect(out.summary).toEqual({ durationMs: 1, totalMoves: 2 })
    expect(out.rematch).toEqual({ state: 'none' })
  })

  it('serializeRoomView throws instead of emitting a leaked face', () => {
    const leaky = { ...validView(), board: [{ state: 'down', pairId: 9 }] } as unknown as RoomView
    expect(() => serializeRoomView(leaky)).toThrow()
  })

  it('does not type a face-down card with a pairId', () => {
    // @ts-expect-error a hidden card must not carry a pairId
    const leaked: BoardCardView = { state: 'down', pairId: 9 }
    expect(leaked.state).toBe('down')
  })

  it('tolerates harmless new card fields (ADR-0014) but never a face on a hidden card', () => {
    expect(boardCardViewSchema.parse({ state: 'up', pairId: 2, label: 'x' })).toEqual({ state: 'up', pairId: 2 })
    expect(boardCardViewSchema.parse({ state: 'down', label: 'x' })).toEqual({ state: 'down' })
    expect(boardCardViewSchema.safeParse({ state: 'down', pairId: 2 }).success).toBe(false)
  })
})

describe('RoomView', () => {
  it('accepts a full view', () => {
    expect(roomViewSchema.parse(validView())).toEqual(validView())
  })

  it('accepts every phase and cause from ADR-0011', () => {
    for (const phase of ['waiting', 'playing', 'resolving', 'paused', 'finished', 'cancelled', 'expired']) {
      expect(roomViewSchema.safeParse({ ...validView(), phase }).success).toBe(true)
    }
    for (const cancelReason of ['server-update', 'both-absent', 'owner-lost', 'persistence-failure', 'creator-cancelled']) {
      expect(roomViewSchema.safeParse({ ...validView(), phase: 'cancelled', cancelReason }).success).toBe(true)
    }
    for (const forfeitCause of ['disconnect', 'leave', 'inactivity']) {
      expect(roomViewSchema.safeParse({ ...validView(), forfeitCause }).success).toBe(true)
    }
    expect(roomViewSchema.safeParse({ ...validView(), phase: 'won' }).success).toBe(false)
    expect(roomViewSchema.safeParse({ ...validView(), cancelReason: 'whim' }).success).toBe(false)
  })

  it('carries the finished result, summary and rematch state', () => {
    const view = {
      ...validView(),
      phase: 'finished',
      result: { kind: 'win', winner: 1, reason: 'forfeit' },
      forfeitCause: 'inactivity',
      summary: { durationMs: 91_000, totalMoves: 23 },
      deadlines: { rematchExpiresAt: NOW },
      rematch: { state: 'offered', offeredBy: 1, offerId: OFFER_ID },
    }
    expect(roomViewSchema.parse(view)).toEqual(view)
    const accepted = { ...view, rematch: { state: 'accepted', next: { matchId: MATCH_ID, code: CODE } } }
    expect(roomViewSchema.safeParse(accepted).success).toBe(true)
    expect(roomViewSchema.parse(accepted).rematch).toEqual({ state: 'accepted', next: { matchId: MATCH_ID, code: CODE } })
    expect(roomViewSchema.safeParse({ ...view, rematch: { state: 'accepted', next: { matchId: MATCH_ID } } }).success).toBe(false)
    expect(roomViewSchema.safeParse({ ...view, result: { kind: 'draw' } }).success).toBe(true)
    expect(roomViewSchema.safeParse({ ...view, result: { kind: 'win', winner: 2, reason: 'completed' } }).success).toBe(false)
    expect(roomViewSchema.safeParse({ ...view, rematch: { state: 'later' } }).success).toBe(false)
  })

  it('lets a client that missed rematch:started recover the successor from the view', () => {
    const view = { ...validView(), phase: 'finished', rematch: { state: 'accepted', next: { matchId: OFFER_ID, code: CODE } } }
    expect(roomViewSchema.parse(view).rematch).toEqual({ state: 'accepted', next: { matchId: OFFER_ID, code: CODE } })
    expect(roomViewSchema.parse({ ...validView(), rematch: { state: 'none' } }).rematch).toEqual({ state: 'none' })
  })

  it('rejects malformed views', () => {
    const view = validView()
    const bad: Record<string, unknown> = {
      'bad matchId': { ...view, matchId: 'x' },
      'bad code': { ...view, code: 'x' },
      'bad serverNow': { ...view, serverNow: 'now' },
      'bad deadline date': { ...view, deadlines: { graceEndsAt: 'soon' } },
      'negative version': { ...view, version: -1 },
      'fractional version': { ...view, version: 1.2 },
      'no players': { ...view, players: [] },
      'three players': { ...view, players: [...view.players, view.players[0]] },
      'bad seat': { ...view, you: 2 },
      'negative moves': { ...view, players: [{ ...view.players[0]!, moves: -1 }] },
      'missing nickname': { ...view, players: [{ seat: 0, isGuest: true, moves: 0, pairs: 0, connected: true }] },
    }
    for (const [name, value] of Object.entries(bad)) {
      expect(roomViewSchema.safeParse(value).success, name).toBe(false)
    }
  })

  it('never lets a hidden card carry a pairId', () => {
    expect(boardCardViewSchema.safeParse({ state: 'down' }).success).toBe(true)
    expect(boardCardViewSchema.safeParse({ state: 'down', pairId: 4 }).success).toBe(false)
    expect(boardCardViewSchema.safeParse({ state: 'up' }).success).toBe(false)
    expect(boardCardViewSchema.safeParse({ state: 'matched', pairId: 0 }).success).toBe(false)
    expect(boardCardViewSchema.safeParse({ state: 'matched', pairId: 4, by: 0 }).success).toBe(true)
    // A matched card says who found it: without `by`, or with an invalid seat, it is not a card view.
    expect(boardCardViewSchema.safeParse({ state: 'matched', pairId: 4 }).success).toBe(false)
    expect(boardCardViewSchema.safeParse({ state: 'matched', pairId: 4, by: 2 }).success).toBe(false)
    expect(boardCardViewSchema.safeParse({ state: 'up', pairId: 4, by: 0 }).data).toEqual({ state: 'up', pairId: 4 })
    const leaky = { ...validView(), board: [{ state: 'down', pairId: 9 }] }
    expect(roomViewSchema.safeParse(leaky).success).toBe(false)
  })

  it('accepts the board projected by toBoardView and never serializes a hidden pairId', () => {
    const game = createVersusGame(
      [1, 1, 2, 2].map((pairId, index) => ({ id: `c${index}`, pairId, isFaceUp: false, isMatched: false })),
      0,
    )
    const cards = game.cards.map((card, index) => (index === 0 ? { ...card, isFaceUp: true } : card))
    const board = toBoardView({ ...game, cards })
    expect(roomViewSchema.safeParse({ ...validView(), board }).success).toBe(true)
    const json = JSON.stringify(roomViewSchema.parse({ ...validView(), board }).board)
    expect(json).toBe('[{"state":"up","pairId":1},{"state":"down"},{"state":"down"},{"state":"down"}]')
  })
})

describe('limits and timing', () => {
  it('mirrors the ADR-0018 quotas', () => {
    expect(LIMITS).toMatchObject({
      openChallenges: 3,
      activeMatches: 1,
      challengesPerHour: 10,
      guestsPerHourPerIp: 20,
      joinsPerMinutePerIp: 30,
      flipsPerSecond: 10,
      rematchRequestsPerMinute: 5,
      messageBytes: 16 * 1024,
    })
  })

  it('defines the ADR-0011 timings', () => {
    expect(MISMATCH_DELAY_MS).toBe(900)
    expect(DISCONNECT_GRACE_MS).toBe(60_000)
    expect(WAITING_FOR_CHALLENGER_MS).toBe(60_000)
    expect(INACTIVITY_WARNING_MS).toBe(2 * 60_000)
    expect(INACTIVITY_FORFEIT_MS).toBe(3 * 60_000)
    expect(REMATCH_OFFER_TTL_MS).toBe(30_000)
    expect(FINISHED_ROOM_RETENTION_MS).toBe(5 * 60_000)
    expect(INSTANCE_HEARTBEAT_MS).toBe(20_000)
    expect(ROOM_LEASE_MS).toBe(60_000)
    expect(MOVED_RETRY_MAX_MS).toBe(ROOM_LEASE_MS + 30_000)
    expect(MOVED_RETRY_HARD_CAP_MS).toBe(3 * 60_000)
    expect(MOVED_RETRY_HARD_CAP_MS).toBeGreaterThan(OWNER_LOST_AFTER_MS)
    expect(OWNER_LOST_AFTER_MS).toBe(2 * 60_000)
    expect(INVITE_TTL_MS).toBe(24 * 60 * 60 * 1000)
  })

  it('warns before it forfeits, and the rematch fits the retention window', () => {
    expect(INACTIVITY_WARNING_MS).toBeLessThan(INACTIVITY_FORFEIT_MS)
    expect(REMATCH_OFFER_TTL_MS).toBeLessThan(FINISHED_ROOM_RETENTION_MS)
    expect(OWNER_LOST_AFTER_MS).toBeGreaterThan(INSTANCE_HEARTBEAT_MS)
    // A lease survives a missed heartbeat or two before another process may take the room.
    expect(ROOM_LEASE_MS).toBeGreaterThanOrEqual(INSTANCE_HEARTBEAT_MS * 3)
  })
})
