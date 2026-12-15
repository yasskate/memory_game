import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { createAuthMiddleware } from 'better-auth/api'
import { anonymous } from 'better-auth/plugins'
import { sql } from 'drizzle-orm'
import type { ServerConfig } from '../config'
import type { Database } from '../db/client'
import * as schema from '../db/schema'
import { scrubSecrets } from '../logging'
import { touchUserActivity } from './activity'
import { SESSION_EXPIRES_IN_SECONDS, SESSION_UPDATE_AGE_SECONDS } from './sessionPolicy'
import { guestIdentity, type ReserveGuestSlot } from './guestPlugin'
import { withTransactionScope } from './nicknameLock'

export { SESSION_EXPIRES_IN_SECONDS, SESSION_UPDATE_AGE_SECONDS }

export type AuthConfig = Pick<ServerConfig, 'authSecret' | 'authUrl' | 'webOrigin' | 'secureCookies'>
export type AuthLog = (level: 'error' | 'warn', message: string) => void

export const createAuth = ({
  db,
  config,
  log,
  reserveGuestSlot,
}: {
  db: Database['db']
  config: AuthConfig
  log?: AuthLog
  reserveGuestSlot?: ReserveGuestSlot
}) =>
  betterAuth({
    secret: config.authSecret,
    baseURL: config.authUrl,
    basePath: '/api/auth',
    // The only browser origin; Better Auth's own origin check on writes uses it (ADR-0010).
    trustedOrigins: [config.webOrigin],
    database: drizzleAdapter(withTransactionScope(db), { provider: 'pg', schema, transaction: true }),
    session: { expiresIn: SESSION_EXPIRES_IN_SECONDS, updateAge: SESSION_UPDATE_AGE_SECONDS },
    user: {
      additionalFields: {
        // Property names of src/db/schema.ts. Never accepted from request bodies.
        nickname: { type: 'string', required: false, input: false },
        nicknameKey: { type: 'string', required: false, input: false },
      },
    },
    hooks: {
      // Signing out deletes the session, the only other trace of the last visit: record the activity first.
      before: createAuthMiddleware(async ctx => {
        if (ctx.path !== '/sign-out') return
        const token = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret)
        if (!token) return
        const found = await db.execute<{ user_id: string }>(
          sql`select user_id from session where token = ${token} and expires_at > now()`,
        )
        const userId = found.rows[0]?.user_id
        if (userId) await touchUserActivity(db, userId)
      }),
    },
    emailAndPassword: { enabled: false },
    advanced: {
      // true: `__Secure-` prefix and Secure. false only in local development (config.ts).
      useSecureCookies: config.secureCookies,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: config.secureCookies },
      // Host-only cookie: no Domain, so no cross-subdomain sharing (ADR-0010).
      crossSubDomainCookies: { enabled: false },
    },
    telemetry: { enabled: false },
    // ADR-0018: its logger receives arguments with queries, request data and errors; only the scrubbed message goes out.
    logger: {
      level: 'warn',
      log: (level, message) => {
        if (level === 'error' || level === 'warn') log?.(level, scrubSecrets(String(message)))
      },
    },
    plugins: [anonymous({ disableDeleteAnonymousUser: true }), guestIdentity({ ...(reserveGuestSlot && { reserveSlot: reserveGuestSlot }) })],
  })

export type Auth = ReturnType<typeof createAuth>
