import { Writable } from 'node:stream'
import { apiErrorSchema } from '@memory-game/game'
import { describe, expect, it } from 'vitest'
import { buildApp } from './app'
import { loggerOptions } from './logging'

const WEB = 'https://web.test'
const OTHER = 'https://evil.test'

const build = (options = {}) => {
  const app = buildApp({ checkDatabase: async () => {}, version: 'dev', webOrigin: WEB }, options)
  // Test-only routes: the real /api routes arrive in later PRs.
  app.get('/api/thing', async () => ({ ok: true }))
  app.post('/api/thing', async () => ({ ok: true }))
  app.get('/api/auth/x', async () => ({ ok: true }))
  app.post('/api/auth/x', async () => ({ ok: true }))
  return app
}

const v1 = { 'x-protocol-version': '1' }

describe('CORS', () => {
  it('answers a preflight from the allowed origin with credentials, methods and headers, without the version header', async () => {
    const response = await build().inject({
      method: 'OPTIONS',
      url: '/api/thing',
      headers: { origin: WEB, 'access-control-request-method': 'POST' },
    })

    expect(response.statusCode).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe(WEB)
    expect(response.headers['access-control-allow-credentials']).toBe('true')
    expect(response.headers['access-control-allow-methods']).toBe('GET, POST, PATCH, DELETE, OPTIONS')
    const allowed = String(response.headers['access-control-allow-headers']).toLowerCase()
    expect(allowed).toContain('content-type')
    expect(allowed).toContain('x-protocol-version')
    expect(response.headers.vary).toContain('Origin')
  })

  it('gives a preflight from another origin no CORS headers', async () => {
    const response = await build().inject({ method: 'OPTIONS', url: '/api/thing', headers: { origin: OTHER } })

    expect(response.statusCode).toBe(204)
    for (const name of Object.keys(response.headers)) expect(name).not.toMatch(/^access-control-/)
  })

  it('never answers with a wildcard origin', async () => {
    for (const origin of [WEB, OTHER, undefined]) {
      const response = await build().inject({ method: 'GET', url: '/health', headers: origin ? { origin } : {} })
      expect(response.headers['access-control-allow-origin']).not.toBe('*')
    }
  })

  it('adds credentials headers to actual responses only for the allowed origin', async () => {
    const app = build()
    const allowed = await app.inject({ method: 'GET', url: '/api/thing', headers: { ...v1, origin: WEB } })
    const rejected = await app.inject({ method: 'GET', url: '/api/thing', headers: { ...v1, origin: OTHER } })

    expect(allowed.headers['access-control-allow-origin']).toBe(WEB)
    expect(allowed.headers['access-control-allow-credentials']).toBe('true')
    expect(rejected.headers['access-control-allow-origin']).toBeUndefined()
    expect(rejected.headers['access-control-allow-credentials']).toBeUndefined()
  })

  it('lets the browser read the 403 and 426 errors from the allowed origin', async () => {
    const app = build()
    const noVersion = await app.inject({ method: 'GET', url: '/api/thing', headers: { origin: WEB } })
    expect(noVersion.statusCode).toBe(426)
    expect(noVersion.headers['access-control-allow-origin']).toBe(WEB)
  })
})

describe('Origin check on writes', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('rejects %s with no Origin', async method => {
    const response = await build().inject({ method: method as 'POST', url: '/api/thing', headers: v1 })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'forbidden-origin' })
    expect(apiErrorSchema.safeParse(response.json()).success).toBe(true)
  })

  it.each([OTHER, 'null', `${WEB}.evil.test`, `${WEB}/`, 'http://web.test'])('rejects a write from Origin %s', async origin => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { ...v1, origin } })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'forbidden-origin' })
  })

  it('lets a write from the configured origin through', async () => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { ...v1, origin: WEB } })

    expect(response.statusCode).toBe(200)
  })

  it('does not require Origin on GET or HEAD', async () => {
    const app = build()
    expect((await app.inject({ method: 'GET', url: '/api/thing', headers: v1 })).statusCode).toBe(200)
    expect((await app.inject({ method: 'HEAD', url: '/api/thing', headers: v1 })).statusCode).toBe(200)
  })

  it('checks the Origin before the protocol version', async () => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { origin: OTHER } })

    expect(response.statusCode).toBe(403)
  })
})

