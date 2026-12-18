import type pg from 'pg'
import { SESSION_EXPIRES_IN_SECONDS, SESSION_UPDATE_AGE_SECONDS } from '../auth/sessionPolicy'
import { NICKNAME_LOCK_NAMESPACE } from '../auth/nicknameLock'
import { sanitizeError } from '../logging'

// Deletion of inactive guests (ADR-0017, ADR-0019; phase 4 adjustment 5: 184 days plus one renewal period; phase 5 PR 2).
//
// LOCK ORDER, for this job and for every writer it can race with. Taking them in another order can deadlock:
//   1. advisory lock on the nickname key (nicknameLock.ts)
//   2. the user's `session` rows (FOR UPDATE, by id)
//   3. the `user` row (FOR UPDATE here; a match writer takes FOR SHARE, which a foreign key insert also does)
//   4. `matches` rows (FOR UPDATE, by id), then their `match_players` rows
// Match admission, start and result writers therefore lock the user row before the match, never the reverse.
// Inactivity is judged by user.last_active_at only; every writer bumps it with touchUserActivity (auth/activity.ts),
// which also takes the user row lock first. Match writers (PRs 4-6) MUST call it in the same transaction.
// Revoked sockets: this job runs in its own process and cannot reach the sockets of the sessions it revokes. The
// server drops them on its own 10-minute session revalidation (ADR-0019, phase 5 PR 6b), as a normal absence. The
// accepted delay is therefore at most 10 minutes, and a socket whose guest was deleted cannot write anything meanwhile:
// every match write checks the session and the user row first (see matches/repository.ts `authorize`).

/**
 * A guest is deleted when `last_active_at` is older than the session life (184 days, so the agreed six months is
 * never shortened) plus one renewal period. The grace is needed because a visit only writes `last_active_at` when
 * the session renewal is due (up to `updateAge` after the previous write), so the stored date can lag a real visit
 * by that long. 185 days in practice, derived from the two session constants.
 */
export const GUEST_INACTIVE_AFTER = `${SESSION_EXPIRES_IN_SECONDS + SESSION_UPDATE_AGE_SECONDS} seconds`
const BATCH_SIZE = 100
/** At most this many batches per run, so one run stays bounded; the next day's run takes the rest. */
const MAX_BATCHES = 50
const MAX_KEY_RETRIES = 3
const LOCK_TIMEOUT = '5s'

const LOCK_NOT_AVAILABLE = '55P03'

export interface GuestDeletionResult {
  deleted: number
  /** Active again, already gone, or busy: nothing was changed and the next run looks again. */
  skipped: number
  failed: number
}

/**
 * Is guest `u` inactive? Parameters: $1 inactivity interval, $2 owner-lost interval. Activity is `user.last_active_at`
 * alone (see auth/activity.ts): sessions and terminal matches are deleted, so they cannot be evidence. A playing
 * match whose owner still heartbeats also protects the guest (its owner must resolve it, ADR-0011).
 */
const inactiveGuest = (alias: string) => `(
  ${alias}.is_anonymous is true
  and ${alias}.last_active_at < now() - $1::interval
  and not exists (
    select 1 from match_players p
      join matches m on m.id = p.match_id
      join server_instances i on i.id = m.owner_instance
    where p.user_id = ${alias}.id and m.status = 'playing' and i.heartbeat_at >= now() - $2::interval
  )
)`

const withTransaction = async <T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

type Outcome = 'deleted' | 'skipped' | 'retry'

