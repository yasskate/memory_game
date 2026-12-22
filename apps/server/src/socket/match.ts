import { randomUUID } from 'node:crypto'
import {
  DISCONNECT_GRACE_MS,
  FINISHED_ROOM_RETENTION_MS,
  INACTIVITY_FORFEIT_MS,
  INACTIVITY_WARNING_MS,
  MISMATCH_DELAY_MS,
  REMATCH_OFFER_TTL_MS,
  PAIRS_BY_DIFFICULTY,
  createDeck,
  createVersusGame,
  matchFinishedSchema,
  totalMoves,
  versusReducer,
  type FlipAck,
  type GameCard,
  type RematchAck,
  type RematchView,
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

type Timer = 'mismatch' | 'grace' | 'warn' | 'forfeit' | 'retention' | 'rematch'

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
  /** The rematch of a finished match: an offer with its id and expiry, then the successor. */
  rematch: { view: RematchView; offerId?: string; expiresAt?: number }
  /** The retention time passed while an offer was open: the game is dropped as soon as the offer ends. */
  retentionDue: boolean
  timers: Partial<Record<Timer, unknown>>
}

export interface MatchHooks {
  /** Tests of waiting rooms keep two live players without starting the match. */
  noStart?: boolean
  /** The sweep of dead owners locked the dead instances and has not cancelled yet. May pause it. */
  afterSweepLock?: () => Promise<void>
  /** The sweep at boot finished. */
  onBootSweep?: () => void
  /** The periodic sweep ran its minute; `active` says whether this process had anything to do. */
  onSweepTick?: (active: boolean) => void
  /** After the first validity check of a rematch's creation, before it inserts. May pause it. */
  afterRematchValidation?: () => Promise<void>
  /** Before the start claim reaches the database. May pause the start. */
  beforeClaim?: () => Promise<void>
  /** Before each attempt to publish a saved result. May throw to simulate a publication failure. */
  beforeAnnounce?: (attempt: number) => Promise<void>
  /** Before each attempt to confirm with the database that a start was ours. May throw. */
  beforeConfirmStart?: () => Promise<void>
  /** After the start commit, before its answer is used. May throw to simulate a lost answer. */
  afterStartCommit?: () => Promise<void>
  /** Before each attempt to publish the state after a change (flip, presence, timer). May throw. */
  beforeStatePublish?: (attempt: number) => Promise<void>
  /** Before each attempt to cancel a match in the database. May throw to simulate a failure. */
  beforeCancel?: (attempt: number) => Promise<void>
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
  let draining = false
  /** Retries scheduled and not yet finished: shutdown waits for them (under its own bound). */
  let busy = 0
  const idleWaiters: (() => void)[] = []
  const retryLater = (run: () => Promise<unknown>, ms: number) => {
    busy += 1
    scheduler.setTimeout(() => {
      void run()
        .catch(() => undefined)
        .finally(() => {
          busy -= 1
          if (busy === 0) idleWaiters.splice(0).forEach(resolve => resolve())
        })
    }, ms)
  }
  const whenIdle = () => (busy === 0 ? Promise.resolve() : new Promise<void>(resolve => idleWaiters.push(resolve)))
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
      if (!paused(game) && !finished(game)) await settle(code, game)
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
      if (missing.length === 2) return cancelUntilSaved(code, game, 'both-absent')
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
   * The one way a state goes out after a change was applied in memory. A failed publication never undoes or
   * hides the change: it is retried through the room's queue with growing waits (always sending the latest state)
   * until it succeeds or the match is gone, and `then` runs once, after the publication that succeeded.
   */
  const publishState = async (
    code: string,
    game: Game,
    hook?: (attempt: number) => Promise<void>,
    then?: () => void | Promise<void>,
    attempt = 0,
    /** Whether a failed publication is still worth retrying; a cancelled match's game is gone but its view is not. */
    keepGoing: () => boolean = () => isCurrent(code, game),
  ): Promise<void> => {
    try {
      await hook?.(attempt)
      await publish(code)
    } catch (error) {
      log('error', 'match state not published', { err: sanitizeError(error), matchId: game.matchId, attempt })
      retryLater(() => registry.enqueue(code, async () => (keepGoing() ? publishState(code, game, hook, then, attempt + 1, keepGoing) : undefined)), Math.min(30_000, 1_000 * 2 ** attempt))
      return
    }
    await then?.()
  }
  const settle = (code: string, game: Game) => publishState(code, game, hooks?.beforeStatePublish)

