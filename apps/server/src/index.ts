import { buildApp } from './app'
import { loadServerConfig } from './config'
import { createDatabase } from './db/client'
import { loggerOptions } from './logging'

const config = loadServerConfig()
const database = createDatabase(config.databaseUrl)
const app = buildApp({ checkDatabase: database.ping, version: config.version, webOrigin: config.webOrigin }, { logger: loggerOptions(config.logLevel) })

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
