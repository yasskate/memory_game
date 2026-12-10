import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { buildApp } from './app'
import { loggerOptions } from './logging'

const captureLogs = () => {
  const lines: string[] = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString())
      callback()
    },
  })
  return { lines, stream }
}

describe('request logging', () => {
  it('logs the route pattern and never the query string, where magic-link tokens travel', async () => {
    const { lines, stream } = captureLogs()
    const app = buildApp({ checkDatabase: async () => {} }, { logger: loggerOptions('info', stream) })

    await app.inject({ method: 'GET', url: '/health?token=secret-token-123&email=ana@example.com' })
    await app.inject({ method: 'GET', url: '/api/auth/magic-link/verify?token=secret-token-123' })

    const output = lines.join('\n')
    expect(output).toContain('"route":"/health"')
    expect(output).toContain('"route":"unmatched"')
    expect(output).not.toContain('secret-token-123')
    expect(output).not.toContain('ana@example.com')
  })

  it('redacts cookies, authorization headers, and named secret fields', async () => {
    const { lines, stream } = captureLogs()
    const app = buildApp({ checkDatabase: async () => {} }, { logger: loggerOptions('info', stream) })
    await app.ready()

    app.log.info({ email: 'ana@example.com', token: 'abc', code: 'Ab3dEf9hIj', req: { headers: { cookie: 'session=1' } } })

    const output = lines.join('\n')
    expect(output).not.toContain('ana@example.com')
    expect(output).not.toContain('Ab3dEf9hIj')
    expect(output).not.toContain('session=1')
    expect(output).toContain('[redacted]')
  })
})
