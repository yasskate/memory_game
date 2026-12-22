import { OWNER_LOST_AFTER_MS } from '@memory-game/game'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Runs one statement of the caller's transaction (a pg client or a Drizzle transaction). */
export type RunStatement = (text: string) => Promise<{ rows: Record<string, unknown>[] }>

/**
 * The one way a dead owner's matches are cancelled (ADR-0011): the realtime sweep, a join that meets a match whose
 * owner is gone, and the daily cleanup all call it inside a transaction. The instance rows come first and are locked
 * (`for update`): under READ COMMITTED a heartbeat that committed meanwhile is seen on the latest row version and the
 * instance is skipped, and one that lands later waits for this transaction. Only the matches of the instances locked
 * here (and ownerless ones) are cancelled, and the update re-checks `status = 'playing'`, so concurrent sweeps cancel
 * each match once. Lock order: instance rows, then matches. Returns the ids of the matches it cancelled.
 */
export const sweepOwnerLostIn = async (run: RunStatement, afterLock?: () => Promise<void>): Promise<string[]> => {
  const dead = await run(`select id from server_instances where heartbeat_at < clock_timestamp() - interval '${OWNER_LOST_AFTER_MS} milliseconds' for update`)
  await afterLock?.()
  const owners = dead.rows.map(row => String(row.id)).filter(id => UUID.test(id))
  const cancelled = await run(
    `update matches set status = 'cancelled', cancel_reason = 'owner-lost', finished_at = clock_timestamp()
     where status = 'playing' and (owner_instance is null${owners.length > 0 ? ` or owner_instance in (${owners.map(id => `'${id}'::uuid`).join(', ')})` : ''})
     returning id`,
  )
  return cancelled.rows.map(row => String(row.id))
}
