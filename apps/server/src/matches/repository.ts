import { INVITE_TTL_MS, LIMITS, type CreateMatchResponse, type Difficulty, type MatchPreview } from '@memory-game/game'
import { and, eq, sql } from 'drizzle-orm'
import { touchUserActivity } from '../auth/activity'
import type { Database } from '../db/client'
import { matchPlayers, matches } from '../db/schema'
import { CHALLENGE_CREATION_LIMIT } from '../limits/definitions'
import type { Limiter } from '../limits/limiter'
import { generateInviteCode } from './code'

// Challenge writes. Lock order (see cleanup/deleteGuest.ts): the caller's `session` row (re-checked here, so a
// sign-out or revocation that committed after the route read the identity wins, ADR-0019), then the `user` row
// through touchUserActivity, then the `matches` row, then `match_players`. The user row lock also serializes one
// identity's own writes, which is what makes the quotas safe under concurrency. Every write bumps the activity.
// A challenge expires lazily: anything past `expires_at` is treated (and marked) as expired when it is read or
// written, so the daily cleanup is not what ends it.

const MAX_CODE_ATTEMPTS = 5

/** Every attempt drew a code that already exists (about 2^-59 each: only a broken generator gets here). */
export class CodeCollisionError extends Error {
  constructor() {
    super('invitation code collision')
    this.name = 'CodeCollisionError'
  }
}

export type MatchFailure =
  | { ok: false; error: 'unauthorized' }
  | { ok: false; error: 'not-found' | 'expired' | 'cancelled' | 'full' }
export type CreateFailure =
  | Extract<MatchFailure, { error: 'unauthorized' }>
  | { ok: false; error: 'quota-exceeded'; limit: { kind: 'open-challenges' | 'active-matches'; max: number } }

type Db = Database['db']
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export interface MatchRepositoryOptions {
  db: Db
  /** `url` of a new challenge is built from it, never from the request's Host (ADR-0010). */
  webOrigin: string
  /** Counts challenge creation (10/h per identity) inside the creating transaction. Omitted by tests that skip it. */
  limiter?: Limiter | undefined
  generateCode?: () => string
}

/**
 * First step of every write: the request's session must still exist and be unexpired (row lock, so a concurrent
 * sign-out waits or has already won), then the user row is locked and bumped. False means answer 401, no change.
 */
export const authorize = async (tx: Tx, userId: string, sessionId: string) => {
  const { rows } = await tx.execute<{ expires_at: Date | string }>(
    sql`select expires_at from session where id = ${sessionId} and user_id = ${userId} for update`,
  )
  // Judged on the locked row and a fresh reading: the lock may have been a long wait (like confirmAndRenew).
  const expiresAt = rows[0]?.expires_at
  if (expiresAt === undefined || new Date(expiresAt) <= (await clock(tx))) return false
  return touchUserActivity(tx, userId)
}

/** One reading of the clock after the locks are held: `now()` is fixed at transaction start, before any wait. */
export const clock = async (tx: Tx) =>
  new Date((await tx.execute<{ at: Date | string }>(sql`select clock_timestamp() as at`)).rows[0]!.at)

/** Locks the match by code after the caller's user row. Expires an overdue waiting match as it goes. */
export const lockMatch = async (tx: Tx, code: string) => {
  const [match] = await tx
    .select({ id: matches.id, status: matches.status, createdBy: matches.createdBy, cancelReason: matches.cancelReason, expiresAt: matches.expiresAt })
    .from(matches)
    .where(and(eq(matches.code, code), eq(matches.mode, 'versus')))
    .for('update')
  // Judged after the wait for the lock, on a fresh reading of the clock.
  if (match?.status === 'waiting' && match.expiresAt && match.expiresAt <= (await clock(tx))) {
    await tx.update(matches).set({ status: 'expired' }).where(eq(matches.id, match.id))
    return { ...match, status: 'expired' as const }
  }
  return match
}


