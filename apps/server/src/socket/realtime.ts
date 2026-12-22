import {
  INSTANCE_HEARTBEAT_MS,
  LIMITS,
  cardFlipPayloadSchema,
  flipAckSchema,
  joinAckSchema,
  joinPayloadSchema,
  leaveAckSchema,
  leavePayloadSchema,
  rematchAckSchema,
  rematchRequestPayloadSchema,
  rematchRespondPayloadSchema,
  type ClientToServerEvents,
  type RematchAck,
  type ServerToClientEvents,
} from '@memory-game/game'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { Server } from 'socket.io'
import type { z } from 'zod'
import type { RoomEvents } from './roomEvents'
import type { Identity } from '../auth/identity'
import { sanitizeError } from '../logging'
import { CARD_FLIP_LIMIT, REMATCH_REQUEST_LIMIT, ROOM_JOIN_LIMIT } from '../limits/definitions'
import type { HttpLimits } from '../limits/http'
import { RateLimitedError, createConnectionLimiter, type LimitDefinition } from '../limits/limiter'
import { createAdmissionRepository, registerInstance, type RoomSnapshot } from './admission'
import { createMatchRuntime, realScheduler, type MatchHooks, type Scheduler } from './match'
import { registerHandshake } from './handshake'
import { createRoomNotifier } from './notifier'
import { createRoomRegistry, type RealtimeSocket, type SocketData } from './rooms'

// Socket.IO transport and room admission (phase 5, PR 5; ADR-0005, ADR-0011). Attached to the Fastify HTTP server,
// so it lives on the API domain (websocket with polling as the fallback). Every event is validated with zod
// before it acts; an invalid one is answered with a typed error and changes nothing. Room state is rebuilt from
// Postgres on any process; the game loop, presence timers, results and rematch are PR 6 and PR 7.

/** A process stops emitting for a room this long before its lease runs out, whatever the database said a moment ago. */
const LEASE_SAFETY_MARGIN_MS = 10_000
/** Every instance looks for dead owners this often, and revalidates its sockets' sessions at the second interval. */
const SWEEP_MS = 60_000
/** Shutdown waits this long for its cancellations and their publications; the owner-lost sweep is the fallback. */
const DRAIN_MAX_MS = 10_000
const SESSION_REVALIDATION_MS = 10 * 60_000

const RATE_KIND = { [ROOM_JOIN_LIMIT.name]: 'room-join', [CARD_FLIP_LIMIT.name]: 'card-flip', [REMATCH_REQUEST_LIMIT.name]: 'rematch-request' } as const

const rateLimited = (definition: LimitDefinition, retryAfterSeconds: number) =>
  ({
    ok: false,
    error: 'rate-limited',
    limit: { kind: RATE_KIND[definition.name as keyof typeof RATE_KIND], max: definition.limit, windowSeconds: definition.windowMs / 1000 },
    retryAfterSeconds,
  }) as const

/** Observation and pause points for race tests; each is called at one fixed place in a command. */
export interface RealtimeHooks extends MatchHooks {
  /** A leave finished reading the match and is about to act on it. May pause the command. */
  afterLeaveSnapshot?: () => Promise<void>
  /** A join has entered its room's queue (after its rate limit, before any admission work). */
  joinQueued?: (code: string) => void
  /** Shutdown is about to give the leases back. May stall it. */
  beforeReleaseLease?: () => Promise<void>
  /** A heartbeat's renewal came back and is about to be applied. May pause it. */
  afterRenew?: () => Promise<void>
  /** A publication passed its database check and is about to be emitted. May pause it. */
  afterPublishable?: () => Promise<void>
  /** A join was admitted and is about to take its seat; the previous occupants are still registered. */
  beforeOccupy?: (code: string) => void
}

