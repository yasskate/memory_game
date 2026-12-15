import { nicknameKey, validateNickname } from '@memory-game/game'
import { isAPIError } from 'better-auth/api'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { IncomingHttpHeaders } from 'node:http'
import { FORBIDDEN, NICKNAME_TAKEN, UNAUTHORIZED, toPublicIdentity } from './guestPlugin'
import type { Identity } from './identity'
import { isRegisteredNickname } from './nicknameLock'
import { GUEST_CREATION_LIMIT } from '../limits/definitions'
import type { HttpLimits } from '../limits/http'
import { RateLimitedError } from '../limits/limiter'

/**
 * The only Better Auth endpoints reachable over HTTP. Everything else under /api/auth/* answers 404, so no
 * account, deletion or sign-in route exists beyond the plan (get-session is our own adapter, below).
 * The anonymous plugin's /sign-in/anonymous would create a user without a nickname, so it stays closed.
 */
const EXPOSED_AUTH_ENDPOINTS: ReadonlySet<string> = new Set(['POST /api/auth/sign-out'])

/** Headers the CORS hook owns; Better Auth's copies must not replace them. */
const OWNED_HEADERS = new Set(['vary', 'access-control-allow-origin', 'access-control-allow-credentials'])
/** Framing headers that describe Better Auth's body, not the one Fastify sends. */
const FRAMING_HEADERS = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection'])

const toWebHeaders = (headers: IncomingHttpHeaders): Headers => {
  const result = new Headers()
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) result.append(name, item)
  }
  return result
}

/** Copies a Better Auth response's headers onto the reply: every Set-Cookie, without touching the CORS ones. */
const copyHeaders = (headers: Headers, reply: FastifyReply) => {
  headers.forEach((value, name) => {
    if (name === 'set-cookie' || OWNED_HEADERS.has(name) || FRAMING_HEADERS.has(name)) return
    reply.header(name, value)
  })
  const cookies = headers.getSetCookie()
  if (cookies.length > 0) reply.header('set-cookie', cookies)
}

const pathnameOf = (url: string) => url.split(/[?#]/, 1)[0] ?? ''

const invalidNickname = (reply: FastifyReply, code: string) =>
  reply.code(400).send({ error: 'invalid-request', details: [{ field: 'nickname', code }] })

/** Reads `{ nickname }` from an untrusted body. */
const readNickname = (body: unknown) =>
  validateNickname(typeof body === 'object' && body !== null ? (body as { nickname?: unknown }).nickname : undefined)

const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store')

export const registerIdentityRoutes = (app: FastifyInstance, { auth, db }: Identity, limits?: HttpLimits) => {
  // A plugin scope, so its error handler only covers these routes (the root keeps Fastify's own).
  app.register(async scope => {
    // Never echo error messages: they can carry queries and parameters (ADR-0018).
    scope.setErrorHandler((error: unknown, request: FastifyRequest, reply: FastifyReply) => {
      if (error instanceof RateLimitedError) {
        limits?.rejections.record(error.limit)
        return reply.code(429).header('retry-after', String(error.retryAfterSeconds)).send(error.toBody())
      }
      if (isAPIError(error)) {
        const code = (error.body as { code?: string } | undefined)?.code
        if (code === NICKNAME_TAKEN.code) return reply.code(409).send({ error: 'nickname-taken' })
        if (code === FORBIDDEN.code) return reply.code(403).send({ error: 'forbidden' })
        if (code === UNAUTHORIZED.code) return reply.code(401).send({ error: 'unauthorized' })
      }
      const status = (error as { statusCode?: number }).statusCode
      if (typeof status === 'number' && status >= 400 && status < 500) {
        return reply.code(status).send({ error: 'invalid-request' })
      }
      request.log.error({ err: error }, 'identity request failed')
      return reply.code(500).send({ error: 'internal-error' })
    })

    // Better Auth mounted under /api/auth/*, through its fetch-style handler.
    scope.route({
      method: ['GET', 'POST'],
      url: '/api/auth/*',
      handler: async (request, reply) => {
        if (!EXPOSED_AUTH_ENDPOINTS.has(`${request.method} ${pathnameOf(request.url)}`)) {
          return reply.code(404).send({ error: 'not-found' })
        }
        const hasBody = request.method !== 'GET' && request.body !== undefined
        const response = await auth.handler(
          new Request(new URL(request.url, auth.options.baseURL as string), {
            method: request.method,
            headers: toWebHeaders(request.headers),
            ...(hasBody && { body: JSON.stringify(request.body) }),
          }),
        )
        copyHeaders(response.headers, reply)
        return reply.code(response.status).send(await response.text())
      },
    })

    // The session as the public identity (never Better Auth's { session, user }), or null. Also renews the
    // session by use, so its refreshed cookie travels in the response.
    scope.get('/api/auth/get-session', async (request, reply) => {
      noStore(reply).type('application/json')
      try {
        const { headers, response } = await auth.api.getIdentity({
          headers: toWebHeaders(request.headers),
          returnHeaders: true,
        })
        copyHeaders(headers, reply)
        return reply.send(JSON.stringify(response.identity))
      } catch (error) {
        // "Could not check" is not "expired": answer null and leave the browser's cookie alone.
        request.log.error({ err: error }, 'session lookup failed')
        return reply.send('null')
      }
    })

    scope.post('/api/guests', async (request, reply) => {
      const nickname = readNickname(request.body)
      if (!nickname.ok) return invalidNickname(reply, nickname.error)
      // 20 requests/h per IP. A request that only reuses an existing session creates nothing, so it gets its slot back.
      const slot = await limits?.limiter.enforce(GUEST_CREATION_LIMIT, limits.clientKey(request))
      const { headers, response } = await auth.api.createGuest({
        headers: toWebHeaders(request.headers),
        body: { nickname: nickname.nickname },
        returnHeaders: true,
      })
      copyHeaders(headers, reply)
      if (!response.created) await slot?.refund()
      return noStore(reply).code(response.created ? 201 : 200).send(response.identity)
    })

    // Advisory: the write under the lock is the authoritative check. Guests never reserve nicknames.
    scope.get<{ Params: { nickname: string } }>('/api/nicknames/:nickname/availability', async (request, reply) => {
      const nickname = validateNickname(request.params.nickname)
      if (!nickname.ok) return invalidNickname(reply, nickname.error)
      const taken = await isRegisteredNickname(db, nicknameKey(nickname.nickname))
      return noStore(reply).send({ available: !taken })
    })

    scope.patch('/api/me', async (request, reply) => {
      const nickname = readNickname(request.body)
      if (!nickname.ok) return invalidNickname(reply, nickname.error)
      const { headers, response } = await auth.api.updateNickname({
        headers: toWebHeaders(request.headers),
        body: { nickname: nickname.nickname },
        returnHeaders: true,
      })
      copyHeaders(headers, reply)
      return noStore(reply).send(response.identity)
    })
  })
}
