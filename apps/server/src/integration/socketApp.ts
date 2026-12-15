import { CARD_FACE_IDS, type ClientToServerEvents, type ServerToClientEvents } from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { io, type Socket } from 'socket.io-client'
import { buildApp } from '../app'
import type { Database } from '../db/client'
import { createHttpLimits } from '../limits/http'
import { attachRealtime } from '../socket/realtime'
import { WEB, createTestIdentity } from './identityApp'

export type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>

/** One server process of the test database: the real app and sockets, listening on a free port. */
// Mid-window instant, so fixed windows never roll over during a test.
const NOW = Date.UTC(2026, 0, 1, 0, 30, 30)

export const startServer = async (database: Database, options: { versusEnabled?: boolean; instanceId?: string } = {}) => {
  const versusEnabled = options.versusEnabled ?? true
  const limits = createHttpLimits({ pool: database.pool, secret: 'k'.repeat(32), now: () => NOW })
  const identity = createTestIdentity(database, { limits })
  const app = buildApp({ checkDatabase: database.ping, version: 'dev', webOrigin: WEB, identity, limits, versusEnabled })
  const realtime = await attachRealtime(app, {
    identity,
    limits,
    webOrigin: WEB,
    versusEnabled,
    instanceId: options.instanceId ?? randomUUID(),
    now: () => NOW,
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  return { app, url, realtime, instanceId: realtime.instanceId, close: () => app.close() }
}
export type TestServer = Awaited<ReturnType<typeof startServer>>

export interface ConnectOptions {
  cookie?: string
  origin?: string | null
  auth?: unknown
  transports?: ('websocket' | 'polling')[]
}

/** A client the way the web builds it: websocket, cookie, origin and the handshake `auth`. Never reconnects. */
export const connectClient = (server: Pick<TestServer, 'url'>, { cookie, origin = WEB, auth, transports = ['websocket'] }: ConnectOptions = {}): TestSocket =>
  io(server.url, {
    transports,
    reconnection: false,
    forceNew: true,
    auth: (auth ?? { protocolVersion: 1, cardFaceIds: [...CARD_FACE_IDS] }) as Record<string, unknown>,
    extraHeaders: { ...(origin && { origin }), ...(cookie && { cookie }) },
  })

export const opened = (socket: TestSocket) =>
  new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve())
    socket.once('connect_error', error => reject(error))
  })

/** The `data` of the error that refused the handshake. */
export const refusal = (socket: TestSocket) =>
  new Promise<unknown>((resolve, reject) => {
    socket.once('connect', () => reject(new Error('handshake was accepted')))
    socket.once('connect_error', error => resolve((error as Error & { data?: unknown }).data))
  })

export const closed = (socket: TestSocket) => new Promise<string>(resolve => socket.once('disconnect', reason => resolve(reason)))

/** Bounded polling: resolves when `check` holds, fails with its own message well before the test timeout. */
export const until = async (what: string, check: () => boolean | Promise<boolean>, timeoutMs = 3000) => {
  for (let waited = 0; waited < timeoutMs; waited += 10) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

/** Records every event the server sends, in order, as the payload JSON a client would parse. */
export const recorder = (socket: TestSocket) => {
  const events: { name: string; payload: unknown }[] = []
  socket.onAny((name, payload) => events.push({ name, payload }))
  return {
    events,
    states: () => events.filter(event => event.name === 'room:state').map(event => event.payload as { players: { seat: number; connected: boolean; nickname: string }[]; you: number; code: string }),
    named: (name: string) => events.filter(event => event.name === name),
  }
}
