import { createDatabase } from '../db/client'

/** A connection to the migrated test database; integration tests need DATABASE_URL. */
export const connectTestDatabase = () => {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error('Integration tests need DATABASE_URL pointing at a migrated Postgres')
  return createDatabase(databaseUrl, { maxConnections: 2 })
}
