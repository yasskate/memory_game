import { describe, expect, it } from 'vitest'
import { BODY_LIMIT_BYTES, buildApp } from './app'

describe('GET /health', () => {
  it('answers 200 when the database is reachable', async () => {
    const app = buildApp({ checkDatabase: async () => {}, version: 'dev', webOrigin: 'https://web.test' })

    const response = await app.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok', version: 'dev' })
  })

  it('answers 503 when the database is unreachable', async () => {
    const app = buildApp({
      checkDatabase: async () => {
        throw new Error('connection refused')
      },
      version: 'dev',
      webOrigin: 'https://web.test',
    })

    const response = await app.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ status: 'unavailable', version: 'dev' })
  })
})

describe('unknown routes and large bodies', () => {
  it('answers 404 without echoing the requested URL', async () => {
    const app = buildApp({ checkDatabase: async () => {}, version: 'dev', webOrigin: 'https://web.test' })

    const response = await app.inject({ method: 'GET', url: '/nope?token=secret' })

    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'not-found' })
    expect(response.body).not.toContain('secret')
  })

  it('rejects request bodies over 16 KB', async () => {
    const app = buildApp({ checkDatabase: async () => {}, version: 'dev', webOrigin: 'https://web.test' })
    app.post('/echo', async request => request.body)

    const response = await app.inject({
      method: 'POST',
      url: '/echo',
      headers: { 'content-type': 'application/json', origin: 'https://web.test' },
      payload: JSON.stringify({ data: 'x'.repeat(BODY_LIMIT_BYTES) }),
    })

    expect(response.statusCode).toBe(413)
  })
})
