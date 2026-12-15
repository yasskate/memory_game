import { nicknameKey } from '@memory-game/game'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, isAPIError } from 'better-auth/api'
import { deleteSessionCookie, setSessionCookie } from 'better-auth/cookies'
import { sql } from 'drizzle-orm'
import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { TransactionLike } from '../limits/limiter'
import { touchUserActivity } from './activity'
import { currentTransaction, isRegisteredNickname, lockNickname } from './nicknameLock'

/** What the web app learns about the user. Never carries tokens, emails or Better Auth internals. */
export interface PublicIdentity {
  id: string
  nickname: string
  isGuest: boolean
}

export const toPublicIdentity = (user: { id: string; nickname?: unknown; isAnonymous?: unknown }): PublicIdentity => ({
  id: user.id,
  nickname: typeof user.nickname === 'string' ? user.nickname : '',
  isGuest: user.isAnonymous === true,
})

// Already validated by the route (@memory-game/game); this only types the internal call.
const nicknameBody = z.object({ nickname: z.string() })
// createGuest also receives the quota subject (a keyed hash computed by the route). Internal: this endpoint is not mounted over HTTP.
const createGuestBody = nicknameBody.extend({ quotaKey: z.string().optional() })

/**
 * Takes one guest-creation slot for a subject inside the creation transaction (throws `RateLimitedError` when the
 * quota is spent, which rolls the transaction back). Slot and guest commit or roll back together.
 */
export type ReserveGuestSlot = (tx: TransactionLike, subject: string) => Promise<void>

type CookieArgs = Parameters<typeof setSessionCookie>[1]
type Session = CookieArgs['session']
type User = CookieArgs['user'] & Record<string, unknown>

export const FORBIDDEN = { code: 'FORBIDDEN', message: 'forbidden' } as const

type EndpointContext = Parameters<typeof setSessionCookie>[0]
type Current = { session: Session; user: User }

/**
 * The session of the request, or null when there is none (no cookie, bad signature, unknown or expired token).
 * Unlike Better Auth's getSessionFromCtx, a database failure is thrown, not turned into null: "could not check"
 * must never look like "no session", or a transient error would mint a second identity over the first.
 */
const readToken = (ctx: EndpointContext) =>
  ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret)

const readSession = async (ctx: EndpointContext): Promise<Current | null> => {
  const token = await readToken(ctx)
  if (!token) return null
  const found = await ctx.context.internalAdapter.findSession(token)
  if (!found || found.session.expiresAt.getTime() <= Date.now()) return null
  return { session: found.session as Session, user: found.user as User }
}

type Trx = Parameters<Parameters<EndpointContext['context']['adapter']['transaction']>[0]>[0]

/**
 * Inside the write's transaction: confirms the session still exists (row lock, so a concurrent sign-out waits
 * for the commit or has already won) and, when it is due (by the locked row's expiry), extends it (sliding renewal, ADR-0019). Losing the
 * session throws 401, which rolls the write back: authorization lost is never reported as success.
 * Returns the renewed session; the caller sets its cookie only after the commit.
 */
const isRenewalDue = (ctx: EndpointContext, expiresAt: Date) => {
  const { expiresIn, updateAge } = ctx.context.sessionConfig
  return expiresAt.getTime() - expiresIn * 1000 + updateAge * 1000 <= Date.now()
}

const confirmAndRenew = async (ctx: EndpointContext, trx: Trx, { session }: Current): Promise<Session | null> => {
  const locked = await currentTransaction().execute<{ expires_at: Date | string }>(
    sql`select expires_at from session where token = ${session.token} for update`,
  )
  // Judge the locked row, not the copy read before waiting: the session may have expired meanwhile.
  const lockedExpiry = locked.rows[0]?.expires_at
  // Drizzle's raw results may carry timestamps as strings.
  const expiresAt = lockedExpiry === undefined ? undefined : new Date(lockedExpiry)
  if (!expiresAt || expiresAt.getTime() <= Date.now()) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED)
  if (!isRenewalDue(ctx, expiresAt)) return null
  // Lock order: session rows (held above), then the user row.
  await touchUserActivity(currentTransaction(), session.userId)
  const { expiresIn } = ctx.context.sessionConfig
  const renewed = await trx.update<Session>({
    model: 'session',
    where: [{ field: 'token', value: session.token }],
    update: { expiresAt: new Date(Date.now() + expiresIn * 1000), updatedAt: new Date() },
  })
  if (!renewed) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED)
  return renewed
}

export const NICKNAME_TAKEN = { code: 'NICKNAME_TAKEN', message: 'nickname-taken' } as const
export const UNAUTHORIZED = { code: 'UNAUTHORIZED', message: 'unauthorized' } as const

/**
 * Guest creation and nickname edits as Better Auth endpoints, so they use its adapter transaction, session
 * creation and cookie signing. They are reachable only through `auth.api` from our Fastify routes: the HTTP
 * mount denies everything but sign-out (see routes.ts). The anonymous plugin's own sign-in cannot set a nickname
 * (phase 4 proof of concept), hence these.
 * Nicknames arrive already validated by the route; the key is recomputed here from the same shared function.
 */
