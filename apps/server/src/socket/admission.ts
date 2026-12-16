import { CANCEL_REASONS, LIMITS, type CancelReason, type Difficulty } from '@memory-game/game'
import { and, asc, eq, sql } from 'drizzle-orm'
import { touchUserActivity } from '../auth/activity'
import type { Database } from '../db/client'
import { matchPlayers, matches, serverInstances, user } from '../db/schema'
import { authorize, clock, lockMatch, type Tx } from '../matches/repository'

// Room admission and the start claim (phase 5, PR 5). Lock order (cleanup/deleteGuest.ts): the caller's
// `session` row, then the `user` row (touchUserActivity), then `matches`, then `match_players`. `authorize` does
// the first two, so a join is rejected when the session was revoked after the handshake (ADR-0019).
//
// TODO(PR 5b): waiting rooms have no cross-process owner yet. They live in Postgres and each process rebuilds
// them, so during a deploy overlap two processes can both hold occupants of one waiting match. PR 5b adds the
// ownership lease (owner and expiry on waiting matches, renewed by the heartbeat). Until it merges the
// multiplayer switch must stay closed. The ownership must also fence an old owner's pending publications: a
// process that lost its lease must not emit a state (or bump `state_version`) after the new owner took over.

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
  players: { seat: 0 | 1; userId: string | null; nickname: string; isGuest: boolean }[]
}

export type AdmitFailure =
  | { ok: false; error: 'unauthorized' }
  | { ok: false; error: 'not-found' | 'expired' | 'cancelled' | 'full' }
  | { ok: false; error: 'quota-exceeded'; limit: { kind: 'active-matches'; max: number } }
export type Admission = { ok: true; seat: 0 | 1; snapshot: RoomSnapshot } | AdmitFailure
export type StartClaim =
  | { ok: true }
  | { ok: false; error: 'not-waiting' | 'not-ready' }
  | { ok: false; error: 'quota-exceeded'; limit: { kind: 'active-matches'; max: number } }

const stateFailure = (status: MatchStatus): AdmitFailure => ({
  ok: false,
  error: status === 'expired' ? 'expired' : status === 'cancelled' ? 'cancelled' : 'full',
})

const loadSnapshot = async (executor: Pick<Db, 'select'>, where: ReturnType<typeof eq>): Promise<RoomSnapshot | undefined> => {
  const [match] = await executor
    .select({ id: matches.id, code: matches.code, difficulty: matches.difficulty, status: matches.status, expiresAt: matches.expiresAt, cancelReason: matches.cancelReason })
    .from(matches)
    .where(and(where, eq(matches.mode, 'versus')))
  if (!match?.code || !match.expiresAt) return undefined
  const players = await executor
    .select({ seat: matchPlayers.seat, userId: matchPlayers.userId, nickname: user.nickname, isAnonymous: user.isAnonymous })
    .from(matchPlayers)
    .leftJoin(user, eq(user.id, matchPlayers.userId))
    .where(eq(matchPlayers.matchId, match.id))
    .orderBy(asc(matchPlayers.seat))
  return {
    matchId: match.id,
    code: match.code,
    difficulty: match.difficulty,
    status: match.status,
    expiresAt: match.expiresAt,
    cancelReason: CANCEL_REASONS.find(reason => reason === match.cancelReason) ?? null,
    players: players.map(player => ({
      seat: player.seat === 1 ? 1 : 0,
      userId: player.userId,
      nickname: player.nickname ?? '',
      isGuest: player.isAnonymous ?? false,
    })),
  }
}

/** Active matches of the identity: playing, or holding the challenger seat of an open challenge. `except` is left out. */
const activeMatchesOf = async (tx: Tx, userId: string, except?: string) => {
  const { rows } = await tx.execute<{ n: string }>(
    sql`select count(*) as n from match_players p join matches m on m.id = p.match_id
        where p.user_id = ${userId} and (${except ?? null}::uuid is null or m.id <> ${except ?? null}::uuid)
          and (m.status = 'playing' or (m.status = 'waiting' and m.expires_at > ${await clock(tx)} and p.seat = 1))`,
  )
  return Number(rows[0]?.n ?? 0)
}
const ACTIVE_QUOTA = { ok: false, error: 'quota-exceeded', limit: { kind: 'active-matches', max: LIMITS.activeMatches } } as const