  /**
   * The result is saved: publish the final state, then tell both players (never before). If the publication fails
   * the committed result is kept and the publication retried through the room's queue with growing waits; the
   * `match:finished` notice and the retention timer happen once, after the publication succeeded.
   */
  const announce = async (code: string, game: Game, durationMs: number) => {
    game.saving = false
    game.summary = { durationMs, totalMoves: totalMoves(game.state) }
    // Ids only (ADR-0018): never an invitation code, a URL or a cookie.
    log('info', 'match.finished', { matchId: game.matchId, result: game.state.result?.kind })
    if (game.forfeitCause) log('info', 'match.forfeit', { matchId: game.matchId, cause: game.forfeitCause })
    await publishState(code, game, hooks?.beforeAnnounce, () => {
      const payload = matchFinishedSchema.parse({ matchId: game.matchId, result: game.state.result, totalMoves: game.summary!.totalMoves, durationMs })
      for (const occupant of registry.occupants(code)) occupant.socket.emit('match:finished', payload)
      after(code, game, 'retention', FINISHED_ROOM_RETENTION_MS, async () => {
        // An open offer keeps the game until it ends (and is published); then it goes.
        if (game.rematch.view.state === 'offered') game.retentionDue = true
        else await dropGame(code, game)
      })
    })
  }

  /**
   * Cancels the match without a result: after three failed saves (`persistence-failure`) or when both players are
   * gone (`both-absent`). The game stays known and closed (nothing accepted, nothing published) until the database
   * confirms the cancellation, retried through the room's queue with growing waits. If the cancellation changes
   * nothing because the result was in fact committed (its answers were lost), that result is announced instead.
   */
  const cancelUntilSaved = async (code: string, game: Game, reason: 'both-absent' | 'persistence-failure' | 'server-update', attempt = 0): Promise<void> => {
    game.saving = true
    for (const name of ['mismatch', 'grace', 'warn', 'forfeit'] as const) clearTimer(game, name)
    let committed: { durationMs: number } | null = null
    let changed = false
    try {
      await hooks?.beforeCancel?.(attempt)
      changed = await admission.cancelPlaying(game.matchId, instanceId, reason)
      if (!changed) committed = await admission.committedResult(game.matchId)
    } catch (error) {
      log('error', 'match cancellation not saved', { err: sanitizeError(error), matchId: game.matchId, attempt })
      retryLater(() => registry.enqueue(code, async () => (isCurrent(code, game) ? cancelUntilSaved(code, game, reason, attempt + 1) : undefined)), Math.min(30_000, 1_000 * 2 ** attempt))
      return
    }
    if (committed && finished(game)) return announce(code, game, committed.durationMs)
    // Only the one that changed the row says why: when the sweep (or anybody else) got there first, it already logged
    // its own cause, and the view published below reads the real state and reason from the database.
    if (changed) log('info', 'match.cancelled', { matchId: game.matchId, reason })
    games.delete(code)
    await publishState(code, game, hooks?.beforeStatePublish, undefined, 0, () => true)
  }

  const finish = async (code: string, game: Game) => {
    game.saving = true
    for (const name of ['mismatch', 'grace', 'warn', 'forfeit'] as const) clearTimer(game, name)
    const durationMs = durationOf(game, clock())
    const outcome = await persist(game, durationMs)
    if (outcome === 'failed') {
      log('error', 'match.persistence-failed', { matchId: game.matchId })
      return cancelUntilSaved(code, game, 'persistence-failure')
    }
    if (outcome === 'gone') {
      // The match is already over in the database (swept, cancelled): show everybody how, instead of leaving them playing.
      games.delete(code)
      return publishState(code, game, hooks?.beforeStatePublish, undefined, 0, () => true)
    }
    await announce(code, game, durationMs)
  }

  /** `loser` forfeits (leaving, a grace that ran out, inactivity): the reducer decides the result. */
  const end = async (code: string, game: Game, loser: Seat, cause: ForfeitCause) => {
    game.state = versusReducer(game.state, { type: 'forfeit', seat: loser })
    game.forfeitCause = cause
    await finish(code, game)
  }

  // --- the public surface -------------------------------------------------------------------

