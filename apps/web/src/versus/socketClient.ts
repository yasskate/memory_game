import { CARD_FACE_IDS, PROTOCOL_VERSION, handshakeAuthSchema } from '@memory-game/game'
import { io as socketIo } from 'socket.io-client'
import { getApiBaseUrl } from '../config'

/**
 * The slice of the Socket.IO client that `useVersusGame` uses. The real `Socket` satisfies it and tests
 * pass a fake, so no test needs a network.
 */
export interface VersusSocket {
  readonly connected: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  off(event: string, listener: (...args: any[]) => void): unknown
  /**
   * Game commands are sent with `volatile.timeout(ms).emit(...)`: a volatile packet is dropped, never
   * buffered, when the transport is not writable (`connected` can stay true until the ping expires), so
   * a stale command can not replay after a reconnection; the timeout also unregisters the ack callback.
   */
  /** Packets Socket.IO flushes on reconnect: the hook empties it on every `disconnect`. */
  readonly sendBuffer: unknown[]
  readonly volatile: {
    timeout(ms: number): {
      emit(event: string, payload: unknown, callback: (error: Error | null, result?: unknown) => void): unknown
    }
  }
  connect(): unknown
  disconnect(): unknown
}

export type SocketFactory = (url: string, options: Record<string, unknown>) => VersusSocket

const defaultFactory: SocketFactory = (url, options) => socketIo(url, options)

export interface VersusSocketOptions {
  baseUrl: string
  /** The catalog the client has images for. Defaults to the shared `CARD_FACE_IDS`. */
  cardFaceIds?: readonly number[]
  /** Injectable for tests. */
  io?: SocketFactory
}

/**
 * Builds the socket for the API origin. It does not connect: `useVersusGame` decides when. The session
 * cookie travels with `withCredentials`; websocket is preferred with long polling as the fallback.
 */
export function createVersusSocket({ baseUrl, cardFaceIds = CARD_FACE_IDS, io = defaultFactory }: VersusSocketOptions): VersusSocket {
  const auth = handshakeAuthSchema.parse({ protocolVersion: PROTOCOL_VERSION, cardFaceIds: [...cardFaceIds] })
  return io(baseUrl.replace(/\/+$/, ''), {
    autoConnect: false,
    withCredentials: true,
    auth,
    transports: ['websocket', 'polling'],
    reconnection: true,
    // Without this, polling is never tried after a WebSocket that failed to open.
    tryAllTransports: true,
  })
}

/** `null` without `VITE_API_URL`: the web is solo only and never opens a socket. */
export function createVersusSocketFromEnv(env: { VITE_API_URL?: string } = import.meta.env, io?: SocketFactory): VersusSocket | null {
  const baseUrl = getApiBaseUrl(env)
  return baseUrl ? createVersusSocket({ baseUrl, io }) : null
}