/** One guest, in one transaction. Re-validates everything under the locks, so a concurrent renewal or match write wins. */
const deleteOne = async (pool: pg.Pool, userId: string, key: string | null, ownerLostAfter: string): Promise<Outcome> =>
  withTransaction(pool, async client => {
    await client.query(`set local lock_timeout = '${LOCK_TIMEOUT}'`)
    if (key !== null) {
      await client.query('select pg_advisory_xact_lock($1::int, hashtext($2))', [NICKNAME_LOCK_NAMESPACE, key])
    }
    await client.query('select id from session where user_id = $1 order by id for update', [userId])
    const locked = await client.query<{ nickname_key: string | null }>(
      'select nickname_key from "user" where id = $1 for update',
      [userId],
    )
    if (locked.rowCount === 0) return 'skipped' // deleted by an earlier attempt
    // The nickname changed between reading it and locking it: the lock we hold is the wrong one.
    if (locked.rows[0].nickname_key !== key) return 'retry'

    const stillInactive = await client.query(
      `select 1 from "user" u where u.id = $3 and ${inactiveGuest('u')}`,
      [GUEST_INACTIVE_AFTER, ownerLostAfter, userId],
    )
    if (stillInactive.rowCount === 0) return 'skipped'

    // Matches of the guest, in id order (the documented order). Their seats are protected by the match lock.
    await client.query(
      `select m.id from matches m
       where m.created_by = $1 or exists (select 1 from match_players p where p.match_id = m.id and p.user_id = $1)
       order by m.id for update`,
      [userId],
    )
    // Active matches have no live owner here (the revalidation counts live ones as activity): orphan recovery,
    // without fabricating a result. PR 6 adds the forfeit by a live owner.
    await client.query(
      `update matches set status = 'cancelled', cancel_reason = 'owner-lost', finished_at = now()
       where status = 'playing'
         and (created_by = $1 or exists (select 1 from match_players p where p.match_id = matches.id and p.user_id = $1))`,
      [userId],
    )
    await client.query(
      `update matches set status = 'cancelled', cancel_reason = 'user-deleted', finished_at = now()
       where status = 'waiting' and created_by = $1`,
      [userId],
    )
    // A seat reserved in someone else's open challenge is released so it does not stay taken by nobody.
    await client.query(
      `delete from match_players p using matches m
       where p.user_id = $1 and m.id = p.match_id and m.status = 'waiting' and m.created_by is distinct from $1`,
      [userId],
    )
    await client.query(`delete from matches where mode = 'solo' and created_by = $1`, [userId])
    // Versus history stays usable: the seat remains, without identity (ADR-0017).
    await client.query(
      `update match_players set user_id = null, nickname = null, deleted_kind = 'guest' where user_id = $1`,
      [userId],
    )
    await client.query('insert into deletion_log (user_id) values ($1) on conflict (user_id) do nothing', [userId])
    await client.query('delete from session where user_id = $1', [userId])
    // Linked accounts cascade; matches.created_by is set to null by its foreign key.
    await client.query('delete from "user" where id = $1', [userId])
    return 'deleted'
  })

const deleteGuest = async (pool: pg.Pool, userId: string, ownerLostAfter: string): Promise<'deleted' | 'skipped'> => {
  for (let attempt = 0; attempt < MAX_KEY_RETRIES; attempt++) {
    const found = await pool.query<{ nickname_key: string | null }>('select nickname_key from "user" where id = $1', [userId])
    if (found.rowCount === 0) return 'skipped'
    const outcome = await deleteOne(pool, userId, found.rows[0].nickname_key, ownerLostAfter)
    if (outcome !== 'retry') return outcome
  }
  return 'skipped'
}

/**
 * Deletes anonymous users inactive past GUEST_INACTIVE_AFTER, in batches of 100 (up to 50 per run). Safe to repeat: every guest
 * is its own transaction, a failure leaves that guest intact for the next run, and one failing guest does not stop
 * the others. Logs only counts and sanitized errors, never ids or nicknames (ADR-0018).
 */
export const deleteInactiveGuests = async (pool: pg.Pool, ownerLostAfter: string): Promise<GuestDeletionResult> => {
  const result: GuestDeletionResult = { deleted: 0, skipped: 0, failed: 0 }
  const seen: string[] = []

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const candidates = await pool.query<{ id: string }>(
      `select u.id from "user" u
       where u.id <> all($3::text[]) and ${inactiveGuest('u')}
       order by u.created_at, u.id limit $4`,
      [GUEST_INACTIVE_AFTER, ownerLostAfter, seen, BATCH_SIZE],
    )
    if (candidates.rowCount === 0) break

    for (const { id } of candidates.rows) {
      seen.push(id)
      try {
        result[await deleteGuest(pool, id, ownerLostAfter)]++
      } catch (error) {
        if ((error as { code?: string }).code === LOCK_NOT_AVAILABLE) {
          result.skipped++ // someone is using this identity right now: not inactive
          continue
        }
        result.failed++
        console.error(JSON.stringify({ level: 'error', msg: 'cleanup.guest-deletion-failed', error: sanitizeError(error) }))
      }
    }
  }
  return result
}
