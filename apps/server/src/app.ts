import Fastify, { type FastifyServerOptions } from 'fastify'

export interface AppDependencies {
  /** Resolves when the database is reachable; rejects otherwise. */
  checkDatabase: () => Promise<void>
  /** Deployed commit reported by /health so a release can verify what runs. */
  version: string
}

/** Request bodies are tiny; anything bigger is rejected (ADR-0018). */
export const BODY_LIMIT_BYTES = 16 * 1024

export const buildApp = ({ checkDatabase, version }: AppDependencies, options: FastifyServerOptions = {}) => {
  const app = Fastify({ bodyLimit: BODY_LIMIT_BYTES, ...options })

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
