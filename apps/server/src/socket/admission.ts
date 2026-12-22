import { CANCEL_REASONS, INVITE_TTL_MS, LIMITS, OWNER_LOST_AFTER_MS, ROOM_LEASE_MS, type CancelReason, type Difficulty, type ForfeitCause, type VersusResult } from '@memory-game/game'
import { and, asc, eq, sql } from 'drizzle-orm'
import { touchUserActivity } from '../auth/activity'
import type { Database } from '../db/client'
import { matchPlayers, matches, serverInstances, user } from '../db/schema'
import { sweepOwnerLostIn } from '../cleanup/ownerSweep'
import { generateInviteCode } from '../matches/code'
import { authorize, clock, lockMatch, type Tx } from '../matches/repository'

// Room admission and the start claim (phase 5, PR 5). Lock order (cleanup/deleteGuest.ts): the caller's
// `session` row, then the `user` row (touchUserActivity), then `matches`, then `match_players`. `authorize` does
// the first two, so a join is rejected when the session was revoked after the handshake (ADR-0019).
//
// OWNERSHIP of waiting rooms (PR 5b). A waiting match is served by one process at a time: the one in
// `matches.owner_instance` while `lease_expires_at` is in the future. `admit` acquires or renews the lease under
// the match row lock; another process may only take it over once it expired or was released (an emptied room, or
// shutdown). The heartbeat renews it, every publication is fenced on it (`publishable`) and `claimStart` needs it,
// so a process that lost the lease can neither publish nor start a game, whatever its memory still believes.

type Db = Database['db']

export type MatchStatus = 'waiting' | 'playing' | 'finished' | 'expired' | 'cancelled'

/** What a room needs to render a view of a match; never holds a deck or a hidden face. */
export interface RoomSnapshot {
  matchId: string
  code: string
  difficulty: Difficulty
  status: MatchStatus
  expiresAt: Date
  cancelReason: CancelReason | null
  /** A rematch successor belongs to its two players: nobody else is ever seated, and giving up cancels it. */
  isRematch: boolean
  /** The successor of this match, once a rematch was accepted. */
  successor: { matchId: string; code: string } | null
  /** Saved result of a finished match: what a view needs once the room forgot the game. */
  saved: { reason: 'completed' | 'forfeit'; forfeitCause: ForfeitCause | null; totalMoves: number; durationMs: number } | null
  players: { seat: 0 | 1; userId: string | null; nickname: string; isGuest: boolean; moves: number; pairs: number; outcome: 'win' | 'loss' | 'draw' | null }[]
}

export type AdmitFailure =
  | { ok: false; error: 'unauthorized' }
  /** A live lease belongs to another process: the caller answers `moved` and seats nobody. */
  | { ok: false; error: 'not-owner'; retryAfterSeconds: number; /** A match in progress whose owner is already past the 2 minutes: the caller sweeps and asks again. */ ownerGone?: true }
  | { ok: false; error: 'not-found' | 'expired' | 'cancelled' | 'full' }
  | { ok: false; error: 'quota-exceeded'; limit: { kind: 'active-matches'; max: number } }
/** `leaseMs`: what is left of the lease just taken or renewed (0 when the match is not waiting). */
export type Admission = { ok: true; seat: 0 | 1; snapshot: RoomSnapshot; leaseMs: number } | AdmitFailure
export type Published = { kind: 'ok'; snapshot: RoomSnapshot; version: number } | { kind: 'fenced' } | { kind: 'missing' }
export type StartClaim =
  | { ok: true }
  | { ok: false; error: 'not-waiting' | 'not-ready' | 'not-owner' }
  | { ok: false; error: 'quota-exceeded'; limit: { kind: 'active-matches'; max: number } }

/** How long a lease lasts without a heartbeat (`ROOM_LEASE_MS`). */
const LEASE = sql.raw(`${ROOM_LEASE_MS} * interval '1 millisecond'`)
/** Milliseconds left on a lease, read from the database clock. */
const LEASE_LEFT_MS = sql.raw(`(extract(epoch from (lease_expires_at - clock_timestamp())) * 1000)::float8`)

const stateFailure = (status: MatchStatus): AdmitFailure => ({
  ok: false,
  error: status === 'expired' ? 'expired' : status === 'cancelled' ? 'cancelled' : 'full',
})