export const createAdmissionRepository = ({ db }: { db: Db }) => {
  /** Read-only view of a match by code (leave and presence refreshes). */
  const snapshot = (code: string) => loadSnapshot(db, eq(matches.code, code))

  /**
   * Seats the identity: the creator keeps seat 0, the first other identity reserves seat 1, anyone else is `full`.
   * Asking again from a seat already held is a success. A reservation counts as the identity's one active match.
   */
  const admit = ({ userId, sessionId, code }: { userId: string; sessionId: string; code: string }): Promise<Admission> =>
    db.transaction(async (tx: Tx) => {
      if (!(await authorize(tx, userId, sessionId))) return { ok: false, error: 'unauthorized' } as const
      const match = await lockMatch(tx, code)
      if (!match) return { ok: false, error: 'not-found' } as const
      if (match.status === 'expired' || match.status === 'cancelled') return stateFailure(match.status)

      let current = (await loadSnapshot(tx, eq(matches.id, match.id)))!
      const mine = current.players.find(player => player.userId === userId)
      if (mine) return { ok: true, seat: mine.seat, snapshot: current } as const
      if (match.status !== 'waiting' || current.players.some(player => player.seat === 1)) return stateFailure(match.status)

      // The user row lock taken by `authorize` serializes this identity's own writes, so the count cannot race.
      if ((await activeMatchesOf(tx, userId)) >= LIMITS.activeMatches) return ACTIVE_QUOTA
      await tx.insert(matchPlayers).values({ matchId: match.id, seat: 1, userId })
      current = (await loadSnapshot(tx, eq(matches.id, match.id)))!
      return { ok: true, seat: 1, snapshot: current } as const
    })

  /**
   * The start claim, the seam PR 6 builds the game on: the one write that makes `instanceId` the owner of a
   * match. Two processes can race (a deploy overlap), so the database decides: it takes the lock order above
   * (both users sorted by id, then the match) and flips `waiting` to `playing` only while the match is still
   * waiting, unexpired and seated twice. The loser gets `not-waiting` and must not start a game.
   * PR 6 extends this transaction with the deck, the turn and the nickname snapshots.
   */
  const claimStart = (matchId: string, instanceId: string): Promise<StartClaim> =>
    db.transaction(async (tx: Tx) => {
      const peek = await tx.select({ userId: matchPlayers.userId }).from(matchPlayers).where(eq(matchPlayers.matchId, matchId))
      const ids = peek.flatMap(row => (row.userId ? [row.userId] : [])).sort()
      for (const id of ids) if (!(await touchUserActivity(tx, id))) return { ok: false, error: 'not-ready' } as const

      const [match] = await tx.select({ status: matches.status, expiresAt: matches.expiresAt }).from(matches).where(eq(matches.id, matchId)).for('update')
      if (!match || match.status !== 'waiting' || !match.expiresAt || match.expiresAt <= (await clock(tx))) {
        return { ok: false, error: 'not-waiting' } as const
      }
      const seated = await tx.select({ userId: matchPlayers.userId }).from(matchPlayers).where(eq(matchPlayers.matchId, matchId)).for('update')
      if (seated.length !== 2 || seated.some(row => row.userId === null) || seated.some(row => !ids.includes(row.userId!))) {
        return { ok: false, error: 'not-ready' } as const
      }
      // Both identities are locked, so neither can gain an active match while this one is counted.
      for (const id of ids) if ((await activeMatchesOf(tx, id, matchId)) >= LIMITS.activeMatches) return ACTIVE_QUOTA
      await tx.update(matches).set({ status: 'playing', ownerInstance: instanceId, startedAt: await clock(tx) }).where(eq(matches.id, matchId))
      return { ok: true } as const
    })

  /**
   * The state to publish and its version, from ONE transaction: the version bump takes the match row lock, and the
   * snapshot is read under it. Every state change locks that row, so version order is commit order of the state a
   * version describes: a snapshot built early can never carry a higher version than a newer one. Clients discard
   * lower versions, so a late emission of an older state is harmless.
   */
  const publishable = (code: string): Promise<{ snapshot: RoomSnapshot; version: number } | undefined> =>
    db.transaction(async (tx: Tx) => {
      const [row] = await tx
        .update(matches)
        .set({ stateVersion: sql`${matches.stateVersion} + 1` })
        .where(and(eq(matches.code, code), eq(matches.mode, 'versus')))
        .returning({ id: matches.id, version: matches.stateVersion })
      if (!row) return undefined
      const snapshot = await loadSnapshot(tx, eq(matches.id, row.id))
      return snapshot && { snapshot, version: row.version }
    })

  return { snapshot, admit, claimStart, publishable }
}

export type AdmissionRepository = ReturnType<typeof createAdmissionRepository>

/** Registers this process so `matches.owner_instance` can reference it. The heartbeat that keeps it alive is PR 6. */
export const registerInstance = (db: Db, instanceId: string) => db.insert(serverInstances).values({ id: instanceId }).onConflictDoNothing()
