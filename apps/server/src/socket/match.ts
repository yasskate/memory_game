import {
  DISCONNECT_GRACE_MS,
  FINISHED_ROOM_RETENTION_MS,
  INACTIVITY_FORFEIT_MS,
  INACTIVITY_WARNING_MS,
  MISMATCH_DELAY_MS,
  PAIRS_BY_DIFFICULTY,
  createDeck,
  createVersusGame,
  matchFinishedSchema,
  totalMoves,
  versusReducer,
  type FlipAck,
  type ForfeitCause,
  type Seat,
  type VersusState,
} from '@memory-game/game'
import { sanitizeError } from '../logging'
import type { AdmissionRepository, RoomSnapshot } from './admission'
import { commonFaces, type GameView, type RoomRegistry } from './rooms'

// The match in progress (phase 5, PR 6a; ADR-0011). It lives in memory on the process that started it and every
// change goes through the room's queue, so timers, flips and presence never interleave. Rules are the reducer's
// (`versusReducer`); this module owns time: the mismatch delay, the 60 s grace of a missing player, the
// inactivity warning and forfeit, the duration, and saving the result before it is announced.

export interface Scheduler {
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export const realScheduler: Scheduler = {
  setTimeout: (run, ms) => setTimeout(run, ms).unref(),
  clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
}

type Timer = 'mismatch' | 'grace' | 'warn' | 'forfeit' | 'retention'

interface Game {
  matchId: string
  state: VersusState
  /** Monotonic ms of the first valid flip; the duration counts from here. */
  firstFlipAt: number | null
  /** When the match was paused (a seat is absent), and the paused time already counted after the first flip. */
  pausedAt: number | null
  pausedMs: number
  absentSince: [number | null, number | null]
  /** The idle count of the player on turn starts here; a pause shifts it, so the count freezes. */
  idleSince: number
  forfeitCause: ForfeitCause | null
  /** The result is being saved: nothing is published or accepted until it is. */
  saving: boolean
  summary: { durationMs: number; totalMoves: number } | null
  timers: Partial<Record<Timer, unknown>>
}

export interface MatchHooks {
  /** Tests of waiting rooms keep two live players without starting the match. */
  noStart?: boolean
  /** Before each attempt to save the result. May throw to simulate a failure. */
  beforeResultPersist?: (attempt: number) => Promise<void>
  /** After the result was committed, before the attempt returns. May throw to simulate a lost answer. */
  afterResultCommitted?: (attempt: number) => Promise<void>
}

export interface MatchRuntimeOptions {
  admission: AdmissionRepository
  registry: RoomRegistry
  instanceId: string
  /** Monotonic clock (ms): the whole game is timed on it. */
  clock: () => number
  /** Wall clock (ms), only to turn monotonic deadlines into the absolute ones clients count down to. */
  wall: () => number
  scheduler: Scheduler
  random: () => number
  /** Publishes the room's current state; the runtime never emits a view itself. */
  publish: (code: string) => Promise<void>
  log: (level: 'info' | 'error', message: string, fields?: Record<string, unknown>) => void
  hooks?: MatchHooks | undefined
  /** Waits between the attempts to save a result (three attempts). */
  retryDelaysMs?: number[]
}

export const createMatchRuntime = ({ admission, registry, instanceId, clock, wall, scheduler, random, publish, log, hooks, retryDelaysMs = [1_000, 3_000] }: MatchRuntimeOptions) => {
  const games = new Map<string, Game>()

  const isCurrent = (code: string, game: Game) => games.get(code) === game
  const finished = (game: Game) => game.state.status === 'finished'
  const paused = (game: Game) => game.pausedAt !== null
  const absent = (game: Game) => ([0, 1] as const).filter(seat => game.absentSince[seat] !== null)
  const sleep = (ms: number) => new Promise<void>(resolve => scheduler.setTimeout(resolve, ms))

  const clearTimer = (game: Game, name: Timer) => {
    if (game.timers[name] !== undefined) scheduler.clearTimeout(game.timers[name])
    delete game.timers[name]
  }
  /** Runs `task` in the room's queue after `ms`, unless the game is gone or the timer was replaced by then. */
  const after = (code: string, game: Game, name: Timer, ms: number, task: () => Promise<void>) => {
    clearTimer(game, name)
    const handle = scheduler.setTimeout(() => {
      if (game.timers[name] !== handle) return
      delete game.timers[name]
      registry.enqueue(code, async () => (isCurrent(code, game) ? task() : undefined)).catch((error: unknown) => log('error', 'match timer failed', { err: sanitizeError(error) }))
    }, Math.max(0, ms))
    game.timers[name] = handle
  }

  // --- idle, pause and grace ------------------------------------------------------------------

  const armIdle = (code: string, game: Game) => {
    clearTimer(game, 'warn')
    clearTimer(game, 'forfeit')
    if (finished(game) || game.saving || paused(game)) return
    after(code, game, 'warn', game.idleSince + INACTIVITY_WARNING_MS - clock(), async () => {
      if (!paused(game) && !finished(game)) await publish(code)
    })
    after(code, game, 'forfeit', game.idleSince + INACTIVITY_FORFEIT_MS - clock(), async () => {
      if (paused(game) || finished(game) || game.saving || clock() < game.idleSince + INACTIVITY_FORFEIT_MS) return
      await end(code, game, game.state.turn, 'inactivity')
    })
  }

  const rearmGrace = (code: string, game: Game) => {
    clearTimer(game, 'grace')
    const since = game.absentSince.flatMap(at => (at === null ? [] : [at]))
    if (since.length === 0) return
    const deadline = Math.min(...since) + DISCONNECT_GRACE_MS
    after(code, game, 'grace', deadline - clock(), async () => {
      const missing = absent(game)
      // A reconnection that reached the queue first has already cleared the absence.
      if (missing.length === 0 || finished(game) || game.saving) return
      if (clock() < Math.min(...game.absentSince.flatMap(at => (at === null ? [] : [at]))) + DISCONNECT_GRACE_MS) return rearmGrace(code, game)
      if (missing.length === 2) return cancel(code, game, 'both-absent')
      await end(code, game, missing[0]!, 'disconnect')
    })
  }

  // --- finishing ------------------------------------------------------------------------------

  const durationOf = (game: Game, at: number) => {
    if (game.firstFlipAt === null) return 0
    const openPause = game.pausedAt === null ? 0 : at - Math.max(game.pausedAt, game.firstFlipAt)
    return Math.max(0, Math.round(at - game.firstFlipAt - game.pausedMs - openPause))
  }

  /** Three attempts, with waits between; idempotent in the database, so a lost answer is just retried. */
  const persist = async (game: Game, durationMs: number): Promise<'saved' | 'gone' | 'failed'> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await hooks?.beforeResultPersist?.(attempt)
        const saved = await admission.finishMatch({
          matchId: game.matchId,
          instanceId,
          result: game.state.result!,
          forfeitCause: game.forfeitCause,
          players: [game.state.players[0], game.state.players[1]],
          totalMoves: totalMoves(game.state),
          durationMs,
        })
        await hooks?.afterResultCommitted?.(attempt)
        return saved.ok ? 'saved' : 'gone'
      } catch (error) {
        log('error', 'match result not saved', { err: sanitizeError(error), matchId: game.matchId, attempt })
        if (attempt < 2) await sleep(retryDelaysMs[attempt] ?? 3_000)
      }
    }
    return 'failed'
  }

  /**
   * Never announce a result that is not saved: after three failures the match is cancelled. If even that cannot be
   * saved, the attempt is kept (growing waits) until the database answers, and the room stays closed meanwhile.
   */
  const failPersistence = async (code: string, game: Game) => {
    log('error', 'match.persistence-failed', { matchId: game.matchId })
    // `inQueue`: the first attempt runs inside the room's queue already; later ones come from a timer.
    const cancelNow = async (attempt: number, inQueue: boolean): Promise<void> => {
      try {
        await admission.cancelPlaying(game.matchId, instanceId, 'persistence-failure')
      } catch (error) {
        log('error', 'match cancellation not saved', { err: sanitizeError(error), matchId: game.matchId })
        scheduler.setTimeout(() => void cancelNow(attempt + 1, false), Math.min(30_000, 1_000 * 2 ** attempt))
        return
      }
      games.delete(code)
      if (inQueue) await publish(code)
      else await registry.enqueue(code, () => publish(code)).catch(() => undefined)
    }
    await cancelNow(0, true)
  }

  const finish = async (code: string, game: Game) => {
    game.saving = true
    for (const name of ['mismatch', 'grace', 'warn', 'forfeit'] as const) clearTimer(game, name)
    const durationMs = durationOf(game, clock())
    const outcome = await persist(game, durationMs)
    if (outcome === 'failed') return failPersistence(code, game)
    if (outcome === 'gone') {
      games.delete(code)
      return
    }
    game.saving = false
    game.summary = { durationMs, totalMoves: totalMoves(game.state) }
    await publish(code)
    const payload = matchFinishedSchema.parse({ matchId: game.matchId, result: game.state.result, totalMoves: game.summary.totalMoves, durationMs })
    for (const occupant of registry.occupants(code)) occupant.socket.emit('match:finished', payload)
    after(code, game, 'retention', FINISHED_ROOM_RETENTION_MS, async () => void games.delete(code))
  }

  /** `loser` forfeits (leaving, a grace that ran out, inactivity): the reducer decides the result. */
  const end = async (code: string, game: Game, loser: Seat, cause: ForfeitCause) => {
    game.state = versusReducer(game.state, { type: 'forfeit', seat: loser })
    game.forfeitCause = cause
    await finish(code, game)
  }

  const cancel = async (code: string, game: Game, reason: 'both-absent') => {
    for (const name of ['mismatch', 'grace', 'warn', 'forfeit'] as const) clearTimer(game, name)
    games.delete(code)
    await admission.cancelPlaying(game.matchId, instanceId, reason)
    await publish(code)
  }

  // --- the public surface -------------------------------------------------------------------

  /**
   * Starts the match, only when both seats have a live connection on this process (being seated is not enough)
   * and the two clients share enough faces. `claimStart` is the one door: the database decides the owner.
   */
  const maybeStart = async (code: string, snapshot: RoomSnapshot): Promise<boolean> => {
    if (games.has(code) || snapshot.status !== 'waiting' || hooks?.noStart) return false
    const live = registry.occupants(code)
    if (live.length !== 2 || live.some(occupant => !occupant.socket.connected)) return false
    const faces = commonFaces(live.map(occupant => occupant.socket.data.cardFaceIds))
    const pairs = PAIRS_BY_DIFFICULTY[snapshot.difficulty]
    if (faces.length < pairs) return false
    const deck = createDeck(pairs, faces, random)
    const firstTurn: Seat = random() < 0.5 ? 0 : 1
    const claim = await admission.claimStart(snapshot.matchId, instanceId)
    if (!claim.ok) {
      log('info', 'match.start-refused', { matchId: snapshot.matchId, reason: claim.error })
      return false
    }
    const game: Game = {
      matchId: snapshot.matchId,
      state: createVersusGame(deck, firstTurn),
      firstFlipAt: null,
      pausedAt: null,
      pausedMs: 0,
      absentSince: [null, null],
      idleSince: clock(),
      forfeitCause: null,
      saving: false,
      summary: null,
      timers: {},
    }
    games.set(code, game)
    armIdle(code, game)
    log('info', 'match.started', { matchId: snapshot.matchId })
    await publish(code)
    return true
  }

  const flip = async (code: string, seat: Seat, cardIndex: number): Promise<FlipAck> => {
    const game = games.get(code)
    if (!game || finished(game) || game.saving) return { ok: false, error: 'invalid' }
    if (paused(game)) return { ok: false, error: 'paused' }
    if (game.state.turn !== seat) return { ok: false, error: 'not-your-turn' }
    const next = versusReducer(game.state, { type: 'flip', seat, cardIndex })
    if (next === game.state) return { ok: false, error: 'invalid' }
    game.state = next
    game.firstFlipAt ??= clock()
    game.idleSince = clock()
    if (next.status === 'resolving') {
      // The pair is covered after the delay whatever happens meanwhile, a pause included (ADR-0011).
      after(code, game, 'mismatch', MISMATCH_DELAY_MS, async () => {
        if (game.state.status !== 'resolving') return
        game.state = versusReducer(game.state, { type: 'resolve-mismatch' })
        game.idleSince = clock()
        armIdle(code, game)
        await publish(code)
      })
    }
    if (finished(game)) await finish(code, game)
    else {
      armIdle(code, game)
      await publish(code)
    }
    return { ok: true }
  }

  /** The player left or lost the connection: the match pauses and the grace period runs. Returns false if no match is in progress. */
  const onAbsent = async (code: string, seat: Seat): Promise<boolean> => {
    const game = games.get(code)
    if (!game || finished(game) || game.saving) return false
    game.absentSince[seat] ??= clock()
    if (game.pausedAt === null) {
      game.pausedAt = clock()
      clearTimer(game, 'warn')
      clearTimer(game, 'forfeit')
    }
    rearmGrace(code, game)
    await publish(code)
    return true
  }

  /** A seat has a live connection again; the match resumes when nobody is absent. Returns false if no match is in progress. */
  const onPresent = async (code: string, seat: Seat): Promise<boolean> => {
    const game = games.get(code)
    if (!game || finished(game) || game.saving) return false
    game.absentSince[seat] = null
    if (absent(game).length === 0 && game.pausedAt !== null) {
      const at = clock()
      if (game.firstFlipAt !== null) game.pausedMs += at - Math.max(game.pausedAt, game.firstFlipAt)
      game.idleSince += at - game.pausedAt
      game.pausedAt = null
      armIdle(code, game)
    }
    rearmGrace(code, game)
    await publish(code)
    return true
  }

  /** `room:leave` of a match in progress: forfeits it at once. */
  const leave = async (code: string, seat: Seat): Promise<boolean> => {
    const game = games.get(code)
    if (!game || finished(game) || game.saving) return false
    await end(code, game, seat, 'leave')
    return true
  }

  /** What a view needs of the match; deadlines are absolute (wall clock) from the monotonic ones. */
  const viewOf = (code: string): GameView | undefined => {
    const game = games.get(code)
    if (!game) return undefined
    const at = (deadline: number) => new Date(wall() + (deadline - clock())).toISOString()
    const missing = absent(game)
    const firstAbsent = missing.length === 0 ? null : missing.reduce((a, b) => ((game.absentSince[a] ?? 0) <= (game.absentSince[b] ?? 0) ? a : b))
    const phase = finished(game) ? 'finished' : paused(game) ? 'paused' : game.state.status === 'resolving' ? 'resolving' : 'playing'
    return {
      state: game.state,
      phase,
      deadlines:
        phase === 'finished'
          ? {}
          : firstAbsent !== null
            ? { absentSeat: firstAbsent, graceEndsAt: at((game.absentSince[firstAbsent] ?? 0) + DISCONNECT_GRACE_MS) }
            : { inactivityWarningAt: at(game.idleSince + INACTIVITY_WARNING_MS), inactivityForfeitAt: at(game.idleSince + INACTIVITY_FORFEIT_MS) },
      summary: game.summary,
      forfeitCause: game.forfeitCause,
    }
  }

  return {
    maybeStart,
    flip,
    onAbsent,
    onPresent,
    leave,
    viewOf,
    has: (code: string) => games.has(code),
    /** True while a result is being saved: nothing about the room may be published until it is. */
    isSaving: (code: string) => games.get(code)?.saving === true,
    /** The seats without a live connection (read-only, for tests and diagnostics). */
    absentSeats: (code: string) => (games.has(code) ? absent(games.get(code)!) : []),
  }
}

export type MatchRuntime = ReturnType<typeof createMatchRuntime>
