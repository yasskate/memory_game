import { defineConfig } from 'vitest/config'

// Unit tests only; tests that need Postgres live in *.integration.test.ts (vitest.integration.config.ts).
export default defineConfig({
  test: {
    environment: 'node',
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.integration.test.ts'],
  },
})
