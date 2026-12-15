import type pg from 'pg'

// Daily cleanup (ADR-0017). Each step is one idempotent statement, so a failed run can simply be retried.
// Deleting inactive guests and anonymizing their matches arrives with the auth tables (phase 4/8).

/** Instances that own matches but stopped sending heartbeats this long ago are presumed dead (ADR-0011). */
export const OWNER_LOST_AFTER = '2 minutes'
/** Expired and cancelled matches are kept this long (ADR-0017). */
export const TERMINAL_MATCH_RETENTION = '5 days'
/** Instance rows nobody references are dropped after this long. */
export const STALE_INSTANCE_RETENTION = '1 day'

export interface CleanupResult {
  expiredChallenges: number
  cancelledOrphans: number
  deletedMatches: number
  deletedInstances: number
  expiredRateLimits: number
}

export const runCleanup = async (pool: pg.Pool): Promise<CleanupResult> => {
  const expired = await pool.query(
    `update matches set status = 'expired'
     where status = 'waiting' and expires_at <= now()`,
  )

  const orphans = await pool.query(
    `update matches set status = 'cancelled', cancel_reason = 'owner-lost', finished_at = now()
     where status = 'playing'
       and (owner_instance is null
            or owner_instance in (select id from server_instances
                                  where heartbeat_at < now() - $1::interval))`,
    [OWNER_LOST_AFTER],
  )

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

  // Windows are counted by the app clock; a few seconds of skew against now() only keeps a row a bit longer.
  const expiredRateLimits = await pool.query('delete from rate_limit_windows where expires_at < now()')

  return {
    expiredChallenges: expired.rowCount ?? 0,
    cancelledOrphans: orphans.rowCount ?? 0,
    deletedMatches: deletedMatches.rowCount ?? 0,
    deletedInstances: deletedInstances.rowCount ?? 0,
    expiredRateLimits: expiredRateLimits.rowCount ?? 0,
  }
}