const loadSnapshot = async (executor: Pick<Db, 'select'>, where: ReturnType<typeof eq>): Promise<RoomSnapshot | undefined> => {
  const [match] = await executor
    .select({ id: matches.id, code: matches.code, difficulty: matches.difficulty, status: matches.status, expiresAt: matches.expiresAt, cancelReason: matches.cancelReason, endReason: matches.endReason, forfeitCause: matches.forfeitCause, totalMoves: matches.totalMoves, durationMs: matches.durationMs, rematchOf: matches.rematchOf })
    .from(matches)
    .where(and(where, eq(matches.mode, 'versus')))
  if (!match?.code || !match.expiresAt) return undefined
  const players = await executor
    .select({ seat: matchPlayers.seat, userId: matchPlayers.userId, nickname: user.nickname, isAnonymous: user.isAnonymous, moves: matchPlayers.moves, pairs: matchPlayers.pairs, outcome: matchPlayers.outcome })
    .from(matchPlayers)
    .leftJoin(user, eq(user.id, matchPlayers.userId))
    .where(eq(matchPlayers.matchId, match.id))
    .orderBy(asc(matchPlayers.seat))
  const [next] = match.status === 'finished' ? await executor.select({ id: matches.id, code: matches.code }).from(matches).where(eq(matches.rematchOf, match.id)) : []
  return {
    matchId: match.id,
    code: match.code,
    difficulty: match.difficulty,
    status: match.status,
    expiresAt: match.expiresAt,
    cancelReason: CANCEL_REASONS.find(reason => reason === match.cancelReason) ?? null,
    isRematch: match.rematchOf !== null,
    successor: next?.code ? { matchId: next.id, code: next.code } : null,
    saved:
      match.status === 'finished' && match.endReason
        ? { reason: match.endReason, forfeitCause: match.forfeitCause, totalMoves: match.totalMoves ?? 0, durationMs: match.durationMs ?? 0 }
        : null,
    players: players.map(player => ({
      seat: player.seat === 1 ? 1 : 0,
      userId: player.userId,
      nickname: player.nickname ?? '',
      isGuest: player.isAnonymous ?? false,
      moves: player.moves,
      pairs: player.pairs,
      outcome: player.outcome,
    })),
  }
}

/** Active matches of the identity: playing, or holding the challenger seat of an open challenge. `except` is left out. */
const activeMatchesOf = async (tx: Tx, userId: string, except?: string) => {
  const { rows } = await tx.execute<{ n: string }>(
    sql`select count(*) as n from match_players p join matches m on m.id = p.match_id
        where p.user_id = ${userId} and (${except ?? null}::uuid is null or m.id <> ${except ?? null}::uuid)
          and (m.status = 'playing' or (m.status = 'waiting' and m.expires_at > ${await clock(tx)} and (p.seat = 1 or m.rematch_of is not null)))`,
  )
  return Number(rows[0]?.n ?? 0)
}
const ACTIVE_QUOTA = { ok: false, error: 'quota-exceeded', limit: { kind: 'active-matches', max: LIMITS.activeMatches } } as const

/** Owner and remaining lease (ms, negative or 0 when over) of a match, under the caller's row lock. */
const leaseOf = async (tx: Tx, matchId: string) => {
  const { rows } = await tx.execute<{ owner: string | null; left: number | null }>(
    sql`select owner_instance as owner, ${LEASE_LEFT_MS} as left from matches where id = ${matchId}`,
  )
  return { owner: rows[0]?.owner ?? null, leftMs: Number(rows[0]?.left ?? 0) }
}

/**
 * Makes this instance's registration and heartbeat fresh, inside the transaction that is about to write
 * `owner_instance`: the row exists (the cleanup may have purged an idle instance) and an instance that sat idle for
 * minutes cannot be judged dead by the sweep the moment it takes a room or starts a match. It comes right after
 * the caller's session and user rows and before the match rows, which is also the order the sweep locks in
 * (instance row, then matches), so the two cannot deadlock.
 */
const touchInstance = (tx: Tx, instanceId: string) =>
  tx.execute(
    sql`insert into server_instances (id, heartbeat_at) values (${instanceId}, clock_timestamp())
        on conflict (id) do update set heartbeat_at = clock_timestamp()`,
  )