export const createMatchRepository = ({ db, webOrigin, limiter, generateCode = generateInviteCode }: MatchRepositoryOptions) => {
  const count = async (tx: Tx, query: ReturnType<typeof sql>) => Number((await tx.execute<{ n: string }>(query)).rows[0]?.n ?? 0)

  /** Marks the identity's overdue waiting challenges expired, so they stop counting and showing as open. */
  const expireOverdueOf = (tx: Tx, userId: string) =>
    tx.execute(sql`update matches set status = 'expired' where created_by = ${userId} and status = 'waiting' and expires_at <= clock_timestamp()`)

  const create = async ({
    userId,
    sessionId,
    difficulty,
  }: {
    userId: string
    sessionId: string
    difficulty: Difficulty
  }): Promise<({ ok: true } & CreateMatchResponse) | CreateFailure> =>
    db.transaction(async tx => {
      if (!(await authorize(tx, userId, sessionId))) return { ok: false, error: 'unauthorized' } as const
      // The update may wait on a match lock, so the instant for the quota and the new row is read after it.
      await expireOverdueOf(tx, userId)
      const at = await clock(tx)

      const open = await count(
        tx,
        sql`select count(*) as n from matches where created_by = ${userId} and mode = 'versus' and status = 'waiting' and expires_at > ${at}`,
      )
      if (open >= LIMITS.openChallenges) {
        return { ok: false, error: 'quota-exceeded', limit: { kind: 'open-challenges', max: LIMITS.openChallenges } } as const
      }
      // Active: playing in a match, or holding the challenger seat of a challenge that is still open.
      const active = await count(
        tx,
        sql`select count(*) as n from match_players p join matches m on m.id = p.match_id
            where p.user_id = ${userId} and (m.status = 'playing' or (m.status = 'waiting' and m.expires_at > ${at} and (p.seat = 1 or m.rematch_of is not null)))`,
      )
      if (active >= LIMITS.activeMatches) {
        return { ok: false, error: 'quota-exceeded', limit: { kind: 'active-matches', max: LIMITS.activeMatches } } as const
      }
      // Last, so a rejected quota rolls back with nothing consumed; a RateLimitedError rolls this transaction back too.
      await limiter?.consumeIn(tx, CHALLENGE_CREATION_LIMIT, userId)

      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
        const code = generateCode()
        const [row] = await tx
          .insert(matches)
          .values({
            mode: 'versus',
            difficulty,
            status: 'waiting',
            code,
            createdBy: userId,
            createdAt: at,
            expiresAt: new Date(at.getTime() + INVITE_TTL_MS),
          })
          .onConflictDoNothing({ target: matches.code })
          .returning({ id: matches.id, expiresAt: matches.expiresAt })
        if (!row?.expiresAt) continue
        await tx.insert(matchPlayers).values({ matchId: row.id, seat: 0, userId })
        return {
          ok: true,
          matchId: row.id,
          code,
          url: `${webOrigin}/r/${code}`,
          expiresAt: row.expiresAt.toISOString(),
        } as const
      }
      throw new CodeCollisionError()
    })

  /** Public preview: reads only, reserves nothing, exposes no ids. */
  const preview = async (code: string, viewerId?: string): Promise<{ ok: true; preview: MatchPreview } | MatchFailure> => {
    // One statement can mark it expired; the status shown below does not depend on it having run.
    await db.execute(sql`update matches set status = 'expired' where code = ${code} and status = 'waiting' and expires_at <= now()`)
    const { rows } = await db.execute<{
      difficulty: Difficulty
      status: string
      expires_at: Date | string
      overdue: boolean
      has_challenger: boolean
      seated: boolean
      nickname: string | null
    }>(sql`
      select m.difficulty, m.status, m.expires_at, (m.expires_at <= now()) as overdue, u.nickname,
             exists (select 1 from match_players p where p.match_id = m.id and p.seat = 1) as has_challenger,
             ${viewerId === undefined ? sql`false` : sql`exists (select 1 from match_players p where p.match_id = m.id and p.user_id = ${viewerId})`} as seated
      from matches m left join "user" u on u.id = m.created_by
      where m.code = ${code} and m.mode = 'versus'`)
    const row = rows[0]
    if (!row) return { ok: false, error: 'not-found' }
    const status: MatchPreview['status'] =
      row.status === 'cancelled'
        ? 'cancelled'
        : row.status === 'expired' || (row.status === 'waiting' && row.overdue)
          ? 'expired'
          : row.status === 'waiting' && !row.has_challenger
            ? 'available'
            : 'full'
    return {
      ok: true,
      preview: {
        difficulty: row.difficulty,
        creatorNickname: row.nickname ?? '',
        status,
        expiresAt: new Date(row.expires_at).toISOString(),
        // Only for a viewer who is seated in this match; everybody else gets exactly the public preview.
        ...(row.seated && { seated: true as const }),
      },
    }
  }

  const stateFailure = (status: string): MatchFailure => ({
    ok: false,
    error: status === 'expired' ? 'expired' : status === 'cancelled' ? 'cancelled' : 'full',
  })

  /** Creator only, while waiting. Cancelling again is a success; a stranger sees the same `not-found` as an unknown code. */
  const cancel = async ({ userId, sessionId, code }: { userId: string; sessionId: string; code: string }): Promise<{ ok: true; matchId: string; changed: boolean } | MatchFailure> =>
    db.transaction(async tx => {
      if (!(await authorize(tx, userId, sessionId))) return { ok: false, error: 'unauthorized' } as const
      const match = await lockMatch(tx, code)
      if (!match || match.createdBy !== userId) return { ok: false, error: 'not-found' } as const
      if (match.status === 'cancelled' && match.cancelReason === 'creator-cancelled') return { ok: true, matchId: match.id, changed: false } as const
      if (match.status !== 'waiting') return stateFailure(match.status)
      await tx
        .update(matches)
        .set({ status: 'cancelled', cancelReason: 'creator-cancelled', finishedAt: sql`now()` })
        .where(eq(matches.id, match.id))
      return { ok: true, matchId: match.id, changed: true } as const
    })

  /** The challenger gives up a reserved seat while the match is waiting. Anyone else sees `not-found`. */
  const release = async ({ userId, sessionId, code }: { userId: string; sessionId: string; code: string }): Promise<{ ok: true; matchId: string } | MatchFailure> =>
    db.transaction(async tx => {
      if (!(await authorize(tx, userId, sessionId))) return { ok: false, error: 'unauthorized' } as const
      const match = await lockMatch(tx, code)
      if (!match) return { ok: false, error: 'not-found' } as const
      const [seat] = await tx
        .select({ seat: matchPlayers.seat })
        .from(matchPlayers)
        .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, userId), eq(matchPlayers.seat, 1)))
        .for('update')
      if (!seat) return { ok: false, error: 'not-found' } as const
      if (match.status !== 'waiting') return stateFailure(match.status)
      const [kind] = await tx.select({ of: matches.rematchOf }).from(matches).where(eq(matches.id, match.id))
      if (kind?.of) {
        // A rematch successor belongs to its two players: giving up cancels it instead of opening the seat.
        await tx.update(matches).set({ status: 'cancelled', cancelReason: 'creator-cancelled', finishedAt: sql`now()` }).where(eq(matches.id, match.id))
        return { ok: true, matchId: match.id } as const
      }
      await tx.delete(matchPlayers).where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.seat, 1)))
      return { ok: true, matchId: match.id } as const
    })

  return { create, preview, cancel, release }
}

export type MatchRepository = ReturnType<typeof createMatchRepository>
