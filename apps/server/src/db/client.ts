import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema'

export const createDatabase = (databaseUrl: string) => {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 })
  const db = drizzle(pool, { schema })

  return {
    db,
    /** Resolves when the database answers a trivial query. */
    ping: async () => {
      await pool.query('select 1')
    },
    close: () => pool.end(),
  }
}

export type Database = ReturnType<typeof createDatabase>
