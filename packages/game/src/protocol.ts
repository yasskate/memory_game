/**
 * Socket.IO events between the web app and the multiplayer server.
 * Clients send intents; the server applies `versusReducer` and broadcasts `room:state`.
 * See docs/architecture/multiplayer.md.
 */
import { z } from 'zod'
import { DIFFICULTIES, PAIRS_BY_DIFFICULTY } from './difficulty'
import { apiErrorSchema } from './nickname'
import type { BoardCardView } from './versus'

/** Wire protocol version, sent as `X-Protocol-Version` over HTTP. Bump only for an incompatible change. */
export const PROTOCOL_VERSION = 1

/** Quotas and rate limits (ADR-0018). The server enforces them; the web shows the one that applied. */
export const LIMITS = {
  openChallenges: 3,
  activeMatches: 1,
  challengesPerHour: 10,
  guestsPerHourPerIp: 20,
  joinsPerMinutePerIp: 30,
  flipsPerSecond: 10,
  rematchRequestsPerMinute: 5,
  /** Largest HTTP body and Socket.IO message. */
  messageBytes: 16 * 1024,
} as const

export const INVITE_CODE_LENGTH = 10

/** Most card faces a handshake may declare. Generous on purpose: the catalog only ever grows. */
export const CARD_FACE_IDS_MAX = 256

const LARGEST_DECK = Math.max(...Object.values(PAIRS_BY_DIFFICULTY)) * 2

// --- Building blocks -------------------------------------------------------------------------

export const seatSchema = z.union([z.literal(0), z.literal(1)])
export const difficultySchema = z.enum(DIFFICULTIES)
export const isoDateSchema = z.iso.datetime()
export const matchIdSchema = z.uuid()
export const offerIdSchema = z.uuid()

/** Exactly 10 base62 characters (a trailing newline does not match). */
export const inviteCodeSchema = z.string().regex(/^[0-9A-Za-z]{10}$/)

/** Bounds the index by the biggest deck; the server also checks it against the actual deck. */
export const cardIndexSchema = z.number().int().min(0).max(LARGEST_DECK - 1)

const versionSchema = z.number().int().nonnegative()
const clientAgeSchema = z.enum(['old', 'new'])

/** What a player may see of a card. A face-down card carries no `pairId` and rejects one. */
export const boardCardViewSchema = z.discriminatedUnion('state', [
  // Unknown keys are stripped (additive changes, ADR-0014), but a face on a hidden card is an error.
  z.object({ state: z.literal('down'), pairId: z.never().optional() }),
  z.object({ state: z.literal('up'), pairId: z.number().int().positive() }),
  z.object({ state: z.literal('matched'), pairId: z.number().int().positive(), by: seatSchema }),
]) satisfies z.ZodType<BoardCardView>

export const versusResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('win'), winner: seatSchema, reason: z.enum(['completed', 'forfeit']) }),
  z.object({ kind: z.literal('draw') }),
])

// --- HTTP ------------------------------------------------------------------------------------

export const createMatchRequestSchema = z.object({ difficulty: difficultySchema })

/** `url` is built from `WEB_ORIGIN`, never from `Host`. */
export const createMatchResponseSchema = z.object({
  matchId: matchIdSchema,
  code: inviteCodeSchema,
  url: z.url(),
  expiresAt: isoDateSchema,
})

export const matchCodeParamsSchema = z.object({ code: inviteCodeSchema })

export const CHALLENGE_PREVIEW_STATUSES = ['available', 'full', 'expired', 'cancelled'] as const

/** Preview of an invitation: it reserves nothing and carries no board and no ids. */
export const matchPreviewSchema = z.object({
  difficulty: difficultySchema,
  creatorNickname: z.string(),
  status: z.enum(CHALLENGE_PREVIEW_STATUSES),
  expiresAt: isoDateSchema,
  /** Present (`true`) only when the caller's session belongs to a player seated in this match; absent for everybody else. */
  seated: z.literal(true).optional(),
})

export const cancelMatchResponseSchema = z.object({ status: z.literal('cancelled') })
export const releaseReservationResponseSchema = z.object({ released: z.literal(true) })

/** `GET /api/features`: the web asks instead of guessing. */
export const featuresResponseSchema = z.object({ versus: z.boolean() })

