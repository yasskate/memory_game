import {
  FLIP_ACK_TIMEOUT_MS,
  MOVED_RETRY_HARD_CAP_MS,
  MOVED_RETRY_MAX_MS,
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
 * Which room the player wants lives in one place, `desiredRef` (code + epoch): `join`, `leave`, an accepted
 * successor and a definitive rejection change it and bump the epoch; every join attempt carries the epoch it
 * was made under and is dropped if it changed. `room:state` is accepted only for the desired code, and a
 * state of a room the player left makes the hook send `room:leave` once.
 *
 * Game commands are never queued: they go out volatile (dropped when the transport is not writable, even
 * if `connected` is still true before the ping expires) with an ack timeout, and every in-flight command
 * settles with a local `disconnected` result when the connection drops, the hook unmounts or the socket changes.
 */
/** A moment worth a sound, found as the state is received (before React batches renders). */
export type RoomCue = 'pause' | 'offer' | 'turn'

/** A cue with the match it belongs to and its place in the order of reception. */
export interface ReceivedCue {
  cue: RoomCue
  matchId: string
  index: number
}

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
/** Between `moved` retries: what the server suggests, at least this, growing by this much each time, at most MAX. */
const MOVED_MIN_DELAY_MS = 1_000
const MOVED_STEP_MS = 1_000
const MOVED_MAX_DELAY_MS = 10_000
/** Added to what the server says it needs before the owner can be swept. */
const MOVED_SERVER_SLACK_MS = 15_000

const TERMINAL_PHASES: readonly RoomPhase[] = ['cancelled', 'expired']
const DISCONNECTED: LocalFailure = { ok: false, error: 'disconnected' }

/** The one source of truth for which room the player wants; every join attempt is tied to its epoch. */
interface Desired {
  code: string | null
  /** Bumped by every explicit join, leave, accepted successor and definitive rejection. 0 = untouched. */
  epoch: number
}

/** Answers that will not change on retry: the join is dropped and the previous room is wanted again. */
const DEFINITIVE_JOIN_ERRORS: readonly string[] = ['not-found', 'full', 'expired', 'cancelled', 'quota-exceeded']

export function useVersusGame({ socket }: UseVersusGameOptions) {
  const [room, setRoom] = useState<RoomView | null>(null)
  const [connection, setConnection] = useState<ConnectionStatus>(socket ? 'connecting' : 'idle')
  const [error, setError] = useState<VersusFailure | null>(null)
  const [pendingFlip, setPendingFlip] = useState<number | null>(null)
  const [clockSkewMs, setClockSkewMs] = useState(0)
  const [successor, setSuccessor] = useState<{ matchId: string; code: string } | null>(null)

  /** My offer was declined: when it was received, so a local wait can start. Tracked at receipt, not at render. */
  const [rematchRejectedMine, setRematchRejectedMine] = useState<{ matchId: string; at: number } | null>(null)
  /** Cues found at receipt and not yet taken; `cueSeq` says when there are new ones. */
  const pendingCuesRef = useRef<ReceivedCue[]>([])
  const cueCountRef = useRef(0)
  const [cueSeq, setCueSeq] = useState(0)
  /** The latest state received (even a repeat), the offer last cued, and whether the next state is a snapshot after (re)connecting. */
  const lastReceivedRef = useRef<RoomView | null>(null)
  const cuedOfferRef = useRef<string | null>(null)
  const resyncRef = useRef(true)
  /** Match in which my rematch offer is out (my request was acknowledged, or a received state showed it). */
  const offerOutRef = useRef<string | null>(null)

  /** Confirmed by a `room:state` that matched `desiredRef`. */
  const roomRef = useRef<RoomView | null>(null)
  const desiredRef = useRef<Desired>({ code: null, epoch: 0 })
  const successorRef = useRef<{ matchId: string; code: string } | null>(null)
  /** Matches we already told the server we left, so a stray state of one asks only once. */
  const leftRef = useRef(new Set<string>())
  /** The automatic join (successor, reconnection) in flight or done for this epoch. */
  const autoJoinRef = useRef<number | null>(null)
  const pendingFlipRef = useRef<number | null>(null)
  const tokenRef = useRef(0)
  /** Token of the flip awaiting its ack; independent of the other commands. */
  const flipTokenRef = useRef<number | null>(null)
  const stoppedRef = useRef(false)
  /**
   * The wait for a room another process serves, scoped to the join epoch that started it. `retry` is the pending
   * reconnection, `deadline` the end of the wait; both die with the recovery.
   */
  const recoveryRef = useRef<{
    epoch: number
    startedAt: number
    /** When the wait ends: the usual time, or later when the server says the owner can only be swept later (capped). */
    deadlineAt: number
    count: number
    retry?: ReturnType<typeof setTimeout>
    deadline?: ReturnType<typeof setTimeout>
  } | null>(null)
  const [recovering, setRecovering] = useState(false)
  /** The join epoch whose wait ran out: a late `moved` of it ends in the same failure instead of starting a new wait. */
  const expiredEpochRef = useRef<number | null>(null)
  /**
   * Earliest time (Date.now) the server allows another join for an epoch, and the join held back until then. They
   * outlive the recovery (the single attempt of a late reconnection still honors the hint) and die with the epoch.
   */
  const minRetryRef = useRef<{ epoch: number; at: number } | null>(null)
  const holdRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>())
  /** Every command awaiting its ack; each entry settles its promise. */
  const opsRef = useRef(new Set<(result: LocalFailure) => void>())

  const settleAll = useCallback(() => {
    for (const settle of [...opsRef.current]) settle(DISCONNECTED)
  }, [])

  /** Ends the wait for a moved room: its retry and its deadline are cancelled, whatever the reason. */
  const clearRecovery = useCallback(() => {
    const recovery = recoveryRef.current
    if (!recovery) return
    clearTimeout(recovery.retry)
    clearTimeout(recovery.deadline)
    recoveryRef.current = null
    setRecovering(false)
  }, [])

  /** Asks again over a fresh connection after `max(server hint, backoff up to the cap)`, never past the deadline. */
  const scheduleRetry = useCallback(
    (recovery: NonNullable<typeof recoveryRef.current>, retryAfterSeconds = 0) => {
      clearTimeout(recovery.retry)
      const known = minRetryRef.current?.epoch === recovery.epoch ? minRetryRef.current.at : 0
      // The hint only extends the deadline (see the moved handler): between attempts the wait is capped, so a live
      // owner on another connection is reached well within its grace period.
      const hintMs = Math.min(retryAfterSeconds * 1000, MOVED_MAX_DELAY_MS)
      minRetryRef.current = { epoch: recovery.epoch, at: Math.max(known, Date.now() + hintMs) }
      const backoff = Math.min(MOVED_MIN_DELAY_MS + recovery.count++ * MOVED_STEP_MS, MOVED_MAX_DELAY_MS)
      const untilDeadline = Math.max(0, recovery.deadlineAt - Date.now())
      const delay = Math.min(Math.max(backoff, hintMs), untilDeadline)
      recovery.retry = setTimeout(() => {
        recovery.retry = undefined
        if (recoveryRef.current !== recovery || stoppedRef.current) return
        socket?.disconnect()
        socket?.connect()
      }, delay)
    },
    [socket],
  )

  const want = (code: string | null) => {
    desiredRef.current = { code, epoch: desiredRef.current.epoch + 1 }
    autoJoinRef.current = null
    clearTimeout(holdRef.current)
    minRetryRef.current = null
    clearRecovery()
    return desiredRef.current.epoch
  }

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

  /** One join attempt tied to `epoch`. A changed epoch drops it before it sends or acts on its answer (`stale`). */
  const attemptJoin = useCallback(
    async (code: string, epoch: number) => {
      if (desiredRef.current.epoch !== epoch) return { result: { ok: false, error: 'invalid' } as LocalFailure, stale: true }
      const result = await send('room:join', { code }, joinAckSchema, COMMAND_ACK_TIMEOUT_MS)
      if (desiredRef.current.epoch !== epoch) return { result, stale: true }
      // Another process serves the room: wait for it to be released or expire, asking over a fresh connection
      // (a new one may land on the process that serves it). Not an error until the lease time has passed.
      if (!result.ok && result.error === 'moved') {
        // This join's wait already ran out: say so again (a reconnection cleared the message), never wait anew.
        if (expiredEpochRef.current === epoch) {
          setError({ kind: 'join-failed', error: 'moved' })
          return { result, stale: false }
        }
        let recovery = recoveryRef.current
        if (recovery?.epoch !== epoch) {
          clearRecovery()
          const at = Date.now()
          const started: NonNullable<typeof recovery> = { epoch, startedAt: at, deadlineAt: at + MOVED_RETRY_MAX_MS, count: 0 }
          recovery = recoveryRef.current = started
          setRecovering(true)
        }
        // A dead owner cannot be swept before its time: wait for what the server says, plus a margin, but never past the cap.
        const wanted = Date.now() + (result.retryAfterSeconds ?? 0) * 1000 + MOVED_SERVER_SLACK_MS
        const deadlineAt = Math.min(recovery.startedAt + MOVED_RETRY_HARD_CAP_MS, Math.max(recovery.deadlineAt, wanted))
        if (deadlineAt > recovery.deadlineAt || recovery.deadline === undefined) {
          const current = recovery
          current.deadlineAt = deadlineAt
          clearTimeout(current.deadline)
          // The end of the wait does not depend on another answer ever arriving.
          current.deadline = setTimeout(() => {
            if (recoveryRef.current !== current) return
            clearRecovery()
            expiredEpochRef.current = epoch
            setError({ kind: 'join-failed', error: 'moved' })
          }, Math.max(0, deadlineAt - Date.now()))
        }
        scheduleRetry(recovery, result.retryAfterSeconds)
        return { result, stale: false }
      }
      if (result.ok) clearRecovery()
      // A definitive rejection gives the previous room back; ambiguous outcomes keep the wish.
      if (!result.ok && DEFINITIVE_JOIN_ERRORS.includes(result.error)) {
        want(roomRef.current?.code ?? null)
        if (result.error !== 'quota-exceeded') setError({ kind: 'join-failed', error: result.error })
      } else if (result.ok) setError(current => (current?.kind === 'join-failed' ? null : current))
      return { result, stale: false }
    },
    [send, clearRecovery, scheduleRetry],
  )

  useEffect(() => {
    if (!socket) return
    stoppedRef.current = false
    let firstVersionFailureAt: number | null = null
    const timers = timersRef.current

    /** Automatic join of the desired room: bounded retries on ambiguous failures, once per epoch. */
    const autoJoin = () => {
      const { code, epoch } = desiredRef.current
      if (code === null || autoJoinRef.current === epoch) return
      // A reconnection that came before the server's minimum waits for it: while the recovery runs never past its
      // deadline, and after it the single attempt still honors the hint.
      const recovery = recoveryRef.current
      const minimum = minRetryRef.current?.epoch === epoch ? minRetryRef.current.at : 0
      const limit = recovery?.epoch === epoch ? recovery.deadlineAt : Infinity
      const wait = Math.min(minimum, limit) - Date.now()
      if (wait > 0) {
        clearTimeout(holdRef.current)
        holdRef.current = setTimeout(() => {
          holdRef.current = undefined
          autoJoin()
        }, wait)
        return
      }
      autoJoinRef.current = epoch
      const attempt = (n: number) => {
        void attemptJoin(code, epoch).then(({ result, stale }) => {
          if (stale || result.ok) return
          if (result.error === 'disconnected') {
            autoJoinRef.current = null // the next `connect` joins again
            return
          }
          if (DEFINITIVE_JOIN_ERRORS.includes(result.error)) return
          if (result.error === 'moved') return // attemptJoin schedules the new connection that asks again
          // Inside a moved recovery, ambiguous failures follow its policy (and its deadline), not the 3-try limit.
          const active = recoveryRef.current
          if (active?.epoch === epoch) return scheduleRetry(active)
          // After the deadline the reconnection got its one attempt: the failure stays, nothing is retried.
          if (expiredEpochRef.current === epoch) return setError({ kind: 'join-failed', error: 'moved' })
          if (n + 1 < JOIN_ATTEMPTS) {
            const timer = setTimeout(() => {
              timers.delete(timer)
              attempt(n + 1)
            }, JOIN_RETRY_DELAY_MS)
            timers.add(timer)
            return
          }
          if (result.error !== 'rate-limited') setError({ kind: 'join-failed', error: result.error })
        })
      }
      attempt(0)
    }

    /** Cues from the transition between this state and the previous one of the same match. A snapshot (the first state of a connection) makes none. */
    const trackCues = (next: RoomView) => {
      const last = lastReceivedRef.current
      const before = last?.matchId === next.matchId ? last : null
      if (before && next.version < before.version) return
      lastReceivedRef.current = next
      const offerId = next.phase === 'finished' && next.rematch.state === 'offered' && next.rematch.offeredBy !== next.you ? next.rematch.offerId : null
      const newOffer = offerId !== null && offerId !== cuedOfferRef.current
      if (offerId !== null) cuedOfferRef.current = offerId
      const snapshot = resyncRef.current
      resyncRef.current = false
      if (snapshot || before?.version === next.version) return
      const cues: RoomCue[] = []
      if (next.phase === 'paused' && before !== null && before.phase !== 'paused') cues.push('pause')
      if (newOffer) cues.push('offer')
      const started = before === null && last?.phase === 'finished' && last.rematch.state === 'accepted' && last.rematch.next.matchId === next.matchId
      if (next.phase === 'playing' && next.turn === next.you && (started || (before !== null && (before.phase === 'waiting' || before.turn !== next.turn)))) cues.push('turn')
      if (cues.length === 0) return
      pendingCuesRef.current.push(...cues.map(cue => ({ cue, matchId: next.matchId, index: cueCountRef.current++ })))
      setCueSeq(n => n + 1)
    }

    /** Follows who has an offer out as each state is received, so batching renders cannot hide it. */
    const trackOffer = (next: RoomView) => {
      if (offerOutRef.current !== null && offerOutRef.current !== next.matchId) offerOutRef.current = null
      const { rematch } = next
      if (next.phase !== 'finished' || rematch.state === 'none') return
      if (rematch.state === 'offered') offerOutRef.current = rematch.offeredBy === next.you ? next.matchId : null
      else if (rematch.state === 'rejected' && offerOutRef.current === next.matchId) setRematchRejectedMine({ matchId: next.matchId, at: Date.now() })
      if (rematch.state !== 'offered') offerOutRef.current = null
    }

    const onRoomState = (payload: unknown) => {
      const parsed = roomViewSchema.safeParse(payload)
      if (!parsed.success) return
      const next = parsed.data
      let desired = desiredRef.current
      if (desired.epoch === 0) {
        // Nothing asked yet: the server pushed a room, so that is the one wanted.
        want(next.code)
        desired = desiredRef.current
      }
      if (desired.code === null) {
        // The player left this room; do not keep the seat for them.
        if (!leftRef.current.has(next.matchId)) {
          leftRef.current.add(next.matchId)
          void send('room:leave', { matchId: next.matchId }, leaveAckSchema, COMMAND_ACK_TIMEOUT_MS)
        }
        return
      }
      if (next.code !== desired.code) return
      trackCues(next)
      const current = roomRef.current
      const sameMatch = current !== null && current.matchId === next.matchId
      // Versions only mean something within one match; a successor restarts them.
      if (sameMatch && next.version < current.version) return
      // `serverNow` of a current snapshot refreshes the skew even when nothing else changed.
      setClockSkewMs(Date.parse(next.serverNow) - Date.now())
      if (sameMatch && next.version === current.version) return
      roomRef.current = next
      setRoom(next)
      trackOffer(next)
      if (successorRef.current?.matchId === next.matchId) {
        successorRef.current = null
        setSuccessor(null)
      }
      if (next.rematch.state === 'accepted' && desired.code === next.code) {
        successorRef.current = next.rematch.next
        setSuccessor(next.rematch.next)
        want(next.rematch.next.code)
        autoJoin()
      }
    }

    const onConnect = () => {
      // The transport is back (by itself or by our retry): a pending forced reconnection is no longer needed.
      const recovery = recoveryRef.current
      if (recovery) {
        clearTimeout(recovery.retry)
        recovery.retry = undefined
      }
      firstVersionFailureAt = null
      setConnection('connected')
      // The failure of a wait that ran out stays until a join succeeds (or an explicit one starts anew).
      if (expiredEpochRef.current !== desiredRef.current.epoch) setError(null)
      // A reconnection rebuilds from `room:state`: join the wanted room again. Nothing else is replayed.
      autoJoinRef.current = null
      const { code } = desiredRef.current
      const current = roomRef.current
      if (code !== null && !(current?.code === code && TERMINAL_PHASES.includes(current.phase))) autoJoin()
    }

    const onDisconnect = () => {
      // Before any reconnection: nothing Socket.IO buffered may reach the new connection.
      socket.sendBuffer.length = 0
      resyncRef.current = true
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
        clearRecovery()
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
      clearRecovery()
      setError({ kind: 'replaced' })
      socket.disconnect()
    }

    const onRematchStarted = (payload: unknown) => {
      const parsed = rematchStartedSchema.safeParse(payload)
      // Only for the match being watched; a player who left does not follow.
      if (!parsed.success || desiredRef.current.code === null || roomRef.current?.matchId !== parsed.data.matchId) return
      if (desiredRef.current.code === parsed.data.code) return
      // Only while the player still wants the room that is ending: an explicit change of room since then stands.
      if (desiredRef.current.code !== roomRef.current.code) return
      want(parsed.data.code)
      autoJoin()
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
      clearRecovery()
      clearTimeout(holdRef.current)
      desiredRef.current = { code: null, epoch: 0 }
      autoJoinRef.current = null
      settleAll()
      socket.sendBuffer.length = 0
      socket.disconnect()
    }
  }, [socket, send, settleAll, attemptJoin, clearRecovery, scheduleRetry])

  const withRoom = <T,>(run: (matchId: string) => Promise<T | LocalFailure>): Promise<T | LocalFailure> => {
    const current = roomRef.current
    return current ? run(current.matchId) : Promise.resolve({ ok: false, error: 'no-room' })
  }

  /** Asks for `code`. The wish survives a lost connection and replaces any earlier one; a definitive rejection restores the previous room. */
  const join = (code: string) => {
    // An explicit join starts anew: the failure of an earlier one (a wait that ran out) is no longer current.
    setError(current => (current?.kind === 'join-failed' ? null : current))
    const epoch = want(code)
    return attemptJoin(code, epoch).then(({ result }) => result)
  }
  const flip = (cardIndex: number) =>
    withRoom(matchId => send('card:flip', { matchId, cardIndex }, flipAckSchema, FLIP_ACK_TIMEOUT_MS, cardIndex))
  /** Leaving ends the wish: late states of the room are ignored and recovery stops until the next `join`. */
  const leave = (options?: { onlyIf?: string }) => {
    const current = roomRef.current
    // The caller means a finished match; if another one arrived meanwhile, leaving would forfeit it.
    if (options?.onlyIf !== undefined && (current?.matchId !== options.onlyIf || current.phase !== 'finished')) {
      return Promise.resolve<LocalFailure>({ ok: false, error: 'no-room' })
    }
    want(null)
    roomRef.current = null
    successorRef.current = null
    setRoom(null)
    setSuccessor(null)
    if (!current) return Promise.resolve<LocalFailure>({ ok: false, error: 'no-room' })
    leftRef.current.add(current.matchId)
    return send('room:leave', { matchId: current.matchId }, leaveAckSchema, COMMAND_ACK_TIMEOUT_MS)
  }
  const requestRematch = () =>
    withRoom(matchId => {
      const sentAt = roomRef.current?.version
      return send('rematch:request', { matchId }, rematchAckSchema, COMMAND_ACK_TIMEOUT_MS).then(result => {
        // A newer state of the match already carries the truth (the server broadcasts the offer): a late ack must not override it.
        const latest = roomRef.current
        if (result.ok && latest?.matchId === matchId && latest.version === sentAt) offerOutRef.current = matchId
        return result
      })
    })
  const respondRematch = (offerId: string, accept: boolean) =>
    withRoom(matchId => send('rematch:respond', { matchId, offerId, accept }, rematchAckSchema, COMMAND_ACK_TIMEOUT_MS))

  /** The cues received since the last call that belong to the current match (an older match's are stale). */
  const takeCues = useCallback(() => pendingCuesRef.current.splice(0).filter(received => received.matchId === roomRef.current?.matchId), [])
  /** How many cues have been received so far: a setting change at this point governs the cues after it. */
  const cueCount = useCallback(() => cueCountRef.current, [])
  const phase: RoomPhase | null = room?.phase ?? null
  return {
    /** Waiting for a room another process serves (`moved`); not a failure, and independent of `connection`. */
    recovering,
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
    rematchRejectedMine,
    /** Bumps when `takeCues` has something new. */
    cueSeq,
    /** The cues found at receipt since the last call. */
    takeCues,
    cueCount,
    join,
    flip,
    leave,
    requestRematch,
    respondRematch,
  }
}