class StaleRematch extends Error {}

export const createAdmissionRepository = ({ db }: { db: Db }) => {
  /** Read-only view of a match by code (leave and presence refreshes). */
  const snapshot = (code: string) => loadSnapshot(db, eq(matches.code, code))

  /**
   * Seats the identity: the creator keeps seat 0, the first other identity reserves seat 1, anyone else is `full`.
   * Asking again from a seat already held is a success. A reservation counts as the identity's one active match.
   */
  const admit = ({ userId, sessionId, code, instanceId }: { userId: string; sessionId: string; code: string; instanceId: string }): Promise<Admission> =>
    db.transaction(async (tx: Tx) => {
      if (!(await authorize(tx, userId, sessionId))) return { ok: false, error: 'unauthorized' } as const
      await touchInstance(tx, instanceId)
      const match = await lockMatch(tx, code)
      if (!match) return { ok: false, error: 'not-found' } as const
      let current = (await loadSnapshot(tx, eq(matches.id, match.id)))!
      const mine = current.players.find(player => player.userId === userId)
      // A participant who comes back to a match that is over sees how it ended (read-only); anyone else is refused.
      if (match.status === 'expired' || match.status === 'cancelled') {
        return mine ? ({ ok: true, seat: mine.seat, snapshot: current, leaseMs: 0 } as const) : stateFailure(match.status)
      }

      // Another process may hold a live lease: say so before anything is written. The lease itself is taken
      // only once the admission succeeded, so a failed one commits nothing.
      if (match.status === 'waiting') {
        const held = await leaseOf(tx, match.id)
        if (held.owner !== null && held.owner !== instanceId && held.leftMs > 0) {
          return { ok: false, error: 'not-owner', retryAfterSeconds: Math.max(1, Math.ceil(held.leftMs / 1000)) } as const
        }
      }
      // A match in progress lives in memory on the process that started it: nobody else can serve it. If its
      // owner is already past the 2 minutes the caller sweeps (outside this transaction, in the sweep's lock
      // order) and asks again; otherwise it is told how long until the owner can be swept.
      if (mine && match.status === 'playing') {
        const held = await leaseOf(tx, match.id)
        if (held.owner !== instanceId) {
          const { rows } = await tx.execute<{ stale_in: number | null }>(
            sql`select (extract(epoch from (heartbeat_at + ${sql.raw(`${OWNER_LOST_AFTER_MS} * interval '1 millisecond'`)} - clock_timestamp())) * 1000)::float8 as stale_in
                from server_instances where id = ${held.owner}`,
          )
          const staleInMs = held.owner === null || rows.length === 0 ? 0 : Number(rows[0]?.stale_in ?? 0)
          return staleInMs <= 0
            ? ({ ok: false, error: 'not-owner', retryAfterSeconds: 1, ownerGone: true } as const)
            : ({ ok: false, error: 'not-owner', retryAfterSeconds: Math.ceil(staleInMs / 1000) + 1 } as const)
        }
      }
      const acquire = async () => {
        if (match.status !== 'waiting') return 0
        const { rows } = await tx.execute<{ ms: number }>(
          sql`update matches set owner_instance = ${instanceId}, lease_expires_at = clock_timestamp() + ${LEASE}
              where id = ${match.id} returning ${LEASE_LEFT_MS} as ms`,
        )
        return Number(rows[0]?.ms ?? 0)
      }

      if (mine) return { ok: true, seat: mine.seat, snapshot: current, leaseMs: await acquire() } as const
      // A rematch successor is exclusive to its two players, whether or not a seat is free.
      if (match.status !== 'waiting' || current.isRematch || current.players.some(player => player.seat === 1)) return stateFailure(match.status)

      // The user row lock taken by `authorize` serializes this identity's own writes, so the count cannot race.
      if ((await activeMatchesOf(tx, userId)) >= LIMITS.activeMatches) return ACTIVE_QUOTA
      await tx.insert(matchPlayers).values({ matchId: match.id, seat: 1, userId })
      current = (await loadSnapshot(tx, eq(matches.id, match.id)))!
      return { ok: true, seat: 1, snapshot: current, leaseMs: await acquire() } as const
    })

  /**
   * The start claim, the seam PR 6 builds the game on: the one write that makes `instanceId` the owner of a
   * match. Two processes can race (a deploy overlap), so the database decides: it takes the lock order above
   * (both users sorted by id, then the match) and flips `waiting` to `playing` only while the match is still
   * waiting, unexpired and seated twice. The loser gets `not-waiting` and must not start a game.
   * PR 6 extends this transaction with the deck, the turn and the nickname snapshots.
   */
  const claimStart = (matchId: string, instanceId: string, stillPresent: () => boolean = () => true): Promise<StartClaim> =>
    db.transaction(async (tx: Tx) => {
      const peek = await tx.select({ userId: matchPlayers.userId }).from(matchPlayers).where(eq(matchPlayers.matchId, matchId))
      const ids = peek.flatMap(row => (row.userId ? [row.userId] : [])).sort()
      for (const id of ids) if (!(await touchUserActivity(tx, id))) return { ok: false, error: 'not-ready' } as const
      await touchInstance(tx, instanceId)

      const [match] = await tx
        .select({ status: matches.status, expiresAt: matches.expiresAt, owner: matches.ownerInstance, lease: matches.leaseExpiresAt })
        .from(matches)
        .where(eq(matches.id, matchId))
        .for('update')
      if (!match || match.status !== 'waiting' || !match.expiresAt || match.expiresAt <= (await clock(tx))) {
        return { ok: false, error: 'not-waiting' } as const
      }
      const seated = await tx.select({ userId: matchPlayers.userId }).from(matchPlayers).where(eq(matchPlayers.matchId, matchId)).for('update')
      if (seated.length !== 2 || seated.some(row => row.userId === null) || seated.some(row => !ids.includes(row.userId!))) {
        return { ok: false, error: 'not-ready' } as const
      }
      // Only the process serving the room may start it, and only while its lease is alive.
      if (match.owner !== instanceId || !match.lease || match.lease <= (await clock(tx))) return { ok: false, error: 'not-owner' } as const
      // Both identities are locked, so neither can gain an active match while this one is counted.
      for (const id of ids) if ((await activeMatchesOf(tx, id, matchId)) >= LIMITS.activeMatches) return ACTIVE_QUOTA
      // Judged by the caller on its live connections, as late as possible: a player who went away while this waited
      // for the locks must not get a match (the room stays waiting, no game, no grace). A disconnect after this
      // point, before the commit, is the one window left; the caller then starts the game already paused.
      if (!stillPresent()) return { ok: false, error: 'not-ready' } as const
      await tx.update(matches).set({ status: 'playing', ownerInstance: instanceId, leaseExpiresAt: null, startedAt: await clock(tx) }).where(eq(matches.id, matchId))
      // The nickname each player had when the match started (ADR-0011, section 9).
      await tx.execute(sql`update match_players p set nickname = u.nickname from "user" u where p.match_id = ${matchId} and u.id = p.user_id`)
      return { ok: true } as const
    })

  /**
   * The state to publish and its version, from ONE transaction: the version bump takes the match row lock, and the
   * snapshot is read under it. Every state change locks that row, so version order is commit order of the state a
   * version describes: a snapshot built early can never carry a higher version than a newer one. Clients discard
   * lower versions, so a late emission of an older state is harmless.
   */
  const publishable = (code: string, instanceId: string): Promise<Published> =>
    db.transaction(async (tx: Tx) => {
      // Fenced on ownership in the same statement as the bump: a process that lost the lease changes nothing.
      const [row] = await tx
        .update(matches)
        .set({ stateVersion: sql`${matches.stateVersion} + 1` })
        .where(
          and(
            eq(matches.code, code),
            eq(matches.mode, 'versus'),
            // A finished, cancelled or expired match has nothing left to protect: any process may show it. Waiting and
            // playing matches stay fenced on their owner (and, waiting, on a live lease).
            sql`(${matches.status} in ('finished', 'cancelled', 'expired')
                 or (${matches.ownerInstance} = ${instanceId} and (${matches.status} <> 'waiting' or ${matches.leaseExpiresAt} > clock_timestamp()))
                 or (${matches.ownerInstance} is null and ${matches.status} <> 'waiting'))`,
          ),
        )
        .returning({ id: matches.id, version: matches.stateVersion })
      if (!row) {
        const [exists] = await tx.select({ id: matches.id }).from(matches).where(eq(matches.code, code))
        return exists ? { kind: 'fenced' } : { kind: 'missing' }
      }
      const snapshot = await loadSnapshot(tx, eq(matches.id, row.id))
      return snapshot ? { kind: 'ok', snapshot, version: row.version } : { kind: 'missing' }
    })

  /**
   * Saves the result of the match this process owns. Idempotent: `where status = 'playing'`, and a match that is
   * already finished counts as saved, so a retry after a lost answer is harmless. Lock order: the players' user
   * rows (sorted by id, bumping their activity), then the match, then its players. `gone` means the match is
   * no longer ours to finish (cancelled, or owned by another process).
   */
  const finishMatch = (input: {
    matchId: string
    instanceId: string
    result: VersusResult
    forfeitCause: ForfeitCause | null
    players: [{ moves: number; pairs: number }, { moves: number; pairs: number }]
    totalMoves: number
    durationMs: number
  }): Promise<{ ok: true } | { ok: false; error: 'gone' }> =>
    db.transaction(async (tx: Tx) => {
      const seated = await tx.select({ userId: matchPlayers.userId }).from(matchPlayers).where(eq(matchPlayers.matchId, input.matchId))
      for (const id of seated.flatMap(row => (row.userId ? [row.userId] : [])).sort()) await touchUserActivity(tx, id)
      const [match] = await tx.select({ status: matches.status, owner: matches.ownerInstance }).from(matches).where(eq(matches.id, input.matchId)).for('update')
      if (!match) return { ok: false, error: 'gone' } as const
      if (match.status === 'finished') return { ok: true } as const
      if (match.status !== 'playing' || match.owner !== input.instanceId) return { ok: false, error: 'gone' } as const
      await tx
        .update(matches)
        .set({
          status: 'finished',
          endReason: input.result.kind === 'win' ? input.result.reason : 'completed',
          forfeitCause: input.forfeitCause,
          finishedAt: await clock(tx),
          totalMoves: input.totalMoves,
          durationMs: input.durationMs,
        })
        .where(eq(matches.id, input.matchId))
      for (const seat of [0, 1] as const) {
        const outcome = input.result.kind === 'draw' ? 'draw' : input.result.winner === seat ? 'win' : 'loss'
        await tx
          .update(matchPlayers)
          .set({ moves: input.players[seat].moves, pairs: input.players[seat].pairs, outcome })
          .where(and(eq(matchPlayers.matchId, input.matchId), eq(matchPlayers.seat, seat)))
      }
      return { ok: true } as const
    })

  /** True when the match is in progress and this process owns it: the start that was committed was ours. */
  const startedBy = async (matchId: string, instanceId: string) => {
    const [row] = await db.select({ status: matches.status, owner: matches.ownerInstance }).from(matches).where(eq(matches.id, matchId))
    return row?.status === 'playing' && row.owner === instanceId
  }

  /**
   * The successor of a finished match (ADR-0011, section 7): same difficulty, the same two identities in the same
   * seats, already reserved, owned by this process with a lease so it starts as any match once both are connected.
   * Idempotent: `matches.rematch_of` is unique and the previous match's row lock serializes the creation, so a
   * second call returns the first successor (`created: false`). Lock order: the two users (sorted), the instance,
   * the previous match, then the new rows. Both identities must be free of another match in progress or reserved.
   */
  const createRematch = ({ matchId, instanceId, stillValid = () => true, afterCheck, generateCode = generateInviteCode }: { matchId: string; instanceId: string; /** Judged on the live room inside the transaction: before the insert and again as the last step before the commit. */ stillValid?: () => boolean; /** Test seam: runs after the first check. */ afterCheck?: () => Promise<void>; generateCode?: () => string }): Promise<
    | { ok: true; matchId: string; code: string; created: boolean }
    | { ok: false; error: 'gone' }
    | { ok: false; error: 'quota-exceeded'; limit: { kind: 'active-matches'; max: number } }
  > =>
    db.transaction(async (tx: Tx) => {
      const seated = await tx.select({ seat: matchPlayers.seat, userId: matchPlayers.userId }).from(matchPlayers).where(eq(matchPlayers.matchId, matchId))
      const users = [0, 1].map(seat => seated.find(row => row.seat === seat)?.userId ?? null)
      if (users.some(id => id === null)) return { ok: false, error: 'gone' } as const
      for (const id of (users as string[]).slice().sort()) if (!(await touchUserActivity(tx, id))) return { ok: false, error: 'gone' } as const
      await touchInstance(tx, instanceId)
      const [previous] = await tx.select({ id: matches.id, status: matches.status, difficulty: matches.difficulty }).from(matches).where(eq(matches.id, matchId)).for('update')
      if (!previous || previous.status !== 'finished') return { ok: false, error: 'gone' } as const
      const [existing] = await tx.select({ id: matches.id, code: matches.code }).from(matches).where(eq(matches.rematchOf, matchId))
      if (existing?.code) return { ok: true, matchId: existing.id, code: existing.code, created: false } as const
      for (const id of users as string[]) {
        if ((await activeMatchesOf(tx, id, matchId)) >= LIMITS.activeMatches) return ACTIVE_QUOTA
      }
      // The players may have gone, or the offer lapsed, while this waited for the locks: nothing is created then.
      if (!stillValid()) return { ok: false, error: 'gone' } as const
      await afterCheck?.()
      const at = await clock(tx)
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = generateCode()
        const [created] = await tx
          .insert(matches)
          .values({
            mode: 'versus',
            difficulty: previous.difficulty,
            status: 'waiting',
            code,
            createdBy: users[0]!,
            createdAt: at,
            expiresAt: new Date(at.getTime() + INVITE_TTL_MS),
            rematchOf: matchId,
            ownerInstance: instanceId,
            leaseExpiresAt: sql`clock_timestamp() + ${LEASE}`,
          })
          .onConflictDoNothing({ target: matches.code })
          .returning({ id: matches.id })
        if (!created) continue
        await tx.insert(matchPlayers).values([
          { matchId: created.id, seat: 0, userId: users[0]! },
          { matchId: created.id, seat: 1, userId: users[1]! },
        ])
        // The last word before the commit: whoever left while the inserts ran takes the whole creation back.
        if (!stillValid()) throw new StaleRematch()
        return { ok: true, matchId: created.id, code, created: true } as const
      }
      throw new Error('invitation code collision')
    }).catch(error => {
      if (error instanceof StaleRematch) return { ok: false, error: 'gone' } as const
      throw error
    })

  /** A player left the waiting successor of a rematch: it is cancelled, whichever seat they held. Fenced on a live lease. */
  const cancelWaitingRematch = async (matchId: string, instanceId: string) => {
    const { rows } = await db.execute(
      sql`update matches set status = 'cancelled', cancel_reason = 'creator-cancelled', finished_at = clock_timestamp()
          where id = ${matchId} and status = 'waiting' and rematch_of is not null
            and owner_instance = ${instanceId} and lease_expires_at > clock_timestamp() returning id`,
    )
    return rows.length > 0
  }

  /** The saved duration of a finished match, or null if it is not finished (used to reconcile after lost answers). */
  const committedResult = async (matchId: string) => {
    const [row] = await db.select({ status: matches.status, durationMs: matches.durationMs }).from(matches).where(eq(matches.id, matchId))
    return row?.status === 'finished' ? { durationMs: row.durationMs ?? 0 } : null
  }

  /** Cancels a match in progress that this process owns, without a result. False when it is no longer ours. */
  const cancelPlaying = async (matchId: string, instanceId: string, reason: 'both-absent' | 'persistence-failure' | 'server-update') => {
    const { rows } = await db.execute(
      sql`update matches set status = 'cancelled', cancel_reason = ${reason}, finished_at = clock_timestamp()
          where id = ${matchId} and status = 'playing' and owner_instance = ${instanceId} returning id`,
    )
    return rows.length > 0
  }

  /**
   * Cancels the matches in progress whose owner has not beaten for 2 minutes (ADR-0011): the process died without
   * cancelling them. One statement that re-checks `status = 'playing'` on the locked row, so two instances sweeping
   * at once cancel each match exactly once. Returns how many it cancelled.
   */
  const sweepOwnerLost = async (afterLock?: () => Promise<void>, onCancelled?: (matchIds: string[]) => void) => {
    const cancelled = await db.transaction((tx: Tx) => sweepOwnerLostIn(text => tx.execute(sql.raw(text)), afterLock))
    if (cancelled.length > 0) onCancelled?.(cancelled)
    return cancelled.length
  }

  /** Which of these sessions still exist and have not expired (the database clock decides). */
  const liveSessions = async (ids: string[]) => {
    if (ids.length === 0) return new Set<string>()
    const { rows } = await db.execute<{ id: string }>(
      sql`select id from session where expires_at > clock_timestamp() and id in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})`,
    )
    return new Set(rows.map(row => row.id))
  }

  /** This instance's heartbeat, in its own short statement: nothing about a room can delay or undo it. */
  const beat = async (instanceId: string) => {
    await db.update(serverInstances).set({ heartbeatAt: sql`clock_timestamp()` }).where(eq(serverInstances.id, instanceId))
  }

  /**
   * Renews the leases of the waiting rooms this process serves. Returns code -> ms left, for those still held. It is
   * bounded: a room whose row is locked makes the whole renewal give up after `lockTimeoutMs` (an error), and the
   * lease simply is not extended, so the fencing of ADR-0021 stops that room's publications when it runs out.
   */
  const renewLeases = async (instanceId: string, codes: string[], lockTimeoutMs = 2_000): Promise<Map<string, number>> => {
    if (codes.length === 0) return new Map()
    return db.transaction(async (tx: Tx) => {
      await tx.execute(sql.raw(`set local lock_timeout = '${Math.max(1, Math.round(lockTimeoutMs))}ms'`))
      const { rows } = await tx.execute<{ code: string; ms: number }>(
        sql`update matches set lease_expires_at = clock_timestamp() + ${LEASE}
            where owner_instance = ${instanceId} and status = 'waiting' and code in (${sql.join(codes.map(code => sql`${code}`), sql`, `)})
            returning code, ${LEASE_LEFT_MS} as ms`,
      )
      return new Map(rows.map(row => [row.code, Number(row.ms)]))
    })
  }

  /**
   * A socket's own leave of the challenger seat: like the HTTP release, but only while THIS process holds the
   * lease, checked under the match lock. A stale socket of a process that lost the room cannot free a seat the
   * new owner is serving.
   */
  const releaseSeat = ({ userId, sessionId, code, instanceId }: { userId: string; sessionId: string; code: string; instanceId: string }) =>
    db.transaction(async (tx: Tx) => {
      if (!(await authorize(tx, userId, sessionId))) return { ok: false, error: 'unauthorized' } as const
      const match = await lockMatch(tx, code)
      if (!match) return { ok: true } as const
      const held = await leaseOf(tx, match.id)
      if (match.status === 'waiting' && (held.owner !== instanceId || held.leftMs <= 0)) return { ok: false, error: 'not-owner' } as const
      if (match.status === 'waiting' && (await tx.select({ of: matches.rematchOf }).from(matches).where(eq(matches.id, match.id)))[0]?.of) {
        // Giving up a rematch ends it for both: its seats are not offered to anybody else.
        await tx.update(matches).set({ status: 'cancelled', cancelReason: 'creator-cancelled', finishedAt: sql`clock_timestamp()` }).where(eq(matches.id, match.id))
      } else if (match.status === 'waiting') {
        await tx.delete(matchPlayers).where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, userId), eq(matchPlayers.seat, 1)))
      }
      return { ok: true } as const
    })

  /** Gives the lease back (an emptied room, or shutdown with `code` omitted) so another process can serve it at once. */
  const releaseLease = async (instanceId: string, code?: string) => {
    await db.execute(
      sql`update matches set owner_instance = null, lease_expires_at = null
          where owner_instance = ${instanceId} and status = 'waiting' ${code === undefined ? sql`` : sql`and code = ${code}`}`,
    )
  }

  return { snapshot, admit, claimStart, publishable, beat, renewLeases, releaseSeat, releaseLease, finishMatch, cancelPlaying, committedResult, startedBy, createRematch, cancelWaitingRematch, sweepOwnerLost, liveSessions }
}

export type AdmissionRepository = ReturnType<typeof createAdmissionRepository>

/** Registers this process so `matches.owner_instance` can reference it. The heartbeat keeps it alive (`renew`). */
export const registerInstance = (db: Db, instanceId: string) => db.insert(serverInstances).values({ id: instanceId }).onConflictDoNothing()
