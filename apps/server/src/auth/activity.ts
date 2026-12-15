import { sql } from 'drizzle-orm'
import type { Executor } from './nicknameLock'

/**
 * Records that `userId` was active. Guest deletion (ADR-0017) judges inactivity by this column alone, because
 * sessions are deleted on sign-out and terminal matches after 5 days.
 *
 * EVERY write that represents the user acting must call this inside its transaction: guest creation (column
 * default), session renewal, nickname changes, sign-out and, in PRs 4-6, every match write (create, join, start,
 * finish). It takes the user row lock first, which is the documented lock order for match writers (see
 * cleanup/deleteGuest.ts): touch the user, then lock and write the match. Never moves the date backwards. The row lock also serializes a user's own writes
 * (quotas count under it); it returns false when the user no longer exists.
 */
export const touchUserActivity = async (executor: Pick<Executor, 'execute'>, userId: string, at: Date = new Date()) => {
  const { rows } = await executor.execute(
    sql`update "user" set last_active_at = greatest(last_active_at, ${at.toISOString()}::timestamptz) where id = ${userId} returning id`,
  )
  // False when the user is gone (deleted guest): the caller must not write on its behalf.
  return rows.length > 0
}
