import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { loadConfig } from './config'
import { createDatabase } from './db/client'

// Runs from src/ (tsx) in development and from dist/ in the image; migrations live next to both, in ../drizzle.
const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../drizzle')

const { databaseUrl } = loadConfig()
const database = createDatabase(databaseUrl)

try {
  await migrate(database.db, { migrationsFolder })
  console.log('migrations applied')
} finally {
  await database.close()
}