export const guestIdentity = ({ reserveSlot }: { reserveSlot?: ReserveGuestSlot } = {}) => ({
  id: 'guest-identity',
  endpoints: {
    // The session as the public identity. Renewal goes through confirmAndRenew, not Better Auth's getSession,
    // so a session that expired while waiting for the row lock is never renewed or returned. A database error
    // is thrown (the route answers null without touching the cookie).
    getIdentity: createAuthEndpoint('/guests/session', { method: 'GET' }, async ctx => {
      if (!(await readToken(ctx))) return ctx.json({ identity: null, sessionId: null })
      const current = await readSession(ctx)
      let renewed: Session | null = null
      if (current && isRenewalDue(ctx, current.session.expiresAt)) {
        try {
          renewed = await ctx.context.adapter.transaction(trx => confirmAndRenew(ctx, trx, current))
        } catch (error) {
          if (!isAPIError(error)) throw error
          // Expired or revoked while waiting: same as any expired session.
          await deleteSessionCookie(ctx)
          return ctx.json({ identity: null, sessionId: null })
        }
      }
      if (!current) {
        await deleteSessionCookie(ctx)
        return ctx.json({ identity: null, sessionId: null })
      }
      if (renewed) await setSessionCookie(ctx, { session: renewed, user: current.user })
      return ctx.json({ identity: toPublicIdentity(current.user), sessionId: current.session.id })
    }),

    createGuest: createAuthEndpoint('/guests/create', { method: 'POST', body: createGuestBody }, async ctx => {
      const { nickname, quotaKey } = ctx.body
      const key = nicknameKey(nickname)

      // One identity per browser: a valid session wins over creating a second user.
      const existing = await readSession(ctx)
      if (existing) {
        const renewed = await ctx.context.adapter.transaction(trx => confirmAndRenew(ctx, trx, existing))
        if (renewed) await setSessionCookie(ctx, { session: renewed, user: existing.user })
        return ctx.json({ identity: toPublicIdentity(existing.user), created: false })
      }

      // The adapter's own transaction object (`trx`) is the one that rolls back: Better Auth's internalAdapter
      // helpers do not join a transaction opened from here (proof of concept, better-auth.integration.test.ts).
      const { user, session } = await ctx.context.adapter.transaction(async trx => {
        const transaction = currentTransaction()
        await lockNickname(transaction, key)
        if (await isRegisteredNickname(transaction, key)) throw APIError.from('CONFLICT', NICKNAME_TAKEN)
        // Only a real creation attempt takes a slot (reusing a session above never does), in this same transaction.
        if (quotaKey !== undefined) await reserveSlot?.(transaction, quotaKey)

        const now = new Date()
        const user = await trx.create<User>({
          model: 'user',
          data: {
            // A placeholder that is never shown or mailed (`.invalid` cannot resolve).
            email: `guest-${randomUUID()}@anonymous.invalid`,
            emailVerified: false,
            isAnonymous: true,
            name: 'Anonymous',
            nickname,
            nicknameKey: key,
            createdAt: now,
            updatedAt: now,
          },
        })
        const session = await trx.create<Session>({
          model: 'session',
          data: {
            userId: user.id,
            token: randomBytes(24).toString('base64url'),
            expiresAt: new Date(now.getTime() + ctx.context.sessionConfig.expiresIn * 1000),
            createdAt: now,
            updatedAt: now,
          },
        })
        return { user, session }
      })

      await setSessionCookie(ctx, { session, user })
      return ctx.json({ identity: toPublicIdentity(user), created: true })
    }),

    updateNickname: createAuthEndpoint('/guests/nickname', { method: 'POST', body: nicknameBody }, async ctx => {
      const current = await readSession(ctx)
      if (!current) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED)
      // Registered users get their own rules (30-day limit, ADR-0009) in phase 7.
      if (current.user.isAnonymous !== true) throw APIError.from('FORBIDDEN', FORBIDDEN)
      const { nickname } = ctx.body
      const key = nicknameKey(nickname)

      const { user, renewed } = await ctx.context.adapter.transaction(async trx => {
        const transaction = currentTransaction()
        await lockNickname(transaction, key)
        if (await isRegisteredNickname(transaction, key, current.user.id)) throw APIError.from('CONFLICT', NICKNAME_TAKEN)
        const renewed = await confirmAndRenew(ctx, trx, current)
        await touchUserActivity(transaction, current.user.id)
        const user = await trx.update<User>({
          model: 'user',
          where: [{ field: 'id', value: current.user.id }],
          update: { nickname, nicknameKey: key, updatedAt: new Date() },
        })
        if (!user) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED)
        return { user, renewed }
      })
      if (renewed) await setSessionCookie(ctx, { session: renewed, user })
      return ctx.json({ identity: toPublicIdentity(user) })
    }),
  },
}) satisfies BetterAuthPlugin