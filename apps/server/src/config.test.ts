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
      version: 'dev',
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

  describe('version', () => {
    const SHA = 'a'.repeat(39) + '1'
    const onRailway = { DATABASE_URL, RAILWAY_ENVIRONMENT_NAME: 'staging' }

    it('uses the commit Railway injects', () => {
      expect(loadConfig({ ...onRailway, RAILWAY_GIT_COMMIT_SHA: SHA }).version).toBe(SHA)
    })

    it('refuses to start on Railway without the commit', () => {
      expect(() => loadConfig(onRailway)).toThrow('RAILWAY_GIT_COMMIT_SHA')
    })

    it.each(['abc123', 'A'.repeat(40), 'g'.repeat(40), ''])('refuses the invalid commit "%s" on Railway', sha => {
      expect(() => loadConfig({ ...onRailway, RAILWAY_GIT_COMMIT_SHA: sha })).toThrow('RAILWAY_GIT_COMMIT_SHA')
    })

    it('accepts a valid commit off Railway', () => {
      expect(loadConfig({ DATABASE_URL, RAILWAY_GIT_COMMIT_SHA: SHA }).version).toBe(SHA)
    })

    it.each([undefined, 'abc123', 'A'.repeat(40)])('falls back to "dev" off Railway for %s', sha => {
      expect(loadConfig({ DATABASE_URL, RAILWAY_GIT_COMMIT_SHA: sha }).version).toBe('dev')
    })
  })
})