  /**
   * Starts the match, only when both seats have a live connection on this process (being seated is not enough)
   * and the two clients share enough faces. `claimStart` is the one door: the database decides the owner.
   */
  const maybeStart = async (code: string, snapshot: RoomSnapshot, attempt = 0): Promise<boolean> => {
    if (games.has(code) || snapshot.status !== 'waiting' || hooks?.noStart || draining) return false
    const live = registry.occupants(code)
    if (live.length !== 2 || live.some(occupant => !occupant.socket.connected)) return false
    const faces = commonFaces(live.map(occupant => occupant.socket.data.cardFaceIds))
    const pairs = PAIRS_BY_DIFFICULTY[snapshot.difficulty]
    if (faces.length < pairs) return false
    const deck = createDeck(pairs, faces, random)
    const firstTurn: Seat = random() < 0.5 ? 0 : 1
    const bothLive = () => ([0, 1] as const).every(seat => registry.occupants(code).some(occupant => occupant.seat === seat && occupant.socket.connected))
    try {
      await hooks?.beforeClaim?.()
      const claim = await admission.claimStart(snapshot.matchId, instanceId, bothLive)
      await hooks?.afterStartCommit?.()
      if (!claim.ok) {
        log('info', 'match.start-refused', { matchId: snapshot.matchId, reason: claim.error })
        return false
      }
    } catch (error) {
      // The answer may have been lost after the commit: the database says whether this process started the match.
      log('error', 'match start answer lost', { err: sanitizeError(error), matchId: snapshot.matchId })
      const confirmed = await confirmStart(code, snapshot, deck, firstTurn, 0)
      if (confirmed === 'not-started') {
        // The claim did not commit: try again while the match is waiting and both players are still here. A
        // refusal that is an answer (not-ready, not-owner, quota) is not an error and ends the retries.
        retryLater(() => registry.enqueue(code, async () => void (games.has(code) ? undefined : await maybeStart(code, snapshot, attempt + 1))), Math.min(30_000, 1_000 * 2 ** attempt))
      }
      return confirmed === 'started'
    }
    await begin(code, snapshot, deck, firstTurn)
    return true
  }

  /**
   * A start whose answer was lost: if the match is `playing` and this process owns it, the start was ours, so the
   * game is created from the deck and first turn still in memory (otherwise nothing would ever end the match).
   * If the database cannot be asked, the question is retried through the room's queue with growing waits.
   */
  const confirmStart = async (code: string, snapshot: RoomSnapshot, deck: GameCard[], firstTurn: Seat, attempt: number): Promise<'started' | 'not-started' | 'unknown'> => {
    try {
      await hooks?.beforeConfirmStart?.()
      if (!(await admission.startedBy(snapshot.matchId, instanceId))) return 'not-started'
      if (!games.has(code)) await begin(code, snapshot, deck, firstTurn)
      return 'started'
    } catch (error) {
      log('error', 'match start not confirmed', { err: sanitizeError(error), matchId: snapshot.matchId, attempt })
      retryLater(
        () =>
          registry.enqueue(code, async () => {
            if (games.has(code)) return
            // Confirmed at last that the claim never committed: the start itself is tried again.
            if ((await confirmStart(code, snapshot, deck, firstTurn, attempt + 1)) === 'not-started') await maybeStart(code, snapshot, attempt + 1)
          }),
        Math.min(30_000, 1_000 * 2 ** attempt),
      )
      return 'unknown'
    }
  }

