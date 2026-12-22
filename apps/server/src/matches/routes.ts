import {
  cancelMatchResponseSchema,
  createMatchRequestSchema,
  createMatchResponseSchema,
  matchCodeParamsSchema,
  matchErrorSchema,
  matchPreviewSchema,
  releaseReservationResponseSchema,
  type MatchError,
} from '@memory-game/game'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { copyHeaders, toWebHeaders } from '../auth/routes'
import type { Identity } from '../auth/identity'
import { CHALLENGE_CREATION_LIMIT, ROOM_JOIN_LIMIT } from '../limits/definitions'
import type { HttpLimits } from '../limits/http'
import { RateLimitedError, type LimitDefinition } from '../limits/limiter'
import type { RoomEvents } from '../socket/roomEvents'
import { createMatchRepository, type MatchFailure } from './repository'

// Challenge routes (phase 5, PR 4), registered only while VERSUS_ENABLED is true. Invitation codes travel in
// the URL, so nothing here logs a URL, a code or the invite link (ADR-0018): requests are logged by route pattern.

const STATUS_BY_ERROR = { unauthorized: 401, 'not-found': 404, expired: 410, cancelled: 410, full: 409 } as const

/** Public name of each limit the routes apply, with its window, for the typed 429. */
const RATE_LIMITS: Record<string, { kind: 'create-challenge' | 'room-join'; definition: LimitDefinition }> = {
  [CHALLENGE_CREATION_LIMIT.name]: { kind: 'create-challenge', definition: CHALLENGE_CREATION_LIMIT },
  [ROOM_JOIN_LIMIT.name]: { kind: 'room-join', definition: ROOM_JOIN_LIMIT },
}

const invalid = (reply: FastifyReply, field: string) =>
  reply.code(400).send({ error: 'invalid-request', details: [{ field, code: 'invalid' }] })

export interface MatchRoutesOptions {
  identity: Identity
  webOrigin: string
  limits?: HttpLimits
  roomEvents?: RoomEvents
}

export const registerMatchRoutes = (app: FastifyInstance, { identity, webOrigin, limits, roomEvents }: MatchRoutesOptions) => {
  const { auth, db } = identity
  const repository = createMatchRepository({ db, webOrigin, limiter: limits?.limiter })

  app.register(async scope => {
    // Identities and invitations are never cached.
    scope.addHook('onRequest', async (_request, reply) => void reply.header('cache-control', 'no-store'))

    // Never echo error messages: they can carry queries and parameters (ADR-0018).
    scope.setErrorHandler((error: unknown, request: FastifyRequest, reply: FastifyReply) => {
      if (error instanceof RateLimitedError) {
        const applied = RATE_LIMITS[error.limit]
        if (applied) {
          limits?.rejections.record(error.limit)
          const body = matchErrorSchema.parse({
            error: 'rate-limited',
            limit: { kind: applied.kind, max: applied.definition.limit, windowSeconds: applied.definition.windowMs / 1000 },
            retryAfterSeconds: error.retryAfterSeconds,
          } satisfies MatchError)
          return reply.code(429).header('retry-after', String(error.retryAfterSeconds)).send(body)
        }
      }
      const status = (error as { statusCode?: number }).statusCode
      if (typeof status === 'number' && status >= 400 && status < 500) return reply.code(status).send({ error: 'invalid-request' })
      request.log.error({ err: error }, 'challenge request failed')
      return reply.code(500).send({ error: 'internal-error' })
    })

    /** The session's user and session ids, or null after answering 401. Renewal cookies travel with the response. */
    const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
      const { headers, response } = await auth.api.getIdentity({ headers: toWebHeaders(request.headers), returnHeaders: true })
      copyHeaders(headers, reply)
      if (response.identity && response.sessionId) return { userId: response.identity.id, sessionId: response.sessionId }
      void reply.code(401).send({ error: 'unauthorized' })
      return null
    }

    const failure = (reply: FastifyReply, result: MatchFailure) => {
      if (result.error === 'unauthorized') return reply.code(401).send({ error: 'unauthorized' })
      return reply.code(STATUS_BY_ERROR[result.error]).send(matchErrorSchema.parse({ error: result.error }))
    }

    scope.post('/api/matches', async (request, reply) => {
      const caller = await authenticate(request, reply)
      if (caller === null) return reply
      const body = createMatchRequestSchema.safeParse(request.body)
      if (!body.success) return invalid(reply, 'difficulty')
      const result = await repository.create({ ...caller, difficulty: body.data.difficulty })
      if (!result.ok) {
        if (result.error === 'quota-exceeded') {
          return reply.code(409).send(matchErrorSchema.parse({ error: 'quota-exceeded', limit: result.limit }))
        }
        return failure(reply, result)
      }
      const { ok: _ok, ...created } = result
      // Lifecycle events carry the match id and the caller's id only: never the code or the url (ADR-0018).
      request.log.info({ matchId: created.matchId, userId: caller.userId }, 'match.created')
      return reply.code(201).send(createMatchResponseSchema.parse(created))
    })

    // Public: the web shows the invitation before asking for an identity.
    scope.get<{ Params: { code: string } }>('/api/matches/:code', async (request, reply) => {
      const params = matchCodeParamsSchema.safeParse(request.params)
      if (!params.success) return invalid(reply, 'code')
      if (limits) await limits.limiter.enforce(ROOM_JOIN_LIMIT, limits.clientKey(request))
      // Public, but a caller with a session is told whether they are seated here: it is what lets the web take a player
      // who reopens the link straight back to their room. No session, or a stale one, is simply no hint.
      const viewer = await auth.api
        .getIdentity({ headers: toWebHeaders(request.headers), returnHeaders: true })
        .then(({ headers, response }) => {
          copyHeaders(headers, reply)
          return response.identity?.id
        })
        .catch(() => undefined)
      const result = await repository.preview(params.data.code, viewer)
      if (!result.ok) return failure(reply, result)
      return reply.send(matchPreviewSchema.parse(result.preview))
    })

    scope.post<{ Params: { code: string } }>('/api/matches/:code/cancel', async (request, reply) => {
      const caller = await authenticate(request, reply)
      if (caller === null) return reply
      const params = matchCodeParamsSchema.safeParse(request.params)
      if (!params.success) return invalid(reply, 'code')
      const result = await repository.cancel({ ...caller, code: params.data.code })
      if (!result.ok) return failure(reply, result)
      if (result.changed) request.log.info({ matchId: result.matchId, userId: caller.userId }, 'match.cancelled')
      roomEvents?.emit(params.data.code, result.matchId)
      return reply.send(cancelMatchResponseSchema.parse({ status: 'cancelled' }))
    })

    scope.post<{ Params: { code: string } }>('/api/matches/:code/release', async (request, reply) => {
      const caller = await authenticate(request, reply)
      if (caller === null) return reply
      const params = matchCodeParamsSchema.safeParse(request.params)
      if (!params.success) return invalid(reply, 'code')
      const result = await repository.release({ ...caller, code: params.data.code })
      if (!result.ok) return failure(reply, result)
      request.log.info({ matchId: result.matchId, userId: caller.userId }, 'reservation.released')
      roomEvents?.emit(params.data.code, result.matchId)
      return reply.send(releaseReservationResponseSchema.parse({ released: true }))
    })
  })
}
