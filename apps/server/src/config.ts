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