describe('protocol version', () => {
  it('accepts version 1', async () => {
    const response = await build().inject({ method: 'GET', url: '/api/thing', headers: v1 })

    expect(response.statusCode).toBe(200)
  })

  it.each([undefined, '', 'abc', '1.5', '1.0', '1abc', '-1', '+1', '0', '000', ' ', ' 1', '1 ', '0x1', '1e0'])('answers 426 old for %j', async value => {
    const headers = value === undefined ? {} : { 'x-protocol-version': value }
    const response = await build().inject({ method: 'GET', url: '/api/thing', headers })

    expect(response.statusCode).toBe(426)
    expect(response.json()).toEqual({ error: 'version-unsupported', client: 'old' })
    expect(apiErrorSchema.safeParse(response.json()).success).toBe(true)
  })

  it.each(['2', '99', '1000000000', '0002', '9'.repeat(30)])('answers 426 new for version %s', async value => {
    const response = await build().inject({ method: 'GET', url: '/api/thing', headers: { 'x-protocol-version': value } })

    expect(response.statusCode).toBe(426)
    expect(response.json()).toEqual({ error: 'version-unsupported', client: 'new' })
  })

  it('accepts leading zeros as the same number and does not trim whitespace', async () => {
    const app = build()
    expect((await app.inject({ method: 'GET', url: '/api/thing', headers: { 'x-protocol-version': '0001' } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/thing', headers: { 'x-protocol-version': ' 1' } })).statusCode).toBe(426)
  })

  it('applies to writes with the right Origin', async () => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { origin: WEB } })

    expect(response.statusCode).toBe(426)
  })

  it('applies to unknown /api routes but not to unknown routes elsewhere', async () => {
    const app = build()
    expect((await app.inject({ method: 'GET', url: '/api/missing' })).statusCode).toBe(426)
    expect((await app.inject({ method: 'GET', url: '/nope' })).statusCode).toBe(404)
  })

  it('does not exempt look-alikes of /api/auth', async () => {
    const app = build()
    app.get('/api/authx', async () => ({ ok: true }))
    expect((await app.inject({ method: 'GET', url: '/api/authx' })).statusCode).toBe(426)
    expect((await app.inject({ method: 'GET', url: '/api/auth-x/y?next=/api/auth/x' })).statusCode).toBe(426)
  })

  it('exempts /health, which needs neither version nor Origin', async () => {
    const response = await build().inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(200)
  })

  it('exempts OPTIONS', async () => {
    const response = await build().inject({ method: 'OPTIONS', url: '/api/thing', headers: { origin: WEB } })

    expect(response.statusCode).toBe(204)
  })
})

describe('/api/auth/*', () => {
  it('needs no version, and accepts one when the client sends it anyway', async () => {
    const app = build()
    expect((await app.inject({ method: 'GET', url: '/api/auth/x' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/auth/x', headers: v1 })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/auth/x', headers: { 'x-protocol-version': '7' } })).statusCode).toBe(200)
  })

  it('still requires the Origin on writes', async () => {
    const app = build()
    const missing = await app.inject({ method: 'POST', url: '/api/auth/x' })
    const wrong = await app.inject({ method: 'POST', url: '/api/auth/x', headers: { origin: OTHER } })
    const right = await app.inject({ method: 'POST', url: '/api/auth/x', headers: { origin: WEB, ...v1 } })
    const rightNoVersion = await app.inject({ method: 'POST', url: '/api/auth/x', headers: { origin: WEB } })

    expect(missing.statusCode).toBe(403)
    expect(wrong.statusCode).toBe(403)
    expect(right.statusCode).toBe(200)
    expect(rightNoVersion.statusCode).toBe(200)
  })
})

describe('hooks versus body parsing and error CORS headers', () => {
  const json = { 'content-type': 'application/json' }
  const bad = '{not json'
  const big = JSON.stringify({ data: 'x'.repeat(20 * 1024) })

  it.each([bad, big])('rejects the Origin before parsing the body', async payload => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { ...json, ...v1, origin: OTHER }, payload })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'forbidden-origin' })
  })

  it.each([bad, big])('rejects the version before parsing the body', async payload => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { ...json, origin: WEB }, payload })

    expect(response.statusCode).toBe(426)
  })

  it.each([
    [bad, 400],
    [big, 413],
  ])('keeps CORS headers on body errors', async (payload, status) => {
    const response = await build().inject({ method: 'POST', url: '/api/thing', headers: { ...json, ...v1, origin: WEB }, payload })

    expect(response.statusCode).toBe(status)
    expect(response.headers['access-control-allow-origin']).toBe(WEB)
    expect(response.headers['access-control-allow-credentials']).toBe('true')
    expect(response.headers.vary).toContain('Origin')
  })

  it('keeps CORS headers on 404 and on a 503 from /health', async () => {
    const down = buildApp({ checkDatabase: async () => { throw new Error('down') }, version: 'dev', webOrigin: WEB })
    const notFound = await build().inject({ method: 'GET', url: '/nope', headers: { origin: WEB } })
    const unavailable = await down.inject({ method: 'GET', url: '/health', headers: { origin: WEB } })

    expect(notFound.statusCode).toBe(404)
    expect(unavailable.statusCode).toBe(503)
    for (const response of [notFound, unavailable]) {
      expect(response.headers['access-control-allow-origin']).toBe(WEB)
      expect(response.headers['access-control-allow-credentials']).toBe('true')
    }
  })

  it('sends Vary: Origin for a rejected origin and without Origin', async () => {
    const app = build()
    for (const headers of [{ origin: OTHER }, {}]) {
      const response = await app.inject({ method: 'GET', url: '/health', headers })
      expect(response.headers.vary).toContain('Origin')
    }
  })
})

describe('logging of rejected requests', () => {
  it('never logs the query, cookies or origins', async () => {
    const lines: string[] = []
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString())
        callback()
      },
    })
    const app = build({ logger: loggerOptions('info', stream) })

    await app.inject({
      method: 'POST',
      url: '/api/thing?token=secret-token-123',
      headers: { origin: 'https://secret-origin.test', cookie: 'session=secret-cookie-456' },
    })
    await app.inject({ method: 'GET', url: '/api/thing?code=secret-code-789', headers: { cookie: 'session=secret-cookie-456' } })

    const output = lines.join('\n')
    expect(output).toContain('"statusCode":403')
    expect(output).toContain('"statusCode":426')
    for (const secret of ['secret-token-123', 'secret-cookie-456', 'secret-code-789', 'secret-origin']) {
      expect(output).not.toContain(secret)
    }
  })
})
