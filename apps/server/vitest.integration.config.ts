import { defineConfig } from 'vitest/config'

// Needs DATABASE_URL pointing at a migrated Postgres (docker compose locally, a service container in CI).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.integration.test.ts'],
    // Integration tests share one database, so they run one file at a time.
    fileParallelism: false,
  },
})
