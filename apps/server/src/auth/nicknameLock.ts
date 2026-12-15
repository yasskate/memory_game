import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import * as schema from '../db/schema'

/**
 * Nickname writes (guest creation, edits and, in phase 7, registration) serialize per nickname key on a
 * transaction-scoped Postgres advisory lock, and check the collision with registered users under it
 * (phase 4, adjustment 10). Without the lock, a guest could be created after the check while a registered
 * user claims the same key, and the partial unique index only protects registered users from each other.
 *
 * Every code path that writes a nickname must call `lockNickname` first, inside its transaction, and be added
 * to the writers list of nicknameLock.integration.test.ts.
 */

type Db = NodePgDatabase<typeof schema>
/** A database or an open transaction. */
export type Executor = Pick<Db, 'execute' | 'select'>

/** First argument of the two-key advisory lock: keeps nickname locks apart from any other advisory lock. */
export const NICKNAME_LOCK_NAMESPACE = 4101

/** Takes the lock for `key` until the current transaction ends. Blocks while another transaction holds it. */
export const lockNickname = async (executor: Executor, key: string): Promise<void> => {
  await executor.execute(sql`select pg_advisory_xact_lock(${NICKNAME_LOCK_NAMESPACE}::int, hashtext(${key}))`)
}

/** Is `key` the nickname of a registered user (not anonymous), other than `exceptUserId`? Call it under the lock. */
export const isRegisteredNickname = async (executor: Executor, key: string, exceptUserId?: string): Promise<boolean> => {
  const rows = await executor
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(
      and(
        eq(schema.user.nicknameKey, key),
        sql`${schema.user.isAnonymous} is not true`,
        exceptUserId === undefined ? undefined : ne(schema.user.id, exceptUserId),
      ),
    )
    .limit(1)
  return rows.length > 0
}

const openTransaction = new AsyncLocalStorage<Executor>()

/** The transaction opened through a database wrapped by `withTransactionScope`, if the caller is inside one. */
export const currentTransaction = (): Executor => {
  const transaction = openTransaction.getStore()
  if (!transaction) throw new Error('not inside a database transaction')
  return transaction
}

/**
 * Better Auth's adapter hides the Drizzle transaction it opens, but the nickname lock must run on that same
 * connection. This wraps `transaction()` so code running inside an adapter transaction can reach it with
 * `currentTransaction()`.
 */
export const withTransactionScope = <T extends Db>(db: T): T =>
  new Proxy(db, {
    get(target, property) {
      if (property === 'transaction') {
        return (callback: (transaction: Executor) => Promise<unknown>, config?: unknown) =>
          (target.transaction as (cb: unknown, config?: unknown) => Promise<unknown>).call(
            target,
            (transaction: Executor) => openTransaction.run(transaction, () => callback(transaction)),
            config,
          )
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
