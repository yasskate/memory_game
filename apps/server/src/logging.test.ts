import { Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { buildApp } from './app'
import { isDiagnosticCode, loggerOptions, sanitizeError, scrubSecrets } from './logging'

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
    const app = buildApp({ checkDatabase: async () => {}, version: 'dev', webOrigin: 'https://web.test' }, { logger: loggerOptions('info', stream) })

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
    const app = buildApp({ checkDatabase: async () => {}, version: 'dev', webOrigin: 'https://web.test' }, { logger: loggerOptions('info', stream) })
    await app.ready()

    app.log.info({ email: 'ana@example.com', token: 'abc', code: 'Ab3dEf9hIj', req: { headers: { cookie: 'session=1' } } })

    const output = lines.join('\n')
    expect(output).not.toContain('ana@example.com')
    expect(output).not.toContain('Ab3dEf9hIj')
    expect(output).not.toContain('session=1')
    expect(output).toContain('[redacted]')
  })
})

describe('scrubSecrets', () => {
  it('removes URL credentials, emails, and sensitive query values', () => {
    const text = scrubSecrets(
      'connect postgres://memory:s3cret@db:5432/x failed for ana@example.com at /v?token=abc&page=2&Email=b@c.io',
    )
    expect(text).not.toContain('s3cret')
    expect(text).not.toContain('ana@example.com')
    expect(text).not.toContain('abc')
    expect(text).toContain('postgres://[redacted]@db:5432/x')
    expect(text).toContain('token=[redacted]')
    expect(text).toContain('page=2')
  })
})

describe('sanitizeError', () => {
  it('keeps type and code, scrubs messages, recurses into causes, and drops the stack', () => {
    const cause = Object.assign(new Error('auth failed for postgres://memory:s3cret@db/x'), { code: '28P01' })
    const error = Object.assign(new TypeError('cannot reach ana@example.com', { cause }), { code: 'ECONNREFUSED', password: 'hunter2' })

    const result = sanitizeError(error)

    expect(result).toEqual({
      type: 'TypeError',
      code: 'ECONNREFUSED',
      message: 'cannot reach [email]',
      cause: { type: 'Error', code: '28P01', message: 'auth failed for postgres://[redacted]@db/x' },
    })
    expect(JSON.stringify(result)).not.toContain('hunter2')
    expect(result).not.toHaveProperty('stack')
  })

  it('drops the query and parameters that drizzle puts in its message, keeping the cause', () => {
    const cause = Object.assign(new Error('duplicate key value violates unique constraint "user_email_unique"'), { code: '23505' })
    const error = new Error('Failed query: insert into "user" ("id", "email") values ($1, $2)\nparams: abc,ana@x.io', { cause })

    const result = sanitizeError(error)

    expect(result.message).toBe('Failed query')
    expect(JSON.stringify(result)).not.toMatch(/insert into|params|abc|x\.io/)
    expect(result.cause).toMatchObject({ code: '23505' })
  })

  it('stops recursing after three causes', () => {
    let error: Error = new Error('root')
    for (let i = 0; i < 6; i++) error = new Error(`level ${i}`, { cause: error })
    let depth = 0
    for (let node = sanitizeError(error).cause; node; node = node.cause) depth++
    expect(depth).toBe(3)
  })

  it('never leaks secrets from a failing /health check into the logs', async () => {
    const { lines, stream } = captureLogs()
    const cause = Object.assign(new Error('password authentication failed for postgres://memory:s3cret@db/x'), { code: '28P01' })
    const app = buildApp(
      {
        checkDatabase: async () => {
          throw Object.assign(new Error('cannot connect postgres://memory:s3cret@db/x as ana@example.com', { cause }), {
            code: 'ECONNREFUSED',
          })
        },
        version: 'dev',
        webOrigin: 'https://web.test',
      },
      { logger: loggerOptions('info', stream) },
    )

    const response = await app.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(503)
    const output = lines.join('\n')
    expect(output).not.toContain('s3cret')
    expect(output).not.toContain('ana@example.com')
    expect(output).toContain('ECONNREFUSED')
    expect(output).toContain('28P01')
  })
})

