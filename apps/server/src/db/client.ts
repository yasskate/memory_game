import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema'

export interface DatabaseOptions {
  /** Session `lock_timeout` in ms; migrations use it to fail instead of freezing the database (ADR-0006). */
  lockTimeoutMs?: number
  /** Session `statement_timeout` in ms. */
  statementTimeoutMs?: number
  maxConnections?: number
}

export const createDatabase = (databaseUrl: string, options: DatabaseOptions = {}) => {
  const sessionSettings = [
    options.lockTimeoutMs !== undefined && `-c lock_timeout=${options.lockTimeoutMs}`,
    options.statementTimeoutMs !== undefined && `-c statement_timeout=${options.statementTimeoutMs}`,
  ].filter(Boolean)

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: options.maxConnections ?? 10,
    // Close idle connections so the staging server can sleep when nobody plays (ADR-0016).
    idleTimeoutMillis: 30_000,
    ...(sessionSettings.length > 0 && { options: sessionSettings.join(' ') }),
  })
  const db = drizzle(pool, { schema })

  return {
    db,
    pool,
    /** Resolves when the database answers a trivial query. */
    ping: async () => {
      await pool.query('select 1')
    },
    close: () => pool.end(),
  }
}

export type Database = ReturnType<typeof createDatabase>
