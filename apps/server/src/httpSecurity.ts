import { PROTOCOL_VERSION } from '@memory-game/game'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

/**
 * HTTP transport security (ADR-0010, ADR-0014). Hooks run in registration order, which is the order that matters:
 *   1. CORS: response headers for the allowed origin, and the preflight is answered here, before anything else.
 *   2. Origin check: every state-changing request must carry the configured web origin (CSRF defense; CORS alone is not).
 *   3. Protocol version: `/api/*` requires `X-Protocol-Version`, except Better Auth's `/api/auth/*`.
 * `/health` and the 404 handler are untouched: health needs neither header, and a GET carries no Origin.
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const ALLOWED_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS'
const ALLOWED_HEADERS = 'Content-Type, X-Protocol-Version'
const PREFLIGHT_MAX_AGE_SECONDS = '600'

const pathnameOf = (url: string) => url.split(/[?#]/, 1)[0] ?? ''

const isApiPath = (pathname: string) => pathname === '/api' || pathname.startsWith('/api/')
const isAuthPath = (pathname: string) => pathname === '/api/auth' || pathname.startsWith('/api/auth/')

/**
 * Anything that is not a plain decimal integer counts as missing: an old client that does not send the header.
 * Whitespace is not trimmed (" 1" is old). Leading zeros are ignored ("0001" is 1) and all zeros is invalid.
 * Compared as strings, never through Number, so arbitrarily large future versions are `new`.
 */
export const classifyClient = (header: unknown): 'ok' | 'old' | 'new' => {
  if (typeof header !== 'string' || !/^\d+$/.test(header)) return 'old'
  const digits = header.replace(/^0+/, '')
  if (digits === '') return 'old'
  const current = String(PROTOCOL_VERSION)
  if (digits === current) return 'ok'
  if (digits.length !== current.length) return digits.length > current.length ? 'new' : 'old'
  return digits > current ? 'new' : 'old'
}

export const registerHttpSecurity = (app: FastifyInstance, webOrigin: string) => {
  // 1. CORS: exactly one origin, with credentials. Other origins get no CORS headers at all.
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const allowed = request.headers.origin === webOrigin
    reply.header('Vary', 'Origin')
    if (allowed) {
      reply.header('Access-Control-Allow-Origin', webOrigin)
      reply.header('Access-Control-Allow-Credentials', 'true')
    }
    if (request.method !== 'OPTIONS') return
    if (allowed) {
      reply.header('Access-Control-Allow-Methods', ALLOWED_METHODS)
      reply.header('Access-Control-Allow-Headers', ALLOWED_HEADERS)
      reply.header('Access-Control-Max-Age', PREFLIGHT_MAX_AGE_SECONDS)
    }
    return reply.code(204).send()
  })

  // 2. Origin check for writes, including /api/auth/*.
  app.addHook('onRequest', async (request, reply) => {
    if (!WRITE_METHODS.has(request.method)) return
    if (request.headers.origin !== webOrigin) return reply.code(403).send({ error: 'forbidden-origin' })
  })

  // 3. Protocol version for application routes. A missing header is classified as an old client.
  app.addHook('onRequest', async (request, reply) => {
    const pathname = pathnameOf(request.url)
    if (!isApiPath(pathname) || isAuthPath(pathname)) return
    const client = classifyClient(request.headers['x-protocol-version'])
    if (client !== 'ok') return reply.code(426).send({ error: 'version-unsupported', client })
  })
}