export const QUOTA_KINDS = ['open-challenges', 'active-matches'] as const
export const RATE_LIMIT_KINDS = ['create-challenge', 'create-guest', 'room-join', 'card-flip', 'rematch-request'] as const

const quotaLimitSchema = z.object({ kind: z.enum(QUOTA_KINDS), max: z.number().int().positive() })
const rateLimitSchema = z.object({
  kind: z.enum(RATE_LIMIT_KINDS),
  max: z.number().int().positive(),
  windowSeconds: z.number().int().positive(),
})

/** Errors of the challenge routes; `limit` says which quota or window applied so the web can translate it. */
export const matchErrorSchema = z.discriminatedUnion('error', [
  z.object({ error: z.literal('not-found') }),
  z.object({ error: z.literal('expired') }),
  z.object({ error: z.literal('cancelled') }),
  z.object({ error: z.literal('full') }),
  z.object({ error: z.literal('quota-exceeded'), limit: quotaLimitSchema }),
  z.object({
    error: z.literal('rate-limited'),
    limit: rateLimitSchema,
    retryAfterSeconds: z.number().int().nonnegative().optional(),
  }),
])

/** Every error body an application route can return (phase 4 errors included). */
export const httpErrorSchema = z.discriminatedUnion('error', [...apiErrorSchema.options, ...matchErrorSchema.options])

export type CreateMatchRequest = z.infer<typeof createMatchRequestSchema>
export type CreateMatchResponse = z.infer<typeof createMatchResponseSchema>
export type MatchPreview = z.infer<typeof matchPreviewSchema>
export type ChallengePreviewStatus = MatchPreview['status']
export type FeaturesResponse = z.infer<typeof featuresResponseSchema>
export type MatchError = z.infer<typeof matchErrorSchema>
export type HttpError = z.infer<typeof httpErrorSchema>

// --- Socket.IO handshake ---------------------------------------------------------------------

/**
 * `auth` of the handshake. Any integer version parses: the server compares it with N and N-1 itself
 * and answers `version-unsupported` (ADR-0014). `cardFaceIds` is the catalog the client has images for.
 */
export const handshakeAuthSchema = z.object({
  protocolVersion: z.number().int(),
  cardFaceIds: z
    .array(z.number().int().positive())
    .max(CARD_FACE_IDS_MAX)
    .refine(ids => new Set(ids).size === ids.length, { message: 'duplicate card face' }),
})

/** Why a handshake is refused (`connect_error.data`). */
export const handshakeErrorSchema = z.discriminatedUnion('error', [
  z.object({ error: z.literal('unauthorized') }),
  z.object({ error: z.literal('forbidden-origin') }),
  z.object({ error: z.literal('invalid-request') }),
  /** The versus switch is closed. */
  z.object({ error: z.literal('unavailable') }),
  z.object({ error: z.literal('version-unsupported'), client: clientAgeSchema }),
])

export type HandshakeAuth = z.infer<typeof handshakeAuthSchema>
export type HandshakeError = z.infer<typeof handshakeErrorSchema>

// --- Client commands and acks ----------------------------------------------------------------

export const joinPayloadSchema = z.object({ code: inviteCodeSchema })
export const leavePayloadSchema = z.object({ matchId: matchIdSchema })
export const cardFlipPayloadSchema = z.object({ matchId: matchIdSchema, cardIndex: cardIndexSchema })
export const rematchRequestPayloadSchema = z.object({ matchId: matchIdSchema })
export const rematchRespondPayloadSchema = z.object({
  matchId: matchIdSchema,
  offerId: offerIdSchema,
  accept: z.boolean(),
})

export const JOIN_ERRORS = ['invalid', 'not-found', 'expired', 'cancelled', 'full'] as const
export const FLIP_ERRORS = ['not-your-turn', 'paused', 'invalid', 'stale-match'] as const
export const LEAVE_ERRORS = ['invalid', 'stale-match'] as const
export const REMATCH_ERRORS = ['invalid', 'stale-match', 'stale-offer', 'not-available'] as const

const failure = <const E extends readonly [string, ...string[]]>(errors: E) =>
  z.object({ ok: z.literal(false), error: z.enum(errors) })

/** Failures that say which quota or window applied (ADR-0018), like the HTTP errors. */
const quotaFailure = z.object({ ok: z.literal(false), error: z.literal('quota-exceeded'), limit: quotaLimitSchema })
const rateFailure = z.object({
  ok: z.literal(false),
  error: z.literal('rate-limited'),
  limit: rateLimitSchema,
  retryAfterSeconds: z.number().int().nonnegative().optional(),
})

