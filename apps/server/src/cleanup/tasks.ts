import type pg from 'pg'
import { deleteInactiveGuests } from './deleteGuest'
import { sweepOwnerLostIn } from './ownerSweep'

// Daily cleanup (ADR-0017). Each step is one idempotent statement, so a failed run can simply be retried.
// Inactive guests are deleted by deleteGuest.ts, before expired sessions are purged (a session is evidence of activity).

/** Instances that own matches but stopped sending heartbeats this long ago are presumed dead (ADR-0011). */
export const OWNER_LOST_AFTER = '2 minutes'
/** Expired and cancelled matches are kept this long (ADR-0017). */
export const TERMINAL_MATCH_RETENTION = '5 days'
/** Instance rows nobody references are dropped after this long. */
export const STALE_INSTANCE_RETENTION = '1 day'

/**
 * Rate-limit windows are kept this long past their end. Windows are timed by the app clock and cleanup runs on the
 * database clock, so the grace keeps skew or a late request from hitting a row that was just deleted.
 */
export const RATE_LIMIT_GRACE = '1 hour'

export interface CleanupResult {
  expiredChallenges: number
  cancelledOrphans: number
  deletedMatches: number
  deletedInstances: number
  expiredRateLimits: number
  deletedGuests: number
  skippedGuests: number
  failedGuests: number
  purgedSessions: number
  purgedVerifications: number
}

/** One JSON line per entry, like the entry point's own (ADR-0018: ids and counts, never codes or URLs). */
const consoleLog = (entry: Record<string, unknown>) => console.log(JSON.stringify(entry))

export const runCleanup = async (pool: pg.Pool, log: (entry: Record<string, unknown>) => void = consoleLog): Promise<CleanupResult> => {
  const expired = await pool.query(
    `update matches set status = 'expired'
     where status = 'waiting' and expires_at <= now()`,
  )

  // The same locked sweep the instances run (ADR-0011): a live owner whose heartbeat just landed is never cancelled.
  const orphans = await (async () => {
    const client = await pool.connect()
    try {
      await client.query('begin')
      const cancelled = await sweepOwnerLostIn(text => client.query(text))
      await client.query('commit')
      // After the commit, so only what really happened is logged.
      for (const matchId of cancelled) log({ level: 'info', msg: 'match.cancelled', matchId, reason: 'owner-lost' })
      return cancelled.length
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })()

  const guests = await deleteInactiveGuests(pool, OWNER_LOST_AFTER)

  const purgedSessions = await pool.query('delete from session where expires_at <= now()')
  const purgedVerifications = await pool.query('delete from verification where expires_at <= now()')

  const deletedMatches = await pool.query(
    `delete from matches
     where status in ('expired', 'cancelled') and created_at < now() - $1::interval`,
    [TERMINAL_MATCH_RETENTION],
  )

  const deletedInstances = await pool.query(
    `delete from server_instances s
     where heartbeat_at < now() - $1::interval
       and not exists (select 1 from matches m where m.owner_instance = s.id)`,
    [STALE_INSTANCE_RETENTION],
  )

  const expiredRateLimits = await pool.query(
    'delete from rate_limit_windows where expires_at < now() - $1::interval',
    [RATE_LIMIT_GRACE],
  )

  return {
    expiredChallenges: expired.rowCount ?? 0,
    cancelledOrphans: orphans,
    deletedMatches: deletedMatches.rowCount ?? 0,
    deletedInstances: deletedInstances.rowCount ?? 0,
    expiredRateLimits: expiredRateLimits.rowCount ?? 0,
    deletedGuests: guests.deleted,
    skippedGuests: guests.skipped,
    failedGuests: guests.failed,
    purgedSessions: purgedSessions.rowCount ?? 0,
    purgedVerifications: purgedVerifications.rowCount ?? 0,
  }
}