  const begin = async (code: string, snapshot: RoomSnapshot, deck: GameCard[], firstTurn: Seat) => {
    // A disconnect after start: one that happened in the last moments between the claim's check and its commit
    // still starts the match, but already paused with the grace running, never playable.
    const at = clock()
    const liveSeats = registry.occupants(code).filter(occupant => occupant.socket.connected).map(occupant => occupant.seat)
    const game: Game = {
      matchId: snapshot.matchId,
      state: createVersusGame(deck, firstTurn),
      firstFlipAt: null,
      pausedAt: liveSeats.length < 2 ? at : null,
      pausedMs: 0,
      absentSince: [liveSeats.includes(0) ? null : at, liveSeats.includes(1) ? null : at],
      idleSince: at,
      forfeitCause: null,
      saving: false,
      summary: null,
      rematch: { view: { state: 'none' } },
      retentionDue: false,
      timers: {},
    }
    games.set(code, game)
    // A start that got through while shutting down (a delayed confirmation, a retry) is cancelled at once.
    if (draining) return cancelUntilSaved(code, game, 'server-update')
    if (liveSeats.length < 2) rearmGrace(code, game)
    else armIdle(code, game)
    log('info', 'match.started', { matchId: snapshot.matchId })
    await settle(code, game)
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
        // Covered while paused: the count of the new turn starts when the pause ends, not at this moment (the
        // resume adds the whole pause to `idleSince`).
        game.idleSince = game.pausedAt ?? clock()
        armIdle(code, game)
        await settle(code, game)
      })
    }
    if (finished(game)) await finish(code, game)
    else {
      armIdle(code, game)
      await settle(code, game)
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
    await settle(code, game)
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
    await settle(code, game)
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
    const offer = game.rematch.view.state === 'offered' && game.rematch.expiresAt !== undefined ? at(game.rematch.expiresAt) : undefined
    const phase = finished(game) ? 'finished' : paused(game) ? 'paused' : game.state.status === 'resolving' ? 'resolving' : 'playing'
    return {
      state: game.state,
      phase,
      deadlines:
        phase === 'finished'
          ? offer
            ? { rematchExpiresAt: offer }
            : {}
          : firstAbsent !== null
            ? { absentSeat: firstAbsent, graceEndsAt: at((game.absentSince[firstAbsent] ?? 0) + DISCONNECT_GRACE_MS) }
            : { inactivityWarningAt: at(game.idleSince + INACTIVITY_WARNING_MS), inactivityForfeitAt: at(game.idleSince + INACTIVITY_FORFEIT_MS) },
      summary: game.summary,
      forfeitCause: game.forfeitCause,
      rematch: game.rematch.view,
    }
  }

  // --- the rematch (ADR-0011, section 7) --------------------------------------------------------

  /** The finished match of the room whose result was announced, if the two players are both here to rematch. */
  const rematchable = (code: string) => {
    const game = games.get(code)
    const bothHere = ([0, 1] as const).every(seat => registry.occupants(code).some(occupant => occupant.seat === seat && occupant.socket.connected))
    return game && finished(game) && !game.saving && game.summary && bothHere ? game : undefined
  }
  /** The offer is past its deadline on the monotonic clock, whether or not its timer has run. */
  const offerLapsed = (game: Game) => game.rematch.view.state === 'offered' && game.rematch.expiresAt !== undefined && clock() >= game.rematch.expiresAt
  /** An offer ends (expired, refused, cancelled, accepted): the new state is published, then a game past its retention is dropped. */
  /**
   * The game of a finished match goes, and everybody still in the room is told what the rebuilt view says: the
   * rematch is unavailable (or accepted, if a successor exists), never an invitation that can no longer work.
   * Published through the retrying path, which keeps going although the game is already gone.
   */
  const dropGame = async (code: string, game: Game) => {
    if (games.get(code) === game) games.delete(code)
    await publishState(code, game, hooks?.beforeStatePublish, undefined, 0, () => true)
  }
  const endOffer = async (code: string, game: Game, next: Game['rematch'], dropWhenDue = true) => {
    clearTimer(game, 'rematch')
    game.rematch = next
    // Dropped only once the end of the offer was really published (the retries included), and only if this very
    // end is still the current state: a newer offer made meanwhile keeps the game.
    await publishState(code, game, hooks?.beforeStatePublish, async () => {
      if (dropWhenDue && game.retentionDue && game.rematch === next) await dropGame(code, game)
    })
  }
  const expireOffer = (code: string, game: Game, dropWhenDue = true) => endOffer(code, game, { view: { state: 'expired' } }, dropWhenDue)
  const toSeat = (code: string, seat: Seat) => registry.occupants(code).find(occupant => occupant.seat === seat)?.socket

  /** Creates the successor (once), tells both players, and answers with it. A repeat returns the same match. */
  const acceptRematch = async (code: string, game: Game): Promise<RematchAck> => {
    const made = await admission.createRematch({ matchId: game.matchId, instanceId, stillValid: () => rematchable(code) === game && game.rematch.view.state === 'offered' && !offerLapsed(game), ...(hooks?.afterRematchValidation && { afterCheck: hooks.afterRematchValidation }) })
    if (!made.ok) return made.error === 'gone' ? { ok: false, error: 'not-available' } : made
    const occupants = registry.occupants(code)
    await endOffer(code, game, { view: { state: 'accepted', next: { matchId: made.matchId, code: made.code } }, ...(game.rematch.offerId && { offerId: game.rematch.offerId }) })
    if (made.created) {
      for (const occupant of occupants) occupant.socket.emit('rematch:started', { matchId: game.matchId, nextMatchId: made.matchId, code: made.code })
    }
    return { ok: true, next: { matchId: made.matchId, code: made.code } }
  }

  const requestRematch = async (code: string, seat: Seat): Promise<RematchAck> => {
    const game = rematchable(code)
    if (!game) return { ok: false, error: 'not-available' }
    // A late timer must not let a lapsed offer be accepted. The game is kept for the new offer this request makes.
    if (offerLapsed(game)) await expireOffer(code, game, false)
    const view = game.rematch.view
    if (view.state === 'accepted') return { ok: true, next: view.next }
    if (view.state === 'offered') return view.offeredBy === seat ? { ok: true, next: null } : acceptRematch(code, game) // crossed: it accepts itself
    const offerId = randomUUID()
    game.rematch = { view: { state: 'offered', offeredBy: seat, offerId }, offerId, expiresAt: clock() + REMATCH_OFFER_TTL_MS }
    after(code, game, 'rematch', REMATCH_OFFER_TTL_MS, async () => {
      if (game.rematch.offerId !== offerId || game.rematch.view.state !== 'offered') return
      await expireOffer(code, game)
    })
    await settle(code, game)
    toSeat(code, seat === 0 ? 1 : 0)?.emit('rematch:offered', {
      matchId: game.matchId,
      offerId,
      offeredBy: seat,
      expiresAt: new Date(wall() + REMATCH_OFFER_TTL_MS).toISOString(),
    })
    return { ok: true, next: null }
  }

  const respondRematch = async (code: string, seat: Seat, offerId: string, accept: boolean): Promise<RematchAck> => {
    const game = rematchable(code)
    if (!game) return { ok: false, error: 'not-available' }
    if (offerLapsed(game)) await expireOffer(code, game)
    const view = game.rematch.view
    if (view.state === 'accepted') return game.rematch.offerId === offerId ? { ok: true, next: view.next } : { ok: false, error: 'stale-offer' }
    if (view.state !== 'offered' || view.offerId !== offerId) return { ok: false, error: 'stale-offer' }
    if (view.offeredBy === seat) return { ok: false, error: 'invalid' }
    if (accept) return acceptRematch(code, game)
    await endOffer(code, game, { view: { state: 'rejected' } })
    return { ok: true, next: null }
  }

  /** A player left or lost the connection: an open offer is cancelled. True if there was one (and it was published). */
  const cancelRematch = async (code: string): Promise<boolean> => {
    const game = games.get(code)
    if (!game || !finished(game) || game.rematch.view.state !== 'offered') return false
    await endOffer(code, game, { view: { state: 'cancelled' } })
    return true
  }

  /**
   * SIGTERM (rule 29): cancels every match in progress this process owns, telling the players before the sockets
   * close. Each room is handled in its own queue, after whatever it was doing (a start whose claim is in flight, a
   * result being saved), and the retries of failed cancellations and publications are waited for.
   */
  const cancelAll = async (reason: 'server-update') => {
    const pass = () => Promise.all(
      [...new Set([...registry.codes(), ...games.keys()])].map(code =>
        registry
          .enqueue(code, async () => {
            const game = games.get(code)
            if (game && !finished(game) && !game.saving) await cancelUntilSaved(code, game, reason)
          })
          .catch((error: unknown) => log('error', 'match not cancelled on shutdown', { err: sanitizeError(error) })),
      ),
    )
    await pass()
    await whenIdle()
    // Whatever the retries brought in meanwhile (a start confirmed late) is looked at once more.
    await pass()
  }

  /** Another process, or the sweep, cancelled a match this one still plays: forget it and tell the players. */
  const reconcileOwned = async () => {
    for (const [code, game] of [...games]) {
      if (finished(game) || game.saving) continue
      void registry
        .enqueue(code, async () => {
          if (!isCurrent(code, game) || finished(game) || game.saving) return
          if ((await admission.snapshot(code))?.status !== 'cancelled') return
          for (const name of ['mismatch', 'grace', 'warn', 'forfeit'] as const) clearTimer(game, name)
          games.delete(code)
          await publishState(code, game, hooks?.beforeStatePublish, undefined, 0, () => true)
        })
        .catch((error: unknown) => log('error', 'match not reconciled', { err: sanitizeError(error) }))
    }
  }

  return {
    requestRematch,
    respondRematch,
    cancelRematch,
    cancelAll,
    reconcileOwned,
    setDraining: () => void (draining = true),
    /** Matches in progress (not finished) this process owns: what its heartbeat has to keep alive. */
    activeCount: () => [...games.values()].filter(game => !finished(game)).length,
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
