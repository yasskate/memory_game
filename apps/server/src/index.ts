import { buildApp } from './app'
import { createIdentity } from './auth/identity'
import { loadServerConfig } from './config'
import { createDatabase } from './db/client'
import { createHttpLimits } from './limits/http'
import { loggerOptions } from './logging'

const config = loadServerConfig()
const database = createDatabase(config.databaseUrl)
const limits = createHttpLimits({
  pool: database.pool,
  secret: config.authSecret,
  clientIpHeader: config.clientIpHeader,
  log: (message, fields) => app.log.warn(fields, message),
})
const identity = createIdentity({
  db: database.db,
  config,
  reserveGuestSlot: limits.reserveGuestSlot,
  // Better Auth's own messages, already scrubbed (ADR-0018). `app` exists by the time anything is logged.
  log: (level, message) => app.log[level](message),
})
const app = buildApp(
  { checkDatabase: database.ping, version: config.version, webOrigin: config.webOrigin, identity, limits, versusEnabled: config.versusEnabled },
  { logger: loggerOptions(config.logLevel) },
)

// Railway sends SIGTERM before replacing an instance; finish in-flight requests, then close the pool.
const shutdown = async (signal: NodeJS.Signals) => {
  app.log.info({ signal }, 'shutting down')
  await app.close()
  await database.close()
  process.exit(0)
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)

try {
  await app.listen({ port: config.port, host: config.host })
} catch (error) {
  app.log.error(error)
  await database.close()
  process.exit(1)
}
