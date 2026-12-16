import type { LightMyRequestResponse } from 'fastify'
import { buildApp } from '../app'
import { createIdentity } from '../auth/identity'
import type { Database } from '../db/client'
import type { HttpLimits } from '../limits/http'

export const WEB = 'https://web.test'
export const API = 'https://api.test'

/** Real Better Auth over the test database, configured as index.ts does. */
export const createTestIdentity = (
  database: Database,
  options: { secureCookies?: boolean; db?: Database['db']; limits?: HttpLimits } = {},
) =>
  createIdentity({
    db: options.db ?? database.db,
    ...(options.limits && { reserveGuestSlot: options.limits.reserveGuestSlot }),
    config: {
      authSecret: 'integration-test-secret-0123456789abcdef',
      authUrl: API,
      webOrigin: WEB,
      secureCookies: options.secureCookies ?? true,
    },
  })

/** Builds the real app (real Better Auth over the test database) the way index.ts does. */
export const createIdentityApp = (
  database: Database,
  options: { secureCookies?: boolean; logger?: Parameters<typeof buildApp>[1]; db?: Database['db']; limits?: HttpLimits; versusEnabled?: boolean } = {},
) => {
  const identity = createTestIdentity(database, options)
  return buildApp(
    { checkDatabase: database.ping, version: 'dev', webOrigin: WEB, identity, ...(options.limits && { limits: options.limits }), ...(options.versusEnabled !== undefined && { versusEnabled: options.versusEnabled }) },
    options.logger ?? {},
  )
}

/** Headers of an application write from the web app. */
export const writeHeaders = (cookie?: string) => ({
  origin: WEB,
  'x-protocol-version': '1',
  'content-type': 'application/json',
  ...(cookie && { cookie }),
})

/** Every Set-Cookie of a response, as raw strings. */
export const setCookies = (response: LightMyRequestResponse): string[] => {
  const value = response.headers['set-cookie']
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}

/** The `name=value` pairs a browser would send back after this response. */
export const cookieHeader = (response: LightMyRequestResponse): string =>
  setCookies(response)
    .map(cookie => cookie.split(';')[0])
    .join('; ')

/** Value of the session cookie for tests that tamper with it. */
export const sessionCookie = (response: LightMyRequestResponse) => {
  const raw = setCookies(response).find(cookie => /session_token=/.test(cookie))
  if (!raw) throw new Error('no session cookie')
  return raw
}

/** The test database whose next `select` fails once, like a dropped connection that then recovers. */
export const flakyReads = (database: Database) => {
  let failNext = false
  const db = new Proxy(database.db, {
    get(target, property) {
      if (property === 'select' && failNext) {
        failNext = false
        return () => {
          throw new Error('connection reset by peer')
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { db, failNextRead: () => void (failNext = true) }
}
