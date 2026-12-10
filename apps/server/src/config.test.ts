import { describe, expect, it } from 'vitest'
import { loadConfig } from './config'

const DATABASE_URL = 'postgres://user:pass@localhost:5432/db'

describe('loadConfig', () => {
  it('applies defaults for everything but the database URL', () => {
    expect(loadConfig({ DATABASE_URL })).toEqual({
      port: 3000,
      host: '0.0.0.0',
      databaseUrl: DATABASE_URL,
      logLevel: 'info',
    })
  })

  it('reads the port Railway provides', () => {
    expect(loadConfig({ DATABASE_URL, PORT: '8080' }).port).toBe(8080)
  })

  it('requires a database URL', () => {
    expect(() => loadConfig({})).toThrow('DATABASE_URL is required')
  })

  it.each(['0', '70000', 'abc', '30.5'])('rejects the invalid port %s', PORT => {
    expect(() => loadConfig({ DATABASE_URL, PORT })).toThrow('PORT must be an integer')
  })
})