export interface RealtimeOptions {
  identity: Identity
  limits: HttpLimits
  webOrigin: string
  /** `VERSUS_ENABLED`: closed means every handshake is refused as `unavailable` and nothing is registered. */
  versusEnabled: boolean
  /** This process, as `matches.owner_instance` and `server_instances.id` know it. */
  instanceId: string
  /** Connections for the cross-process notifier (LISTEN/NOTIFY). Omitted: only this process hears HTTP changes. */
  pool?: Pick<pg.Pool, 'connect' | 'query'>
  /** How long a lease renewal waits for a locked room before giving up (the heartbeat does not wait for it). */
  leaseLockTimeoutMs?: number
  /** Renew leases and heartbeat on a timer. Tests turn it off and call `heartbeat()` themselves. */
  heartbeat?: boolean
  heartbeatMs?: number
  /**
   * Monotonic clock (ms) for the lease deadlines; injectable to stall a process in tests. Never the wall clock: a
   * backward adjustment of it must not extend what this process believes it may still emit. A deadline is the
   * monotonic time at the request plus the remaining lease the database computed, not an absolute timestamp.
   */
  clock?: () => number
  /** Timers of the match (mismatch, grace, inactivity, retries); injectable so tests move time by hand. */
  scheduler?: Scheduler
  /** Random source for the deck and the first turn; injectable so tests can rebuild what was dealt. */
  random?: () => number
  /** HTTP writes notify it after their commit so connected rooms refresh. */
  roomEvents?: RoomEvents
  /** Test seams (see `RealtimeHooks`). Ignored unless `NODE_ENV` is `test`, so production cannot set them. */
  hooks?: RealtimeHooks
  now?: () => number
}

