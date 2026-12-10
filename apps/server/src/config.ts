export interface Config {
  port: number
  host: string
  databaseUrl: string
  logLevel: string
}

/** Reads the server configuration from the environment, failing fast on missing or invalid values. */
export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required')

  const port = Number(env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be an integer between 1 and 65535, received ${env.PORT}`)
  }

  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    databaseUrl,
    logLevel: env.LOG_LEVEL ?? 'info',
  }
}
