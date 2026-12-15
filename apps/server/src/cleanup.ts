import { runCleanup } from './cleanup/tasks'
import { loadConfig } from './config'
import { createDatabase } from './db/client'
import { sanitizeError } from './logging'

// Entry point for Railway's cron service (ADR-0017): runs once and exits, leaving no open connections.
// On success it pings Healthchecks.io, which emails the owner if a day passes without a ping (ADR-0018).
const { databaseUrl } = loadConfig()
const healthcheckUrl = process.env.HEALTHCHECK_URL
const database = createDatabase(databaseUrl, { maxConnections: 1, statementTimeoutMs: 60_000 })

try {
  const result = await runCleanup(database.pool)
  console.log(JSON.stringify({ level: 'info', msg: 'cleanup.finished', ...result }))
  // A guest that could not be deleted is retried tomorrow, but the run must not look healthy.
  if (result.failedGuests > 0) {
    process.exitCode = 1
  } else if (healthcheckUrl) {
    await fetch(healthcheckUrl, { method: 'POST', signal: AbortSignal.timeout(10_000) }).catch(error => {
      console.error(JSON.stringify({ level: 'warn', msg: 'healthcheck ping failed', error: sanitizeError(error) }))
    })
  }
} catch (error) {
  console.error(JSON.stringify({ level: 'error', msg: 'cleanup.failed', error: sanitizeError(error) }))
  process.exitCode = 1
} finally {
  await database.close()
}
