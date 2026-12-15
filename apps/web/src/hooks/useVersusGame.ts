import {
  FLIP_ACK_TIMEOUT_MS,
  VERSION_RETRY_INTERVAL_MS,
  VERSION_RETRY_MAX_MS,
  connectionReplacedSchema,
  flipAckSchema,
  handshakeErrorSchema,
  joinAckSchema,
  leaveAckSchema,
  rematchAckSchema,
  rematchStartedSchema,
  roomViewSchema,
  type RoomPhase,
  type RoomView,
} from '@memory-game/game'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { z } from 'zod'
import type { VersusSocket } from '../versus/socketClient'

/**
 * Client state of one versus match, rebuilt only from `room:state`.
 *
 * Server contract relied on (docs/architecture/multiplayer.md, ADR-0011):
 * - `room:join` for the seat of the same identity is idempotent and answers with a fresh personalized
 *   `room:state`. It is not a replacement of the same connection (no `connection:replaced`).
 * - After a reconnection this hook joins again (the successor once a rematch was accepted); a join that
 *   keeps failing surfaces `{ kind: 'join-failed' }` instead of leaving the screen stuck.
 *
 * Game commands are never queued: they go out volatile (dropped when the transport is not writable, even
 * if `connected` is still true before the ping expires) with an ack timeout, and every in-flight command
 * settles with a local `disconnected` result when the connection drops, the hook unmounts or the socket changes.
 */
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'disconnected'

type QuotaLimit = Extract<z.infer<typeof joinAckSchema>, { error: 'quota-exceeded' }>['limit']
type RateLimit = Extract<z.infer<typeof flipAckSchema>, { error: 'rate-limited' }>['limit']

/** Why the connection or a command cannot proceed. `null` means nothing is wrong. */
export type VersusFailure =
  | { kind: 'unauthorized' }
  /** The same seat connected elsewhere: "the match continues in another tab". */
  | { kind: 'replaced' }
  /** The versus switch is closed on the server. */
  | { kind: 'unavailable' }
  | { kind: 'rejected'; error: 'forbidden-origin' | 'invalid-request' }
  | { kind: 'quota-exceeded'; limit: QuotaLimit }
  | { kind: 'rate-limited'; limit: RateLimit; retryAfterSeconds?: number }
  /** `old`: this web build is outdated, reload. `new`: the server is older; retrying while `retrying`. */
  | { kind: 'version'; client: 'old' }
  | { kind: 'version'; client: 'new'; retrying: boolean }
  /** Joining a room failed `JOIN_ATTEMPTS` times; the cause is the last ack error. */
  | { kind: 'join-failed'; error: string }

/**
 * A command the client refused to send or that got no usable answer. `disconnected` and `timeout` are
 * ambiguous: the server may have applied the command. Callers reconcile from the next authoritative `room:state`.
 */
export type LocalCommandError = 'disconnected' | 'no-room' | 'pending' | 'timeout' | 'invalid'
export type LocalFailure = { ok: false; error: LocalCommandError }

export interface UseVersusGameOptions {
  /** `null` when the web is solo only: the hook stays inert. */
  socket: VersusSocket | null
}

/** Commands other than a flip give up waiting for their ack after this long. */
const COMMAND_ACK_TIMEOUT_MS = 10_000
/** A join that fails is retried this many times in total, `JOIN_RETRY_DELAY_MS` apart. */
const JOIN_ATTEMPTS = 3
const JOIN_RETRY_DELAY_MS = 1_000

const TERMINAL_PHASES: readonly RoomPhase[] = ['cancelled', 'expired']
const DISCONNECTED: LocalFailure = { ok: false, error: 'disconnected' }

interface JoinState {
  code: string
  status: 'inflight' | 'joined' | 'failed'
}