export const attachRealtime = async (app: FastifyInstance, { identity, limits, webOrigin, versusEnabled, instanceId, roomEvents, pool, heartbeat: heartbeatOn = true, heartbeatMs = INSTANCE_HEARTBEAT_MS, leaseLockTimeoutMs = 2_000, clock = () => performance.now(), scheduler = realScheduler, random = Math.random, hooks: requestedHooks, now = Date.now }: RealtimeOptions) => {
  const hooks = process.env.NODE_ENV === 'test' ? requestedHooks : undefined
  const log = (message: string, fields: Record<string, unknown> = {}) => app.log.info(fields, message)
  const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(app.server, {
    // Larger messages close the connection: nothing the protocol sends comes close (ADR-0018).
    maxHttpBufferSize: LIMITS.messageBytes,
    transports: ['websocket', 'polling'],
    cors: { origin: webOrigin, credentials: true },
  })
  registerHandshake(io, { identity, limits, webOrigin, versusEnabled, log })
  // Sockets are connections the HTTP server waits on: close them first so shutdown does not hang on them.
  app.addHook('preClose', async () => {
    await drain()
    stoppers.forEach(stop => stop())
    await notifier?.close()
    io.disconnectSockets(true)
    io.engine.close()
  })

  const admission = createAdmissionRepository({ db: identity.db })
  const registry = createRoomRegistry()
  if (versusEnabled) await registerInstance(identity.db, instanceId)
  const match = createMatchRuntime({
    admission,
    registry,
    instanceId,
    clock,
    wall: () => Date.now(),
    scheduler,
    random,
    publish: code => publish(code),
    log: (level, message, fields = {}) => app.log[level](fields, message),
    hooks,
  })
  let draining = false
  /** Stops the repeating tasks (heartbeat, sweep, session check) on shutdown. */
  const stoppers: (() => void)[] = []

  /** Typed command: zod before anything runs, an `invalid` answer otherwise, and never a thrown error to the client. */
  const command = <S extends z.ZodType, R extends { ok: boolean }>(
    socket: RealtimeSocket,
    event: keyof ClientToServerEvents,
    schema: S,
    ackSchema: z.ZodType<R>,
    invalid: R,
    run: (payload: z.infer<S>) => Promise<R>,
  ) => {
    ;(socket as unknown as { on: (event: string, handler: (raw: unknown, ack: unknown) => void) => void }).on(event, (raw, ack) => {
      if (typeof ack !== 'function') return
      const parsed = schema.safeParse(raw)
      // Event name and connection id only: the payload can carry an invitation code (ADR-0018).
      if (!parsed.success) app.log.warn({ event, connectionId: socket.data.connectionId }, 'socket.invalid-command')
      const answer = parsed.success
        ? run(parsed.data).catch((error: unknown) => {
            app.log.error({ err: sanitizeError(error), event, connectionId: socket.data.connectionId }, 'socket command failed')
            return invalid
          })
        : Promise.resolve(invalid)
      void answer.then(result => ack(ackSchema.parse(result)))
    })
  }

  /**
   * Publishes the current state: it is read and versioned in one transaction (see `publishable`), then each seat
   * gets its own view. `review` runs on that snapshot, after the last await, so decisions that touch sockets use
   * the same state that is sent.
   */
  const publish = async (code: string, review?: (snapshot: RoomSnapshot) => void) => {
    // A result being saved is not announced, not even as a board that is already full.
    if (registry.occupants(code).length === 0 || match.isSaving(code)) return
    const published = await admission.publishable(code, instanceId)
    await hooks?.afterPublishable?.()
    if (published.kind === 'fenced') return evict(code)
    if (published.kind !== 'ok') return
    // Local fence: if this process was stalled past its own lease deadline, someone else may serve the room by now.
    // The residual window (a stall between this check and the emit) is documented in docs/architecture/multiplayer.md.
    if (published.snapshot.status === 'waiting' && clock() >= (registry.deadlineOf(code) ?? 0) - LEASE_SAFETY_MARGIN_MS) return evict(code)
    review?.(published.snapshot)
    registry.broadcast(published.snapshot, published.version, match.viewOf(code))
  }
  /** This process lost the room (its lease is gone): publish nothing, drop its sockets so clients reconnect to the owner. */
  const evict = (code: string) => {
    for (const occupant of registry.occupants(code)) {
      registry.vacate(code, occupant.seat, occupant.generation, occupant.socket)
      delete occupant.socket.data.membership
      // Close the transport, not the socket: the client reconnects by itself (and reaches the process that serves
      // the room). `disconnect(true)` would tell it "io server disconnect", which never reconnects.
      occupant.socket.conn.close()
    }
  }
  /** An emptied room gives its lease back, so the next process to be asked can serve it at once. */
  const releaseIfEmpty = async (code: string) => {
    if (registry.occupants(code).length === 0) await admission.releaseLease(instanceId, code)
  }
  const sameMembership = (a: SocketData['membership'], b: NonNullable<SocketData['membership']>) =>
    a !== undefined && a.matchId === b.matchId && a.seat === b.seat && a.generation === b.generation

  /** Drops this socket's seat after it left or its connection closed, and tells the player still there. */
  const depart = (socket: RealtimeSocket, expected: NonNullable<SocketData['membership']>) =>
    registry
      .enqueue(expected.code, async () => {
        if (!registry.vacate(expected.code, expected.seat, expected.generation, socket)) return
        // Only the same match, seat and generation is this membership.
        if (sameMembership(socket.data.membership, expected)) delete socket.data.membership
        // An open rematch offer dies with the connection of either player; a match in progress pauses and starts the
        // grace period; anything else just tells the peer.
        if (await match.cancelRematch(expected.code)) return
        if (await match.onAbsent(expected.code, expected.seat)) return
        if (!registry.hasPeer(expected.code, expected.seat)) return releaseIfEmpty(expected.code)
        await publish(expected.code)
      })
      .catch((error: unknown) => app.log.error({ err: sanitizeError(error) }, 'room departure failed'))

  /** The database changed under a room (cancel, release): drop occupants that lost their seat, then publish. */
  const refreshNow = async (code: string) => {
    await publish(code, snapshot => {
      for (const occupant of registry.occupants(code)) {
        if (snapshot.players.find(player => player.seat === occupant.seat)?.userId === occupant.socket.data.userId) continue
        registry.vacate(code, occupant.seat, occupant.generation, occupant.socket)
        // The socket may have moved to another room while this waited: only its own membership goes.
        const held = { code, matchId: snapshot.matchId, seat: occupant.seat, generation: occupant.generation }
        if (sameMembership(occupant.socket.data.membership, held)) delete occupant.socket.data.membership
      }
    })
    await releaseIfEmpty(code)
  }
  const failed = (message: string) => (error: unknown) => app.log.error({ err: sanitizeError(error) }, message)
  const refresh = (code: string) => void registry.enqueue(code, () => refreshNow(code)).catch(failed('room refresh failed'))
  // Same process: refresh now. Other processes hear it through Postgres and refresh if they serve the room.
  const notifier =
    pool && versusEnabled
      ? createRoomNotifier({ pool, instanceId, log, onRemote: matchId => { const code = registry.codeOfMatch(matchId); if (code) refresh(code) } })
      : undefined
  await notifier?.start()
  roomEvents?.subscribe((code, matchId) => {
    refresh(code)
    if (matchId) notifier?.notify(matchId)
  })

  /**
   * Every 30 s: renew the leases of the rooms this process serves (and its heartbeat). A room whose lease is gone
   * was taken over: its sockets are dropped. A room that still matches the database is left alone; one that does
   * not (a notification was lost) is refreshed.
   */
  const heartbeat = async () => {
    // A match in progress has no lease to renew; its heartbeat is the instance's.
    // It beats only while there is something to keep alive (a room or a match in progress): an idle process
    // leaves the database alone, so staging can sleep (ADR-0016).
    if (registry.codes().length === 0 && match.activeCount() === 0) return
    const codes = registry.codes().filter(code => !match.has(code))
    const asked = clock()
    const tokens = new Map(codes.map(code => [code, registry.tokenOf(code)]))
    // The beat first, in its own statement: a room that cannot be renewed must never keep the process from beating.
    await admission.beat(instanceId)
    let held = new Map<string, number>()
    let renewed = true
    try {
      held = await admission.renewLeases(instanceId, codes, leaseLockTimeoutMs)
    } catch (error) {
      // A locked room (or the database) made the renewal give up: the leases are not extended, so the rooms are
      // fenced by their own expiry; the beat above already landed.
      renewed = false
      log('lease.renewal-failed', { err: String(sanitizeError(error)) })
    }
    await hooks?.afterRenew?.()
    // The sweep may have cancelled a match this process still plays (its beat was late): learn it, tell the players.
    void match.reconcileOwned()
    for (const code of renewed ? codes : []) {
      const leftMs = held.get(code)
      if (leftMs === undefined) {
        // Not renewed: either another process took the room (the publication below is fenced and evicts) or the match
        // is terminal (cancelled, expired): then the occupants are told the authoritative state and stay.
        void registry.enqueue(code, () => refreshNow(code)).catch(failed('room refresh failed'))
        continue
      }
      registry.setDeadline(code, asked + leftMs, tokens.get(code))
      void registry
        .enqueue(code, async () => {
          const snapshot = await admission.snapshot(code)
          const stale = snapshot && (snapshot.status !== 'waiting' || registry.occupants(code).some(occupant => snapshot.players.find(player => player.seat === occupant.seat)?.userId !== occupant.socket.data.userId))
          if (stale) await refreshNow(code)
        })
        .catch(failed('room revalidation failed'))
    }
  }
  /** Cancels the matches whose owner died (ADR-0011). */
  const sweep = () =>
    admission.sweepOwnerLost(hooks?.afterSweepLock, matchIds => matchIds.forEach(matchId => log('match.cancelled', { matchId, reason: 'owner-lost' })))
  /**
   * The minute of the sweep: only while this process has sockets, rooms or matches. An idle process makes no query
   * at all, so staging can sleep (ADR-0016); the players of a dead owner reconnect to a process that is then active,
   * and the daily cleanup (ADR-0017) is the last backup. See docs/architecture/multiplayer.md.
   */
  const sweepTick = async () => {
    const active = io.engine.clientsCount > 0 || registry.codes().length > 0 || match.activeCount() > 0
    hooks?.onSweepTick?.(active)
    if (active) await sweep()
  }
  /** Disconnects the sockets whose session was revoked or expired; the match sees a normal absence (pause, grace). */
  const revalidateSessions = async () => {
    const connected = [...io.sockets.sockets.values()]
    const alive = await admission.liveSessions([...new Set(connected.map(socket => socket.data.sessionId))])
    for (const socket of connected) {
      // Transport close, not `disconnect(true)`: the client reconnects and the handshake tells it why it cannot stay.
      if (!alive.has(socket.data.sessionId)) socket.conn.close()
    }
  }
  /** Repeats `task` every `ms` on the injected scheduler, the next run only after the previous one finished. */
  const every = (ms: number, label: string, task: () => Promise<void>) => {
    let handle: unknown
    let stopped = false
    const arm = () => {
      handle = scheduler.setTimeout(() => void task().catch(failed(label)).finally(() => !stopped && arm()), ms)
    }
    arm()
    stoppers.push(() => {
      stopped = true
      scheduler.clearTimeout(handle)
    })
  }
  if (versusEnabled && heartbeatOn) {
    // One sweep at boot whatever the activity (a single query does not keep staging awake), then the idle-aware minutes.
    void sweep().then(() => hooks?.onBootSweep?.(), failed('owner-lost sweep failed'))
    every(heartbeatMs, 'heartbeat failed', heartbeat)
    every(SWEEP_MS, 'owner-lost sweep failed', sweepTick)
    every(SESSION_REVALIDATION_MS, 'session revalidation failed', revalidateSessions)
  }

  /** SIGTERM: stop admitting, give every lease back and close the sockets of waiting rooms so clients reconnect to the new process. */
  /** Idempotent: shutdown calls it from the signal handler and again from the server's own close. */
  let drainRun: Promise<void> | undefined
  function drain() {
    return (drainRun ??= runDrain())
  }
  async function runDrain() {
    draining = true
    const startedAt = clock()
    /** Waits for `work` at most `ms` of the shutdown's one budget (the injected clock and scheduler); false if it ran out. */
    const within = async (ms: number, work: Promise<unknown>) => {
      let handle: unknown
      const ran = await Promise.race([work.then(() => true), new Promise<false>(resolve => (handle = scheduler.setTimeout(() => resolve(false), Math.max(0, ms))))])
      scheduler.clearTimeout(handle)
      return ran
    }
    // Rule 29: the matches in progress that this process owns are cancelled, and the players are told, before the
    // sockets close. Waiting rooms are not lost: their leases are given back below.
    if (versusEnabled) {
      match.setDraining()
      try {
        if (!(await within(DRAIN_MAX_MS, match.cancelAll('server-update')))) {
          log('shutdown.bound-exhausted', { step: 'cancel' }) // the owner-lost sweep of another instance is the fallback
        }
      } catch (error) {
        app.log.error({ err: sanitizeError(error) }, 'shutdown cancellation failed')
      }
    }
    for (const socket of io.sockets.sockets.values()) {
      const held = socket.data.membership
      if (!held) continue
      registry.vacate(held.code, held.seat, held.generation, socket)
      delete socket.data.membership
      // Transport close, so the client reconnects to the process that takes the rooms over.
      socket.conn.close()
    }
    if (versusEnabled) {
      // A failure is logged here, inside the bounded operation: shutdown goes on (the lease expires by itself).
      const release = (async () => {
        try {
          await hooks?.beforeReleaseLease?.()
          await admission.releaseLease(instanceId)
        } catch (error) {
          app.log.error({ err: sanitizeError(error) }, 'shutdown could not give the leases back')
        }
      })()
      // Same overall bound: whatever is left of it. A lease not given back expires by itself (ADR-0021).
      if (!(await within(DRAIN_MAX_MS - (clock() - startedAt), release))) log('shutdown.bound-exhausted', { step: 'release-leases' })
    }
    stoppers.forEach(stop => stop())
  }

  io.on('connection', socket => {
    const { connectionId } = socket.data
    log('socket.connected', { connectionId })
    const flips = createConnectionLimiter(CARD_FLIP_LIMIT, now)
    const rematches = createConnectionLimiter(REMATCH_REQUEST_LIMIT, now)

    command(socket, 'room:join', joinPayloadSchema, joinAckSchema, { ok: false, error: 'invalid' }, async ({ code }) => {
      try {
        await limits.limiter.enforce(ROOM_JOIN_LIMIT, socket.data.clientKey)
      } catch (error) {
        if (!(error instanceof RateLimitedError)) throw error
        limits.rejections.record(ROOM_JOIN_LIMIT.name, connectionId)
        return rateLimited(ROOM_JOIN_LIMIT, error.retryAfterSeconds)
      }
      if (draining) return { ok: false, error: 'invalid' } as const
      hooks?.joinQueued?.(code)
      return registry.enqueue(code, async () => {
        const asked = clock()
        let result = await admission.admit({ userId: socket.data.userId, sessionId: socket.data.sessionId, code, instanceId })
        // The owner of this match in progress is already past the 2 minutes: cancel its matches now (the same locked
        // sweep as the minute's) and ask again, so the player sees how the match ended instead of waiting for a tick.
        if (!result.ok && result.error === 'not-owner' && result.ownerGone) {
          await sweep()
          result = await admission.admit({ userId: socket.data.userId, sessionId: socket.data.sessionId, code, instanceId })
        }
        if (!result.ok) {
          // A live lease elsewhere: the client waits and asks again over a new connection.
          if (result.error === 'not-owner') return { ok: false, error: 'moved', retryAfterSeconds: result.retryAfterSeconds } as const
          if (result.error !== 'unauthorized') return result
          // The session died after the handshake: closing makes the client reconnect and learn it from the handshake.
          socket.disconnect(true)
          return { ok: false, error: 'invalid' } as const
        }
        // Admitted but nobody will be here (shutdown, or the socket went away meanwhile): give the new lease back.
        if (draining || !socket.connected) {
          await releaseIfEmpty(code)
          return { ok: false, error: 'invalid' } as const
        }

        // A socket holds one seat: joining another room gives up the previous one.
        const previous = socket.data.membership
        if (previous && previous.code !== code) void depart(socket, previous)
        hooks?.beforeOccupy?.(code)
        const { replaced, generation } = registry.occupy(code, result.seat, socket)
        socket.data.membership = { code, matchId: result.snapshot.matchId, seat: result.seat, generation }
        if (result.leaseMs > 0) registry.setDeadline(code, asked + result.leaseMs)
        if (replaced) {
          // ADR-0011, section 4: the older connection learns why, then closes; its disconnect is a stale generation.
          // Only if it still holds this seat: it may have moved to another room since.
          const was = { code, matchId: result.snapshot.matchId, seat: result.seat, generation: replaced.generation }
          if (sameMembership(replaced.socket.data.membership, was)) {
            delete replaced.socket.data.membership
            // Another identity here is a seat that was released over HTTP and taken: it just loses the room, silently.
            if (replaced.socket.data.userId === socket.data.userId) {
              replaced.socket.emit('connection:replaced', { matchId: result.snapshot.matchId })
              replaced.socket.disconnect(true)
            }
          }
        }
        log('room.joined', { matchId: result.snapshot.matchId, seat: result.seat, connectionId, replaced: replaced !== null })
        // A reconnection resumes the match; otherwise the second live seat starts it. Either publishes.
        if (!(await match.onPresent(code, result.seat)) && !(await match.maybeStart(code, result.snapshot))) await publish(code)
        return { ok: true, seat: result.seat } as const
      })
    })

    command(socket, 'room:leave', leavePayloadSchema, leaveAckSchema, { ok: false, error: 'invalid' }, async ({ matchId }) => {
      const held = socket.data.membership
      if (!held || held.matchId !== matchId) return { ok: false, error: 'stale-match' } as const
      return registry.enqueue(held.code, async () => {
        if (!sameMembership(socket.data.membership, held)) return { ok: false, error: 'stale-match' } as const
        const snapshot = await admission.snapshot(held.code)
        await hooks?.afterLeaveSnapshot?.()
        // Leaving a match in progress forfeits it at once (the result is saved before this answers).
        if (await match.leave(held.code, held.seat)) {
          registry.vacate(held.code, held.seat, held.generation, socket)
          if (sameMembership(socket.data.membership, held)) delete socket.data.membership
          return { ok: true } as const
        }
        // Leaving the waiting successor of a rematch ends it for both, whichever seat leaves.
        if (snapshot?.isRematch && snapshot.status === 'waiting' && !(await admission.cancelWaitingRematch(held.matchId, instanceId))) {
          // Still waiting and not cancelled by us: this process no longer holds the lease, so it cannot decide.
          if ((await admission.snapshot(held.code))?.status === 'waiting') {
            setImmediate(() => void registry.enqueue(held.code, async () => evict(held.code)))
            return { ok: false, error: 'stale-match' } as const
          }
        }
        // A match in progress that this process does not hold (it never started it): nothing to forfeit here.
        if (snapshot?.status === 'playing') return { ok: false, error: 'invalid' } as const
        if (held.seat === 1) {
          const released = await admission.releaseSeat({ userId: socket.data.userId, sessionId: socket.data.sessionId, code: held.code, instanceId })
          if (!released.ok && released.error === 'unauthorized') {
            socket.disconnect(true)
            return { ok: false, error: 'invalid' } as const
          }
          if (!released.ok) {
            // This process no longer serves the room: its socket must not free a seat the new owner holds.
            // After the ack, so the client reads the answer before its transport closes.
            setImmediate(() => void registry.enqueue(held.code, async () => evict(held.code)))
            return { ok: false, error: 'stale-match' } as const
          }
        }
        // The creator only goes away: the challenge stays open for them to come back.
        registry.vacate(held.code, held.seat, held.generation, socket)
        // The release above awaited: only delete the membership that is still this one.
        if (sameMembership(socket.data.membership, held)) delete socket.data.membership
        await releaseIfEmpty(held.code)
        if (!(await match.cancelRematch(held.code))) await publish(held.code)
        return { ok: true } as const
      })
    })

    command(socket, 'card:flip', cardFlipPayloadSchema, flipAckSchema, { ok: false, error: 'invalid' }, async ({ matchId, cardIndex }) => {
      const verdict = flips.consume()
      if (!verdict.allowed) {
        limits.rejections.record(CARD_FLIP_LIMIT.name, connectionId)
        return rateLimited(CARD_FLIP_LIMIT, verdict.retryAfterSeconds)
      }
      const held = socket.data.membership
      if (!held || held.matchId !== matchId) return { ok: false, error: 'stale-match' } as const
      return registry.enqueue(held.code, async () => {
        // Judged inside the queue: the seat may have been replaced while this waited.
        if (!sameMembership(socket.data.membership, held)) return { ok: false, error: 'stale-match' } as const
        return match.flip(held.code, held.seat, cardIndex)
      })
    })

    /** A rematch command: the socket's own seat in its own room, and the match it names must be that room's. */
    const rematchCommand = (matchId: string, run: (code: string, seat: 0 | 1) => Promise<RematchAck>): Promise<RematchAck> => {
      const held = socket.data.membership
      if (!held || held.matchId !== matchId) return Promise.resolve({ ok: false, error: 'stale-match' })
      return registry.enqueue(held.code, async () => (sameMembership(socket.data.membership, held) ? run(held.code, held.seat) : ({ ok: false, error: 'stale-match' } as const)))
    }
    command(socket, 'rematch:request', rematchRequestPayloadSchema, rematchAckSchema, { ok: false, error: 'invalid' }, async ({ matchId }) => {
      const verdict = rematches.consume()
      if (!verdict.allowed) {
        limits.rejections.record(REMATCH_REQUEST_LIMIT.name, connectionId)
        return rateLimited(REMATCH_REQUEST_LIMIT, verdict.retryAfterSeconds)
      }
      return rematchCommand(matchId, match.requestRematch)
    })
    command(socket, 'rematch:respond', rematchRespondPayloadSchema, rematchAckSchema, { ok: false, error: 'invalid' }, ({ matchId, offerId, accept }) =>
      rematchCommand(matchId, (code, seat) => match.respondRematch(code, seat, offerId, accept)),
    )

    socket.on('disconnect', () => {
      log('socket.disconnected', { connectionId })
      const held = socket.data.membership
      if (held) void depart(socket, held)
    })
  })

  return { io, instanceId, heartbeat, drain, sweep, revalidateSessions, absentSeats: (code: string) => match.absentSeats(code), hasGame: (code: string) => match.has(code), roomCodes: () => registry.codes(), occupantsOf: (code: string) => registry.occupants(code).map(({ seat }) => ({ seat })), claimStart: (matchId: string) => admission.claimStart(matchId, instanceId) }
}
