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

/** A command the client refused to send (nothing was emitted) or that got no usable answer. */
export type LocalCommandError = 'disconnected' | 'no-room' | 'pending' | 'timeout' | 'invalid'
export type LocalFailure = { ok: false; error: LocalCommandError }

export interface UseVersusGameOptions {
  /** `null` when the web is solo only: the hook stays inert. */
  socket: VersusSocket | null
}

/** Commands other than a flip give up waiting for their ack after this long. */
const COMMAND_ACK_TIMEOUT_MS = 10_000

const TERMINAL_PHASES: readonly RoomPhase[] = ['cancelled', 'expired']

export function useVersusGame({ socket }: UseVersusGameOptions) {
  const [room, setRoom] = useState<RoomView | null>(null)
  const [connection, setConnection] = useState<ConnectionStatus>(socket ? 'connecting' : 'idle')
  const [error, setError] = useState<VersusFailure | null>(null)
  const [pendingFlip, setPendingFlip] = useState<number | null>(null)
  const [clockSkewMs, setClockSkewMs] = useState(0)
  const [successor, setSuccessor] = useState<{ matchId: string; code: string } | null>(null)

  const roomRef = useRef<RoomView | null>(null)
  /** Matches already left behind: their late states must not bring the screen back. */
  const retiredRef = useRef(new Set<string>())
  const joinedSuccessorRef = useRef<string | null>(null)
  const pendingRef = useRef<{ token: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const tokenRef = useRef(0)
  const stoppedRef = useRef(false)
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>())

  const clearPending = useCallback(() => {
    if (pendingRef.current) clearTimeout(pendingRef.current.timer)
    pendingRef.current = null
    setPendingFlip(null)
  }, [])

  useEffect(() => {
    if (!socket) return
    stoppedRef.current = false
    let firstVersionFailureAt: number | null = null
    const timers = timersRef.current

    const joinSuccessor = (code: string) => {
      if (joinedSuccessorRef.current === code || !socket.connected) return
      joinedSuccessorRef.current = code
      socket.emit('room:join', { code }, () => {
        // The reply is `room:state`; a failed join is retried by the next view that still offers it.
      })
    }

    const onRoomState = (payload: unknown) => {
      const parsed = roomViewSchema.safeParse(payload)
      if (!parsed.success) return
      const next = parsed.data
      const current = roomRef.current
      if (retiredRef.current.has(next.matchId)) return
      // Versions only mean something within one match; a successor restarts them.
      if (current && current.matchId === next.matchId && next.version <= current.version) return
      if (current && current.matchId !== next.matchId) retiredRef.current.add(current.matchId)
      roomRef.current = next
      setRoom(next)
      setClockSkewMs(Date.parse(next.serverNow) - Date.now())
      if (next.rematch.state === 'accepted') {
        setSuccessor(next.rematch.next)
        joinSuccessor(next.rematch.next.code)
      } else {
        setSuccessor(null)
      }
    }

    const onConnect = () => {
      firstVersionFailureAt = null
      setConnection('connected')
      setError(null)
      const current = roomRef.current
      // A reconnection rebuilds from `room:state`: ask for it again. Nothing else is replayed.
      if (current && !TERMINAL_PHASES.includes(current.phase)) {
        socket.emit('room:join', { code: current.code }, () => {})
      }
    }

    const onDisconnect = () => {
      setConnection('disconnected')
      clearPending()
    }

    const onConnectError = (err: unknown) => {
      setConnection('disconnected')
      clearPending()
      const data = (err as { data?: unknown } | null)?.data
      const parsed = handshakeErrorSchema.safeParse(data)
      if (!parsed.success) return // a network failure: Socket.IO keeps reconnecting
      const refusal = parsed.data
      switch (refusal.error) {
        case 'unauthorized':
          stoppedRef.current = true
          socket.disconnect()
          setError({ kind: 'unauthorized' })
          return
        case 'unavailable':
          stoppedRef.current = true
          socket.disconnect()
          setError({ kind: 'unavailable' })
          return
        case 'forbidden-origin':
        case 'invalid-request':
          stoppedRef.current = true
          socket.disconnect()
          setError({ kind: 'rejected', error: refusal.error })
          return
        case 'version-unsupported': {
          if (refusal.client === 'old') {
            stoppedRef.current = true
            socket.disconnect()
            setError({ kind: 'version', client: 'old' })
            return
          }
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
      if (parsed.success) joinSuccessor(parsed.data.code)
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
      if (pendingRef.current) clearTimeout(pendingRef.current.timer)
      pendingRef.current = null
      socket.disconnect()
    }
  }, [socket, clearPending])

  /**
   * Emits one command and resolves with its validated ack. Nothing is queued: while disconnected the
   * command is refused on the spot, so a stale move never replays after a reconnection.
   */
  const send = useCallback(
    <S extends z.ZodType<{ ok: boolean }>>(
      event: string,
      payload: unknown,
      schema: S,
      timeoutMs: number,
      isFlip = false,
    ): Promise<z.infer<S> | LocalFailure> => {
      if (!socket || !socket.connected) return Promise.resolve({ ok: false, error: 'disconnected' })
      if (isFlip && pendingRef.current) return Promise.resolve({ ok: false, error: 'pending' })
      return new Promise(resolve => {
        const token = ++tokenRef.current
        let settled = false
        const settle = (result: z.infer<S> | LocalFailure) => {
          if (settled) return
          settled = true
          if (isFlip && pendingRef.current?.token === token) clearPending()
          else clearTimeout(timer)
          resolve(result)
        }
        const timer = setTimeout(() => settle({ ok: false, error: 'timeout' }), timeoutMs)
        if (isFlip) {
          pendingRef.current = { token, timer }
          setPendingFlip((payload as { cardIndex: number }).cardIndex)
        }
        socket.emit(event, payload, (raw: unknown) => {
          if (settled) return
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
    [socket, clearPending],
  )

  const withRoom = <T,>(run: (matchId: string) => Promise<T | LocalFailure>): Promise<T | LocalFailure> => {
    const current = roomRef.current
    return current ? run(current.matchId) : Promise.resolve({ ok: false, error: 'no-room' })
  }

  const join = useCallback(
    (code: string) => send('room:join', { code }, joinAckSchema, COMMAND_ACK_TIMEOUT_MS),
    [send],
  )
  const flip = (cardIndex: number) =>
    withRoom(matchId => send('card:flip', { matchId, cardIndex }, flipAckSchema, FLIP_ACK_TIMEOUT_MS, true))
  const leave = () => withRoom(matchId => send('room:leave', { matchId }, leaveAckSchema, COMMAND_ACK_TIMEOUT_MS))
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