export function useVersusGame({ socket }: UseVersusGameOptions) {
  const [room, setRoom] = useState<RoomView | null>(null)
  const [connection, setConnection] = useState<ConnectionStatus>(socket ? 'connecting' : 'idle')
  const [error, setError] = useState<VersusFailure | null>(null)
  const [pendingFlip, setPendingFlip] = useState<number | null>(null)
  const [clockSkewMs, setClockSkewMs] = useState(0)
  const [successor, setSuccessor] = useState<{ matchId: string; code: string } | null>(null)

  const roomRef = useRef<RoomView | null>(null)
  const successorRef = useRef<{ matchId: string; code: string } | null>(null)
  /** Matches already left behind: their late states must not bring the screen back. */
  const retiredRef = useRef(new Set<string>())
  const joinRef = useRef<JoinState | null>(null)
  const pendingFlipRef = useRef<number | null>(null)
  const tokenRef = useRef(0)
  /** Token of the flip awaiting its ack; independent of the other commands. */
  const flipTokenRef = useRef<number | null>(null)
  /** The room the player asked to join, kept until `leave`, a new `join` or unmount, so a reconnection can recover it. */
  const joinTargetRef = useRef<string | null>(null)
  /** Set by `leave`: automatic recovery (reconnect, successor) stays off until the next explicit `join`. */
  const abandonedRef = useRef(false)
  const stoppedRef = useRef(false)
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>())
  /** Every command awaiting its ack; each entry settles its promise. */
  const opsRef = useRef(new Set<(result: LocalFailure) => void>())

  const settleAll = useCallback(() => {
    for (const settle of [...opsRef.current]) settle(DISCONNECTED)
  }, [])

  /**
   * Emits one command and resolves with its validated ack. Nothing is queued: while disconnected the
   * command is refused on the spot, and a volatile emit is dropped when the transport is stale.
   */
  const send = useCallback(
    <S extends z.ZodType<{ ok: boolean }>>(
      event: string,
      payload: unknown,
      schema: S,
      timeoutMs: number,
      flipIndex?: number,
    ): Promise<z.infer<S> | LocalFailure> => {
      if (!socket || !socket.connected) return Promise.resolve(DISCONNECTED)
      if (flipIndex !== undefined && pendingFlipRef.current !== null) return Promise.resolve({ ok: false, error: 'pending' })
      return new Promise(resolve => {
        const token = ++tokenRef.current
        let settled = false
        const settle = (result: z.infer<S> | LocalFailure) => {
          if (settled) return
          settled = true
          opsRef.current.delete(settle)
          if (flipIndex !== undefined && flipTokenRef.current === token) {
            flipTokenRef.current = null
            pendingFlipRef.current = null
            setPendingFlip(null)
          }
          resolve(result)
        }
        opsRef.current.add(settle)
        if (flipIndex !== undefined) {
          flipTokenRef.current = token
          pendingFlipRef.current = flipIndex
          setPendingFlip(flipIndex)
        }
        socket.volatile.timeout(timeoutMs).emit(event, payload, (timeoutError, raw) => {
          if (settled) return
          if (timeoutError) return settle({ ok: false, error: 'timeout' })
          const parsed = schema.safeParse(raw)
          if (!parsed.success) return settle({ ok: false, error: 'invalid' })
          const ack = parsed.data as { ok: boolean; error?: string; limit?: unknown; retryAfterSeconds?: number }
          if (!ack.ok && ack.error === 'quota-exceeded') setError({ kind: 'quota-exceeded', limit: ack.limit as QuotaLimit })
          else if (!ack.ok && ack.error === 'rate-limited') {
            setError({ kind: 'rate-limited', limit: ack.limit as RateLimit, retryAfterSeconds: ack.retryAfterSeconds })
          } else if (ack.ok) setError(current => (current?.kind === 'quota-exceeded' || current?.kind === 'rate-limited' ? null : current))
          settle(parsed.data)
        })
      })
    },
    [socket],
  )

  useEffect(() => {
    if (!socket) return
    abandonedRef.current = false
    stoppedRef.current = false
    let firstVersionFailureAt: number | null = null
    const timers = timersRef.current

    /** Joins `code` unless that join is already in flight or done; failures are retried a bounded number of times. */
    const ensureJoined = (code: string) => {
      if (abandonedRef.current || joinRef.current?.code === code) return
      const state: JoinState = { code, status: 'inflight' }
      joinRef.current = state
      const attempt = (n: number) => {
        void send('room:join', { code }, joinAckSchema, COMMAND_ACK_TIMEOUT_MS).then(result => {
          if (joinRef.current !== state) return // superseded, interrupted or disposed
          if (result.ok) {
            state.status = 'joined'
            setError(current => (current?.kind === 'join-failed' ? null : current))
            return
          }
          if (result.error === 'disconnected') {
            joinRef.current = null // the next `connect` joins again
            return
          }
          if (n + 1 < JOIN_ATTEMPTS) {
            const timer = setTimeout(() => {
              timers.delete(timer)
              if (joinRef.current === state) attempt(n + 1)
            }, JOIN_RETRY_DELAY_MS)
            timers.add(timer)
            return
          }
          state.status = 'failed'
          // Quotas and rate limits are already reported by `send` with their limit.
          if (result.error !== 'quota-exceeded' && result.error !== 'rate-limited') setError({ kind: 'join-failed', error: result.error })
        })
      }
      attempt(0)
    }

    const onRoomState = (payload: unknown) => {
      const parsed = roomViewSchema.safeParse(payload)
      if (!parsed.success) return
      const next = parsed.data
      const current = roomRef.current
      if (retiredRef.current.has(next.matchId)) return
      const sameMatch = current !== null && current.matchId === next.matchId
      // Versions only mean something within one match; a successor restarts them.
      if (sameMatch && next.version < current.version) return
      // `serverNow` of a current snapshot refreshes the skew even when nothing else changed.
      setClockSkewMs(Date.parse(next.serverNow) - Date.now())
      if (sameMatch && next.version === current.version) return
      if (current && !sameMatch) retiredRef.current.add(current.matchId)
      roomRef.current = next
      if (joinTargetRef.current === next.code) joinTargetRef.current = null // the room itself carries recovery now
      setRoom(next)
      if (next.rematch.state === 'accepted') {
        successorRef.current = next.rematch.next
        setSuccessor(next.rematch.next)
        ensureJoined(next.rematch.next.code)
      } else if (successorRef.current && successorRef.current.matchId !== next.matchId) {
        // A view that no longer offers the successor (and is not the successor itself) drops it.
        successorRef.current = null
        setSuccessor(null)
      } else if (successorRef.current?.matchId === next.matchId) {
        successorRef.current = null
        setSuccessor(null)
      }
    }

    const onConnect = () => {
      firstVersionFailureAt = null
      setConnection('connected')
      setError(null)
      // A reconnection rebuilds from `room:state`: join again (the successor once accepted). Nothing else is replayed.
      joinRef.current = null
      const current = roomRef.current
      // Priority: successor of the current match > outstanding explicit join > current non-terminal room.
      const target = abandonedRef.current
        ? joinTargetRef.current
        : (successorRef.current?.code ??
          joinTargetRef.current ??
          (current && !TERMINAL_PHASES.includes(current.phase) ? current.code : null))
      if (target) ensureJoined(target)
    }

    const onDisconnect = () => {
      // Before any reconnection: nothing Socket.IO buffered may reach the new connection.
      socket.sendBuffer.length = 0
      setConnection('disconnected')
      settleAll()
    }

    const onConnectError = (err: unknown) => {
      setConnection('disconnected')
      settleAll()
      const data = (err as { data?: unknown } | null)?.data
      const parsed = handshakeErrorSchema.safeParse(data)
      if (!parsed.success) return // a network failure: Socket.IO keeps reconnecting
      const refusal = parsed.data
      const stop = (failure: VersusFailure) => {
        stoppedRef.current = true
        socket.disconnect()
        setError(failure)
      }
      switch (refusal.error) {
        case 'unauthorized':
          return stop({ kind: 'unauthorized' })
        case 'unavailable':
          return stop({ kind: 'unavailable' })
        case 'forbidden-origin':
        case 'invalid-request':
          return stop({ kind: 'rejected', error: refusal.error })
        case 'version-unsupported': {
          if (refusal.client === 'old') return stop({ kind: 'version', client: 'old' })
          const now = Date.now()
          firstVersionFailureAt ??= now
          const retrying = now - firstVersionFailureAt + VERSION_RETRY_INTERVAL_MS <= VERSION_RETRY_MAX_MS
          setError({ kind: 'version', client: 'new', retrying })
          if (!retrying) return
          const timer = setTimeout(() => {
            timers.delete(timer)
            if (!stoppedRef.current) socket.connect()
          }, VERSION_RETRY_INTERVAL_MS)
          timers.add(timer)
        }
      }
    }

    const onReplaced = (payload: unknown) => {
      if (!connectionReplacedSchema.safeParse(payload).success) return
      stoppedRef.current = true
      setError({ kind: 'replaced' })
      socket.disconnect()
    }

    const onRematchStarted = (payload: unknown) => {
      const parsed = rematchStartedSchema.safeParse(payload)
      if (parsed.success) ensureJoined(parsed.data.code)
    }

    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('connect_error', onConnectError)
    socket.on('room:state', onRoomState)
    socket.on('connection:replaced', onReplaced)
    socket.on('rematch:started', onRematchStarted)
    setConnection(socket.connected ? 'connected' : 'connecting')
    if (!socket.connected) socket.connect()

    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('connect_error', onConnectError)
      socket.off('room:state', onRoomState)
      socket.off('connection:replaced', onReplaced)
      socket.off('rematch:started', onRematchStarted)
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
      joinRef.current = null
      joinTargetRef.current = null
      settleAll()
      socket.sendBuffer.length = 0
      socket.disconnect()
    }
  }, [socket, send, settleAll])

  const withRoom = <T,>(run: (matchId: string) => Promise<T | LocalFailure>): Promise<T | LocalFailure> => {
    const current = roomRef.current
    return current ? run(current.matchId) : Promise.resolve({ ok: false, error: 'no-room' })
  }

  const join = (code: string) => {
    joinTargetRef.current = code
    abandonedRef.current = false
    return send('room:join', { code }, joinAckSchema, COMMAND_ACK_TIMEOUT_MS)
  }
  const flip = (cardIndex: number) =>
    withRoom(matchId => send('card:flip', { matchId, cardIndex }, flipAckSchema, FLIP_ACK_TIMEOUT_MS, cardIndex))
  const leave = () => {
    joinTargetRef.current = null
    abandonedRef.current = true
    joinRef.current = null // supersedes any automatic join still retrying
    return withRoom(matchId => send('room:leave', { matchId }, leaveAckSchema, COMMAND_ACK_TIMEOUT_MS))
  }
  const requestRematch = () => withRoom(matchId => send('rematch:request', { matchId }, rematchAckSchema, COMMAND_ACK_TIMEOUT_MS))
  const respondRematch = (offerId: string, accept: boolean) =>
    withRoom(matchId => send('rematch:respond', { matchId, offerId, accept }, rematchAckSchema, COMMAND_ACK_TIMEOUT_MS))

  const phase: RoomPhase | null = room?.phase ?? null
  return {
    room,
    phase,
    connection,
    error,
    reloadRequired: error?.kind === 'version' && error.client === 'old',
    /** It is this player's turn and the match is being played. */
    myTurn: room !== null && room.phase === 'playing' && room.turn === room.you,
    /** Card index of the flip awaiting its ack, or `null`. */
    pendingFlip,
    /** `server clock - local clock` in ms, from the latest `serverNow`: add it to `Date.now()` to count deadlines down. */
    clockSkewMs,
    /** The successor of an accepted rematch (the hook joins it on its own). */
    successor,
    join,
    flip,
    leave,
    requestRematch,
    respondRematch,
  }
}
