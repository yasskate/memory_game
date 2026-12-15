import { describe, expect, it } from 'vitest'
import { loadConfig, loadServerConfig } from './config'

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

describe('loadServerConfig', () => {
  const SECRET = 's3cret-'.repeat(6)
  const auth = { BETTER_AUTH_SECRET: SECRET, BETTER_AUTH_URL: 'https://api.example.com', WEB_ORIGIN: 'https://example.com' }
  const env = { DATABASE_URL, ...auth }

  it('adds the auth settings to the base configuration', () => {
    expect(loadServerConfig(env)).toEqual({
      ...loadConfig({ DATABASE_URL }),
      authSecret: SECRET,
      authUrl: 'https://api.example.com',
      webOrigin: 'https://example.com',
      secureCookies: true,
      versusEnabled: false,
    })
  })

  it('opens the versus switch only for the exact value "true" (closed by default)', () => {
    expect(loadServerConfig(env).versusEnabled).toBe(false)
    expect(loadServerConfig({ ...env, VERSUS_ENABLED: 'true' }).versusEnabled).toBe(true)
    for (const value of ['', 'false', 'TRUE', 'True', '1', 'yes', ' true', 'true ']) {
      expect(loadServerConfig({ ...env, VERSUS_ENABLED: value }).versusEnabled).toBe(false)
    }
  })

  it('trusts no proxy header by default and accepts only x-real-ip (case-insensitive) when configured', () => {
    expect(loadServerConfig(env)).not.toHaveProperty('clientIpHeader')
    expect(loadServerConfig({ ...env, CLIENT_IP_HEADER: 'X-Real-IP' }).clientIpHeader).toBe('x-real-ip')
    expect(() => loadServerConfig({ ...env, CLIENT_IP_HEADER: 'x-forwarded-for' })).toThrow('CLIENT_IP_HEADER')
  })

  it.each(['BETTER_AUTH_SECRET', 'BETTER_AUTH_URL', 'WEB_ORIGIN'])('fails closed without %s', name => {
    expect(() => loadServerConfig({ ...env, [name]: undefined })).toThrow(`${name} is required`)
    expect(() => loadServerConfig({ ...env, [name]: '' })).toThrow(`${name} is required`)
  })

  it('still requires the database URL', () => {
    expect(() => loadServerConfig(auth)).toThrow('DATABASE_URL is required')
  })

  it('rejects a short secret without printing it', () => {
    const short = 'too-short-secret'
    const error = catchError(() => loadServerConfig({ ...env, BETTER_AUTH_SECRET: short }))
    expect(error.message).toContain('BETTER_AUTH_SECRET')
    expect(error.message).not.toContain(short)
  })

  it.each(['not a url', 'ftp://api.example.com', 'https://api.example.com/path?token=1'])(
    'rejects the invalid BETTER_AUTH_URL %s without printing it',
    value => {
      const error = catchError(() => loadServerConfig({ ...env, BETTER_AUTH_URL: value }))
      expect(error.message).toContain('BETTER_AUTH_URL')
      expect(error.message).not.toContain(value)
    },
  )

  it.each(['example.com', 'https://example.com/', 'https://example.com/app', 'https://user:pw@example.com', 'ftp://example.com'])(
    'rejects WEB_ORIGIN %s, which is not a bare http(s) origin',
    value => {
      const error = catchError(() => loadServerConfig({ ...env, WEB_ORIGIN: value }))
      expect(error.message).toContain('WEB_ORIGIN')
      expect(error.message).not.toContain(value)
    },
  )

  it('accepts http on localhost for development', () => {
    const config = loadServerConfig({ ...env, BETTER_AUTH_URL: 'http://localhost:3000', WEB_ORIGIN: 'http://localhost:5173' })
    expect(config.webOrigin).toBe('http://localhost:5173')
  })

  it('requires https on Railway', () => {
    const railway = { RAILWAY_ENVIRONMENT_NAME: 'staging', RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40) }
    expect(() => loadServerConfig({ ...env, ...railway, BETTER_AUTH_URL: 'http://api.example.com' })).toThrow('BETTER_AUTH_URL')
    expect(() => loadServerConfig({ ...env, ...railway, WEB_ORIGIN: 'http://example.com' })).toThrow('WEB_ORIGIN')
    expect(loadServerConfig({ ...env, ...railway }).authUrl).toBe('https://api.example.com')
  })
})

describe('loadConfig (migrate and cleanup)', () => {
  it('does not need, read or return the auth variables', () => {
    const config = loadConfig({ DATABASE_URL })
    expect(Object.keys(config).sort()).toEqual(['databaseUrl', 'host', 'logLevel', 'port', 'version'])
  })

  it('does not choke on invalid auth variables it ignores', () => {
    expect(() => loadConfig({ DATABASE_URL, BETTER_AUTH_URL: 'garbage', WEB_ORIGIN: 'garbage' })).not.toThrow()
  })
})

function catchError(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected the call to throw')
}

describe('secureCookies (phase 4, adjustment 4)', () => {
  const base = {
    DATABASE_URL,
    BETTER_AUTH_SECRET: 's3cret-'.repeat(6),
    BETTER_AUTH_URL: 'http://localhost:3000',
    WEB_ORIGIN: 'http://localhost:5173',
  }

  it('is on by default and for every NODE_ENV but development', () => {
    for (const NODE_ENV of [undefined, 'production', 'test', 'staging', 'Development']) {
      expect(loadServerConfig({ ...base, NODE_ENV }).secureCookies).toBe(true)
    }
  })

  it('is off only with NODE_ENV=development and no Railway environment', () => {
    expect(loadServerConfig({ ...base, NODE_ENV: 'development' }).secureCookies).toBe(false)
  })

  it.each([undefined, 'development', 'production', 'test'])(
    'never turns off on Railway, whatever NODE_ENV is (%s)',
    NODE_ENV => {
      const railway = {
        ...base,
        BETTER_AUTH_URL: 'https://api.example.com',
        WEB_ORIGIN: 'https://example.com',
        RAILWAY_ENVIRONMENT_NAME: 'staging',
        RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
      }
      expect(loadServerConfig({ ...railway, NODE_ENV }).secureCookies).toBe(true)
    },
  )

  it('treats an empty RAILWAY_ENVIRONMENT_NAME as Railway: presence decides, never truthiness', () => {
    const railway = { ...base, BETTER_AUTH_URL: 'https://api.example.com', WEB_ORIGIN: 'https://example.com', RAILWAY_ENVIRONMENT_NAME: '' }
    expect(loadServerConfig({ ...railway, NODE_ENV: 'development' }).secureCookies).toBe(true)
    // ...and Railway's https requirement applies too.
    expect(() => loadServerConfig({ ...base, RAILWAY_ENVIRONMENT_NAME: '', NODE_ENV: 'development' })).toThrow('BETTER_AUTH_URL')
  })
})
