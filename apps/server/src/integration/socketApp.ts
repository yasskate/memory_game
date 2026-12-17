import { CARD_FACE_IDS, type ClientToServerEvents, type ServerToClientEvents } from '@memory-game/game'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { io, type Socket } from 'socket.io-client'
import { buildApp } from '../app'
import type { Database } from '../db/client'
import { createHttpLimits } from '../limits/http'
import { createRoomEvents } from '../socket/roomEvents'
import { attachRealtime } from '../socket/realtime'
import { WEB, createTestIdentity } from './identityApp'

export type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>

/** One server process of the test database: the real app and sockets, listening on a free port. */
// Mid-window instant, so fixed windows never roll over during a test.
const NOW = Date.UTC(2026, 0, 1, 0, 30, 30)

export const startServer = async (database: Database, options: { versusEnabled?: boolean; instanceId?: string; logger?: Parameters<typeof buildApp>[1]; hooks?: Parameters<typeof attachRealtime>[1]['hooks']; heartbeatMs?: number; clock?: () => number; scheduler?: Parameters<typeof attachRealtime>[1]['scheduler']; random?: () => number; autostart?: boolean; leaseLockTimeoutMs?: number } = {}) => {
  const versusEnabled = options.versusEnabled ?? true
  const limits = createHttpLimits({ pool: database.pool, secret: 'k'.repeat(32), now: () => NOW })
  const identity = createTestIdentity(database, { limits })
  const roomEvents = createRoomEvents()
  const app = buildApp({ checkDatabase: database.ping, version: 'dev', webOrigin: WEB, identity, limits, versusEnabled, roomEvents }, options.logger ?? {})
  const realtime = await attachRealtime(app, {
    identity,
    limits,
    webOrigin: WEB,
    versusEnabled,
    instanceId: options.instanceId ?? randomUUID(),
    pool: database.pool,
    // Tests drive the heartbeat by hand (`realtime.heartbeat()`) instead of waiting 30 s.
    heartbeat: options.heartbeatMs !== undefined,
    ...(options.heartbeatMs !== undefined && { heartbeatMs: options.heartbeatMs }),
    ...(options.clock && { clock: options.clock }),
    ...(options.scheduler && { scheduler: options.scheduler }),
    ...(options.random && { random: options.random }),
    ...(options.leaseLockTimeoutMs !== undefined && { leaseLockTimeoutMs: options.leaseLockTimeoutMs }),
    // Per-connection limiters: a game flips dozens of cards, so each reading is a new window (the limit has its own test).
    now: options.autostart ? ((t = 0) => () => (t += 150))() : () => NOW,
    roomEvents,
    // Most tests keep two live players in a waiting room; the game tests ask for the match to start.
    hooks: { ...(options.autostart ? {} : { noStart: true }), ...options.hooks },
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  return { app, url, realtime, roomEvents, instanceId: realtime.instanceId, close: () => app.close() }
}
export type TestServer = Awaited<ReturnType<typeof startServer>>

export interface ConnectOptions {
  cookie?: string
  origin?: string | null
  auth?: unknown
  transports?: ('websocket' | 'polling')[]
  /** The real client behavior: reconnect by itself (quickly, for tests). */
  reconnect?: boolean
}

/** A client the way the web builds it: websocket, cookie, origin and the handshake `auth`. Never reconnects. */
export const connectClient = (server: Pick<TestServer, 'url'>, { cookie, origin = WEB, auth, transports = ['websocket'], reconnect = false }: ConnectOptions = {}): TestSocket =>
  io(server.url, {
    transports,
    reconnection: reconnect,
    reconnectionDelay: 20,
    reconnectionDelayMax: 50,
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

/** A transaction that holds a row lock until `release`, so a test can queue requests behind it on purpose. */
export const lockHolder = async (database: Database, lockQuery: string, params: unknown[]) => {
  const client = await database.pool.connect()
  await client.query('begin')
  await client.query(lockQuery, params)
  const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid as number
  let released = false
  return {
    /** Observable barrier: `count` backends are waiting on locks, directly or queued behind the holder's waiters. */
    /** Only the backends waiting on this holder itself. */
    blockedByHolder: (count = 1) =>
      until(`${count} backend(s) blocked by ${pid}`, async () =>
        (await database.pool.query('select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rows[0].n >= count,
      ),
    blocked: (count = 1) =>
      until(`${count} backend(s) blocked by ${pid}`, async () =>
        (await database.pool.query('select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) or (cardinality(pg_blocking_pids(pid)) > 0 and pid <> $1)', [pid])).rows[0].n >= count,
      ),
    /** Runs more statements inside the holder's transaction. */
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    /** Commits what the holder did and lets the waiters go. */
    commit: async () => {
      if (released) return
      released = true
      await client.query('commit')
      client.release()
    },
    release: async () => {
      if (released) return
      released = true
      await client.query('rollback').catch(() => undefined)
      client.release()
    },
  }
}

/** A deterministic random source (mulberry32), so a test can rebuild the deck the server dealt. */
export const seededRandom = (seed: number) => {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Time the test moves by hand: a monotonic clock plus the timers that depend on it. Due timers run in order. */
export const createManualClock = (start = 1_000_000) => {
  let now = start
  let sequence = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  return {
    now: () => now,
    scheduler: {
      setTimeout: (run: () => void, ms: number): unknown => {
        const id = ++sequence
        timers.set(id, { at: now + ms, run })
        return id
      },
      clearTimeout: (handle: unknown) => void timers.delete(handle as number),
    },
    advance(ms: number) {
      const target = now + ms
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        now = Math.max(now, due[1].at)
        due[1].run()
      }
      now = target
    },
  }
}