describe('scrubSecrets key/value pairs', () => {
  it('scrubs sensitive pairs and bearer tokens anywhere in the text', () => {
    const text = scrubSecrets(
      'bad config password=secret123, api_key: "abc123" Authorization: Bearer eyJhbGci.xyz and {"token":"t0k3n"}',
    )
    for (const leaked of ['secret123', 'abc123', 'eyJhbGci', 't0k3n']) expect(text).not.toContain(leaked)
    expect(text).toContain('password=[redacted]')
    expect(text).toContain('Bearer [redacted]')
  })

  it('leaves ordinary sentences alone', () => {
    const sentence = 'key concepts: the code path failed while reading the connection pool'
    expect(scrubSecrets(sentence.replace('concepts:', 'concepts'))).toBe(sentence.replace('concepts:', 'concepts'))
    expect(scrubSecrets('relation "users" does not exist at position 15')).toBe('relation "users" does not exist at position 15')
  })
})

describe('scrubSecrets quoted values', () => {
  it('redacts complete quoted values, including spaces, commas and escaped quotes', () => {
    const cases: [string, string, string[]][] = [
      ['password="red,blue-secret" next', 'password="[redacted]" next', ['blue-secret']],
      ['password="correct horse battery staple" next', 'password="[redacted]" next', ['horse', 'staple']],
      ["secret='single quoted; value' next", "secret='[redacted]' next", ['quoted', 'value']],
      ['password="pa\\"ss word" next', 'password="[redacted]" next', ['ss word']],
      ["password='correct''horse battery' next", "password='[redacted]' next", ['horse', 'battery']],
      ['password="say ""hi"" there" next', 'password="[redacted]" next', ['hi', 'there']],
      ['{"token":"a b,c"}', '{"token":"[redacted]"}', ['a b']],
    ]
    for (const [input, expected, leaks] of cases) {
      const output = scrubSecrets(input)
      expect(output).toBe(expected)
      for (const leak of leaks) expect(output).not.toContain(leak)
    }
  })

  it('does not leak quoted values through /health logs', async () => {
    const { lines, stream } = captureLogs()
    const app = buildApp(
      { checkDatabase: async () => { throw new Error('bad dsn password="correct horse battery staple" host=db') }, version: 'dev', webOrigin: 'https://web.test' },
      { logger: loggerOptions('info', stream) },
    )
    await app.inject({ method: 'GET', url: '/health' })
    const output = lines.join('\n')
    expect(output).not.toContain('horse')
    expect(output).not.toContain('staple')
    expect(output).toContain('host=db')
  })

  it('treats doubled quotes as escapes in /health logs', async () => {
    const { lines, stream } = captureLogs()
    const app = buildApp(
      { checkDatabase: async () => { throw new Error("bad dsn password='correct''horse battery' host=db") }, version: 'dev', webOrigin: 'https://web.test' },
      { logger: loggerOptions('info', stream) },
    )
    await app.inject({ method: 'GET', url: '/health' })
    const output = lines.join('\n')
    expect(output).not.toContain('horse')
    expect(output).not.toContain('battery')
    expect(output).toContain('host=db')
  })
})

describe('diagnostic error codes', () => {
  it('accepts SQLSTATE, network, ERR_ and FST_ codes only', () => {
    for (const code of ['28P01', '57P01', '23505', '08006', 'XX000', 'ECONNREFUSED', 'ERR_INVALID_URL', 'FST_ERR_CTP_BODY_TOO_LARGE']) {
      expect(isDiagnosticCode(code)).toBe(true)
    }
    for (const code of ['private-code-123', 'Ab3dEf9hIj', 'abcde', 'ENOENTX', 'AB123', 'ZORRO', '28ZZZ']) expect(isDiagnosticCode(code)).toBe(false)
  })

  it('keeps diagnostic codes in /health logs and drops anything else', async () => {
    const run = async (code: string) => {
      const { lines, stream } = captureLogs()
      const app = buildApp(
        { checkDatabase: async () => { throw Object.assign(new Error('boom'), { code }) }, version: 'dev', webOrigin: 'https://web.test' },
        { logger: loggerOptions('info', stream) },
      )
      await app.inject({ method: 'GET', url: '/health' })
      return lines.join('\n')
    }
    for (const code of ['private-code-123', 'Ab3dEf9hIj']) expect(await run(code)).not.toContain(code)
    for (const code of ['ECONNREFUSED', '28P01', 'ERR_INVALID_URL', 'FST_ERR_CTP_BODY_TOO_LARGE']) {
      expect(await run(code)).toContain(code)
    }
  })
})
