import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { loadConfig } from './config'
import { createDatabase } from './db/client'
import { sanitizeError } from './logging'

// Runs once per deploy, in Railway's pre-deploy step (ADR-0006). Migrations live in ../drizzle next to
// both src/ (tsx) and dist/ (the image). MIGRATIONS_DIR overrides it; CI uses that to apply main's
// migrations before the branch's.
const migrationsFolder =
  process.env.MIGRATIONS_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle')

const { databaseUrl } = loadConfig()
const database = createDatabase(databaseUrl, { lockTimeoutMs: 5_000, statementTimeoutMs: 60_000, maxConnections: 1 })

try {
  await migrate(database.db, { migrationsFolder })
  console.log(JSON.stringify({ level: 'info', msg: 'migrations applied', migrationsFolder }))
} catch (error) {
  console.error(JSON.stringify({ level: 'error', msg: 'migrations failed', error: sanitizeError(error) }))
  process.exitCode = 1
} finally {
  await database.close()
}