/** The successor of an accepted rematch. */
export const rematchNextSchema = z.object({ matchId: matchIdSchema, code: inviteCodeSchema })

/** Another process serves this waiting room (ADR-0011): ask again over a new connection after `retryAfterSeconds`. */
const movedFailure = z.object({ ok: z.literal(false), error: z.literal('moved'), retryAfterSeconds: z.number().int().nonnegative() })

export const joinAckSchema = z.union([
  z.object({ ok: z.literal(true), seat: seatSchema }),
  failure(JOIN_ERRORS),
  movedFailure,
  quotaFailure,
  rateFailure,
])
export const flipAckSchema = z.union([z.object({ ok: z.literal(true) }), failure(FLIP_ERRORS), rateFailure])
export const leaveAckSchema = z.union([z.object({ ok: z.literal(true) }), failure(LEAVE_ERRORS)])
/** `next` is the successor when it already exists, so a repeated accept returns the same match. */
export const rematchAckSchema = z.union([
  z.object({ ok: z.literal(true), next: rematchNextSchema.nullable() }),
  failure(REMATCH_ERRORS),
  quotaFailure,
  rateFailure,
])

export type JoinPayload = z.infer<typeof joinPayloadSchema>
export type LeavePayload = z.infer<typeof leavePayloadSchema>
export type CardFlipPayload = z.infer<typeof cardFlipPayloadSchema>
export type RematchRequestPayload = z.infer<typeof rematchRequestPayloadSchema>
export type RematchRespondPayload = z.infer<typeof rematchRespondPayloadSchema>
export type JoinError = Extract<JoinAck, { ok: false }>['error']
export type FlipError = Extract<FlipAck, { ok: false }>['error']
export type JoinAck = z.infer<typeof joinAckSchema>
export type FlipAck = z.infer<typeof flipAckSchema>
export type LeaveAck = z.infer<typeof leaveAckSchema>
export type RematchAck = z.infer<typeof rematchAckSchema>

// --- RoomView (ADR-0011, section 8) ----------------------------------------------------------

export const ROOM_PHASES = ['waiting', 'playing', 'resolving', 'paused', 'finished', 'cancelled', 'expired'] as const
export const CANCEL_REASONS = ['server-update', 'both-absent', 'owner-lost', 'persistence-failure', 'creator-cancelled'] as const
export const FORFEIT_CAUSES = ['disconnect', 'leave', 'inactivity'] as const

export const roomPlayerViewSchema = z.object({
  seat: seatSchema,
  nickname: z.string(),
  isGuest: z.boolean(),
  moves: z.number().int().nonnegative(),
  pairs: z.number().int().nonnegative(),
  connected: z.boolean(),
})

/** Absolute deadlines: the server rules, the client only counts down against `serverNow`. */
export const roomDeadlinesSchema = z.object({
  waitingEndsAt: isoDateSchema.optional(),
  absentSeat: seatSchema.optional(),
  graceEndsAt: isoDateSchema.optional(),
  inactivityWarningAt: isoDateSchema.optional(),
  inactivityForfeitAt: isoDateSchema.optional(),
  rematchExpiresAt: isoDateSchema.optional(),
})

/** Each state carries exactly what a client needs to act on it; other keys are stripped. */
export const rematchViewSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('none') }),
  z.object({ state: z.literal('offered'), offeredBy: seatSchema, offerId: offerIdSchema }),
  /** The successor, so a client that missed `rematch:started` can still join it. */
  z.object({ state: z.literal('accepted'), next: rematchNextSchema }),
  z.object({ state: z.literal('rejected') }),
  z.object({ state: z.literal('expired') }),
  z.object({ state: z.literal('cancelled') }),
  /** A finished match whose room was rebuilt (another process, or after the retention): the offer cannot be made any more. */
  z.object({ state: z.literal('unavailable') }),
])

/**
 * Everything a player needs to render a match, personalized and sent whole on every change, so
 * reconnecting is just receiving it again. The board is `toBoardView`: hidden cards never carry a `pairId`.
 */
