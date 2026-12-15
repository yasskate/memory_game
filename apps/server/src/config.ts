import type { ClientIpHeader } from './limits/clientIp'

export interface Config {
  port: number
  host: string
  databaseUrl: string
  logLevel: string
  /** Deployed commit (full SHA), or "dev" outside Railway. */
  version: string
}

const FULL_SHA = /^[0-9a-f]{40}$/

const resolveVersion = (env: NodeJS.ProcessEnv): string => {
  const sha = env.RAILWAY_GIT_COMMIT_SHA
  const valid = sha !== undefined && FULL_SHA.test(sha)
  // On Railway the SHA is how a release verifies what runs; fail closed without it.
  if (env.RAILWAY_ENVIRONMENT_NAME) {
    if (!valid) throw new Error('RAILWAY_GIT_COMMIT_SHA must be a 40-character lowercase hex SHA on Railway')
    return sha
  }
  return valid ? sha : 'dev'
}

/** Reads the server configuration from the environment, failing fast on missing or invalid values. */
export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required')

  const port = Number(env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535, received ${env.PORT}`)
  }

  const version = resolveVersion(env)

  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    databaseUrl,
    logLevel: env.LOG_LEVEL ?? 'info',
    version,
  }
}

export interface ServerConfig extends Config {
  /** Signs and encrypts Better Auth data. Secret: never log it. */
  authSecret: string
  /** Public base URL of this API (no path), where Better Auth lives. */
  authUrl: string
  /** The only browser origin allowed to send credentials (ADR-0010). */
  webOrigin: string
  /**
   * Session cookie is `Secure` with the `__Secure-` prefix (ADR-0010). False only for local development
   * (`NODE_ENV=development` and no `RAILWAY_ENVIRONMENT_NAME`): browsers do not store Secure cookies over http.
   */
  secureCookies: boolean
  /** Header carrying the real client IP behind the proxy; absent = use the socket address. See limits/clientIp.ts. */
  clientIpHeader?: ClientIpHeader
  /**
   * `VERSUS_ENABLED=true` opens the challenge routes (and, later, Socket.IO). Any other value or none keeps
   * them closed (404), so a half-built feature never reaches production by accident (phase 5, adjustment 1).
   */
  versusEnabled: boolean
}

const MIN_SECRET_LENGTH = 32
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

const required = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

/** A bare origin (no path, query, credentials or trailing slash). Errors name the variable, never its value. */
const parseOrigin = (name: string, value: string, requireHttps: boolean): string => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must be an http(s) origin such as https://host.test`)
  }
  const httpsOnly = requireHttps || !LOOPBACK_HOSTS.has(url.hostname)
  const protocolOk = url.protocol === 'https:' || (!httpsOnly && url.protocol === 'http:')
  if (!protocolOk || url.origin !== value) {
    throw new Error(
      `${name} must be a bare origin such as https://host.test (https, except http on localhost outside Railway)`,
    )
  }
  return url.origin
}

const parseClientIpHeader = (value: string | undefined): { clientIpHeader?: ClientIpHeader } => {
  if (value === undefined || value === '') return {}
  if (value.toLowerCase() !== 'x-real-ip') throw new Error('CLIENT_IP_HEADER must be unset or x-real-ip')
  return { clientIpHeader: 'x-real-ip' }
}

/**
 * Configuration of the long-running server: the base settings plus the auth ones. migrate and cleanup use
 * loadConfig and must start without these (they hold no auth secret). Fails closed; messages never include values.
 */
export const loadServerConfig = (env: NodeJS.ProcessEnv = process.env): ServerConfig => {
  const base = loadConfig(env)
  const secret = required(env, 'BETTER_AUTH_SECRET')
  const authUrl = required(env, 'BETTER_AUTH_URL')
  const webOrigin = required(env, 'WEB_ORIGIN')

  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`BETTER_AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters`)
  }
  // Presence, not truthiness: an empty value still means Railway.
  const onRailway = env.RAILWAY_ENVIRONMENT_NAME !== undefined
  const requireHttps = onRailway

  return {
    ...base,
    authSecret: secret,
    authUrl: parseOrigin('BETTER_AUTH_URL', authUrl, requireHttps),
    webOrigin: parseOrigin('WEB_ORIGIN', webOrigin, requireHttps),
    // The only relaxation: never on Railway, whatever NODE_ENV says.
    secureCookies: onRailway || env.NODE_ENV !== 'development',
    ...parseClientIpHeader(env.CLIENT_IP_HEADER),
    versusEnabled: env.VERSUS_ENABLED === 'true',
  }
}
