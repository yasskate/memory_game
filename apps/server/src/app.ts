import Fastify, { type FastifyServerOptions } from 'fastify'

export interface AppDependencies {
  /** Resolves when the database is reachable; rejects otherwise. */
  checkDatabase: () => Promise<void>
}

export const buildApp = ({ checkDatabase }: AppDependencies, options: FastifyServerOptions = {}) => {
  const app = Fastify(options)

  // Railway's healthcheck: a deploy only goes live once this answers 200.
  app.get('/health', async (request, reply) => {
    try {
      await checkDatabase()
      return { status: 'ok' }
    } catch (error) {
      request.log.error({ err: error }, 'health check failed: database unreachable')
      return reply.code(503).send({ status: 'unavailable' })
    }
  })

  return app
}
