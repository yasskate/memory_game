import { featuresResponseSchema } from '@memory-game/game'
import Fastify, { type FastifyServerOptions } from 'fastify'
import { registerIdentityRoutes } from './auth/routes'
import { registerMatchRoutes } from './matches/routes'
import type { Identity } from './auth/identity'
import { registerHttpSecurity } from './httpSecurity'
import type { HttpLimits } from './limits/http'
import type { RoomEvents } from './socket/roomEvents'

export interface AppDependencies {
  /** Resolves when the database is reachable; rejects otherwise. */
  checkDatabase: () => Promise<void>
  /** Deployed commit reported by /health so a release can verify what runs. */
  version: string
  /** The only browser origin allowed to call the API (ADR-0010). */
  webOrigin: string
  /** Guest sessions and nicknames (Better Auth + routes). Omitted by tests that exercise only the transport. */
  identity?: Identity
  /** Postgres-backed rate limits for HTTP routes. Omitted by tests that do not exercise them. */
  limits?: HttpLimits
  /** `VERSUS_ENABLED`: challenge routes answer 404 unless true. Closed when omitted. */
  versusEnabled?: boolean
  /** Told after a challenge is cancelled or released, so connected rooms refresh (phase 5, PR 5). */
  roomEvents?: RoomEvents
}

/** Request bodies are tiny; anything bigger is rejected (ADR-0018). */
export const BODY_LIMIT_BYTES = 16 * 1024

export const buildApp = ({ checkDatabase, version, webOrigin, identity, limits, versusEnabled = false, roomEvents }: AppDependencies, options: FastifyServerOptions = {}) => {
  const app = Fastify({ bodyLimit: BODY_LIMIT_BYTES, ...options })

  registerHttpSecurity(app, webOrigin)
  if (identity) registerIdentityRoutes(app, identity, limits)
  // Closed switch: the routes do not exist, so every challenge URL gets the generic 404 below.
  if (identity && versusEnabled) registerMatchRoutes(app, { identity, webOrigin, ...(limits && { limits }), ...(roomEvents && { roomEvents }) })

  // The web asks instead of guessing (phase 5, adjustment 2). No session; behind the protocol version check.
  app.get('/api/features', async (_request, reply) =>
    reply.header('cache-control', 'no-store').send(featuresResponseSchema.parse({ versus: versusEnabled })),
  )

  if (limits) app.addHook('onClose', async () => limits.rejections.flush())

  // Railway's healthcheck: a deploy only goes live once this answers 200.
  app.get('/health', async (request, reply) => {
    try {
      await checkDatabase()
      return { status: 'ok', version }
    } catch (error) {
      request.log.error({ err: error }, 'health check failed: database unreachable')
      return reply.code(503).send({ status: 'unavailable', version })
    }
  })

  // Fastify's default 404 logs the full URL, query string included; this one answers without echoing it.
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not-found' }))

  return app
}
