import { describe, expect, it } from 'vitest'
import { buildApp } from './app'

describe('GET /health', () => {
  it('answers 200 when the database is reachable', async () => {
    const app = buildApp({ checkDatabase: async () => {} })

    const response = await app.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok' })
  })

  it('answers 503 when the database is unreachable', async () => {
    const app = buildApp({
      checkDatabase: async () => {
        throw new Error('connection refused')
      },
    })

    const response = await app.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ status: 'unavailable' })
  })
})
