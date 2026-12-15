import { nicknameKey } from '@memory-game/game'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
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

type CookieArgs = Parameters<typeof setSessionCookie>[1]
type Session = CookieArgs['session']
type User = CookieArgs['user'] & Record<string, unknown>

export const NICKNAME_TAKEN = { code: 'NICKNAME_TAKEN', message: 'nickname-taken' } as const
export const UNAUTHORIZED = { code: 'UNAUTHORIZED', message: 'unauthorized' } as const

/**
 * Guest creation and nickname edits as Better Auth endpoints, so they use its adapter transaction, session
 * creation and cookie signing. They are reachable only through `auth.api` from our Fastify routes: the HTTP
 * mount denies everything but sign-out (see routes.ts). The anonymous plugin's own sign-in cannot set a nickname
 * (phase 4 proof of concept), hence these.
 * Nicknames arrive already validated by the route; the key is recomputed here from the same shared function.
 */
export const guestIdentity = () => ({
  id: 'guest-identity',
  endpoints: {
    createGuest: createAuthEndpoint('/guests/create', { method: 'POST', body: nicknameBody }, async ctx => {
      const { nickname } = ctx.body
      const key = nicknameKey(nickname)

      // One identity per browser: a valid session wins over creating a second user.
      const existing = await getSessionFromCtx(ctx, { disableRefresh: true })
      if (existing) return ctx.json({ identity: toPublicIdentity(existing.user), created: false })

      // The adapter's own transaction object (`trx`) is the one that rolls back: Better Auth's internalAdapter
      // helpers do not join a transaction opened from here (proof of concept, better-auth.integration.test.ts).
      const { user, session } = await ctx.context.adapter.transaction(async trx => {
        const transaction = currentTransaction()
        await lockNickname(transaction, key)
        if (await isRegisteredNickname(transaction, key)) throw APIError.from('CONFLICT', NICKNAME_TAKEN)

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
      const current = await getSessionFromCtx(ctx)
      if (!current) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED)
      const { nickname } = ctx.body
      const key = nicknameKey(nickname)

      const user = await ctx.context.adapter.transaction(async trx => {
        const transaction = currentTransaction()
        await lockNickname(transaction, key)
        if (await isRegisteredNickname(transaction, key, current.user.id)) throw APIError.from('CONFLICT', NICKNAME_TAKEN)
        return trx.update<User>({
          model: 'user',
          where: [{ field: 'id', value: current.user.id }],
          update: { nickname, nicknameKey: key, updatedAt: new Date() },
        })
      })
      if (!user) throw APIError.from('UNAUTHORIZED', UNAUTHORIZED)
      return ctx.json({ identity: toPublicIdentity(user) })
    }),
  },
}) satisfies BetterAuthPlugin