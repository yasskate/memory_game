import { handshakeAuthSchema, type ClientToServerEvents, type HandshakeError, type ServerToClientEvents } from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import type { Server } from 'socket.io'
import type { Identity } from '../auth/identity'
import { toWebHeaders } from '../auth/routes'
import { classifyClient } from '../httpSecurity'
import type { HttpLimits } from '../limits/http'
import type { SocketData } from './rooms'

/**
 * Handshake checks, cheapest and least revealing first: switch closed, `Origin` (CSRF, like the HTTP writes),
 * protocol version (ADR-0014), catalog, then the session cookie with the same revalidation as HTTP (ADR-0019).
 * Cookies, headers and the auth payload are never logged; a refusal goes to the client as `connect_error.data`.
 */
export const registerHandshake = (
  io: Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>,
  { identity, limits, webOrigin, versusEnabled, log }: {
    identity: Identity
    limits: Pick<HttpLimits, 'clientKey'>
    webOrigin: string
    versusEnabled: boolean
    log: (message: string, fields: Record<string, unknown>) => void
  },
) => {
  io.use(async (socket, next) => {
    const refuse = (data: HandshakeError) => {
      log('socket.refused', { reason: data.error })
      next(Object.assign(new Error(data.error), { data }))
    }
    if (!versusEnabled) return refuse({ error: 'unavailable' })
    if (socket.handshake.headers.origin !== webOrigin) return refuse({ error: 'forbidden-origin' })

    const rawAuth: unknown = socket.handshake.auth
    const rawVersion = typeof rawAuth === 'object' && rawAuth !== null ? (rawAuth as { protocolVersion?: unknown }).protocolVersion : undefined
    // Same rule as the HTTP header: anything that is not a plain integer is an old client.
    const client = classifyClient(typeof rawVersion === 'number' ? String(rawVersion) : undefined)
    if (client !== 'ok') return refuse({ error: 'version-unsupported', client })
    const auth = handshakeAuthSchema.safeParse(rawAuth)
    if (!auth.success) return refuse({ error: 'invalid-request' })

    try {
      const { response } = await identity.auth.api.getIdentity({ headers: toWebHeaders(socket.request.headers), returnHeaders: true })
      if (!response.identity || !response.sessionId) return refuse({ error: 'unauthorized' })
      socket.data.userId = response.identity.id
      socket.data.sessionId = response.sessionId
    } catch {
      // "Could not check" is not "unauthorized": no typed data, so the client treats it as transient.
      log('socket.session-lookup-failed', {})
      return next(new Error('internal'))
    }
    socket.data.connectionId = randomUUID()
    socket.data.cardFaceIds = auth.data.cardFaceIds
    socket.data.clientKey = limits.clientKey({ ip: socket.handshake.address, headers: socket.handshake.headers })
    next()
  })
}