export const roomViewSchema = z.object({
  matchId: matchIdSchema,
  code: inviteCodeSchema,
  difficulty: difficultySchema,
  phase: z.enum(ROOM_PHASES),
  cancelReason: z.enum(CANCEL_REASONS).nullable(),
  forfeitCause: z.enum(FORFEIT_CAUSES).nullable(),
  /** Set while the match cannot start: the common card catalog is too small for this difficulty (ADR-0014). */
  startBlockedReason: z.literal('catalog-insufficient').nullable(),
  board: z.array(boardCardViewSchema),
  players: z.array(roomPlayerViewSchema).min(1).max(2),
  turn: seatSchema,
  /** The seat of the player receiving this view. */
  you: seatSchema,
  result: versusResultSchema.nullable(),
  /** Duration and total moves, once the match is finished. */
  summary: z.object({ durationMs: z.number().int().nonnegative(), totalMoves: z.number().int().nonnegative() }).nullable(),
  deadlines: roomDeadlinesSchema,
  rematch: rematchViewSchema,
  serverNow: isoDateSchema,
  /** Grows within a `matchId`; clients only compare versions of the same match. */
  version: versionSchema,
}).refine(view => view.rematch.state !== 'offered' || view.deadlines.rematchExpiresAt !== undefined, {
  message: 'an open rematch offer needs deadlines.rematchExpiresAt',
  path: ['deadlines', 'rematchExpiresAt'],
})

export type RoomPhase = (typeof ROOM_PHASES)[number]
export type CancelReason = (typeof CANCEL_REASONS)[number]
export type ForfeitCause = (typeof FORFEIT_CAUSES)[number]
export type RoomPlayerView = z.infer<typeof roomPlayerViewSchema>
export type RoomDeadlines = z.infer<typeof roomDeadlinesSchema>
export type RematchView = z.infer<typeof rematchViewSchema>
export type RoomView = z.infer<typeof roomViewSchema>

/**
 * The outgoing boundary: the server must emit `serializeRoomView(view)`, never a hand-built object.
 * It validates and returns the parsed output, so unknown keys are stripped and a leaked face throws.
 */
export const serializeRoomView = (view: RoomView): RoomView => roomViewSchema.parse(view)

// --- Server events ---------------------------------------------------------------------------

/** Auxiliary notices: a reconnection rebuilds the screen from `room:state` alone. */
export const opponentPresenceSchema = z.object({
  matchId: matchIdSchema,
  connected: z.boolean(),
  graceEndsAt: isoDateSchema.optional(),
})
export const matchFinishedSchema = z.object({
  matchId: matchIdSchema,
  result: versusResultSchema,
  totalMoves: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
})
export const rematchOfferedSchema = z.object({
  matchId: matchIdSchema,
  offerId: offerIdSchema,
  offeredBy: seatSchema,
  expiresAt: isoDateSchema,
})
export const rematchStartedSchema = z.object({ matchId: matchIdSchema, nextMatchId: matchIdSchema, code: inviteCodeSchema })
/** The same seat connected elsewhere (ADR-0011, section 4); this connection is about to close. */
export const connectionReplacedSchema = z.object({ matchId: matchIdSchema.optional() })

export type OpponentPresence = z.infer<typeof opponentPresenceSchema>
export type MatchFinished = z.infer<typeof matchFinishedSchema>
export type RematchOffered = z.infer<typeof rematchOfferedSchema>
export type RematchStarted = z.infer<typeof rematchStartedSchema>
export type ConnectionReplaced = z.infer<typeof connectionReplacedSchema>

export interface ClientToServerEvents {
  'room:join': (payload: JoinPayload, ack: (result: JoinAck) => void) => void
  'card:flip': (payload: CardFlipPayload, ack: (result: FlipAck) => void) => void
  'rematch:request': (payload: RematchRequestPayload, ack: (result: RematchAck) => void) => void
  'rematch:respond': (payload: RematchRespondPayload, ack: (result: RematchAck) => void) => void
  /** Leaving a match in progress forfeits it immediately. */
  'room:leave': (payload: LeavePayload, ack: (result: LeaveAck) => void) => void
}

export interface ServerToClientEvents {
  'room:state': (view: RoomView) => void
  'opponent:presence': (payload: OpponentPresence) => void
  'match:finished': (payload: MatchFinished) => void
  'rematch:offered': (payload: RematchOffered) => void
  'rematch:started': (payload: RematchStarted) => void
  'connection:replaced': (payload: ConnectionReplaced) => void
}
