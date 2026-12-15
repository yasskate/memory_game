import { sql, type SQL } from 'drizzle-orm'
import type pg from 'pg'

export interface LimitDefinition {
  /** Stable identifier, part of the storage key and of the public 429 body. */
  name: string
  /** Operations allowed per window. */
  limit: number
  windowMs: number
}

export type ConsumeResult =
  | { allowed: true; remaining: number; windowStart: number }
  | { allowed: false; retryAfterSeconds: number }

/**
 * Typed `rate-limited` error. The message and body carry only the limit's name and the retry time: no key,
 * IP, SQL or counters (ADR-0018).
 */
export class RateLimitedError extends Error {
  constructor(
    readonly limit: string,
    readonly retryAfterSeconds: number,
  ) {
    super('rate-limited')
    this.name = 'RateLimitedError'
  }

  toBody() {
    return { error: 'rate-limited' as const, limit: this.limit, retryAfterSeconds: this.retryAfterSeconds }
  }
}

/**
 * Fixed windows aligned to the epoch, so every process computes the same window for the same instant. The
 * known trade-off of fixed windows is up to 2x the limit around a boundary; acceptable for abuse control.
 */
export const windowStartOf = (windowMs: number, now: number) => Math.floor(now / windowMs) * windowMs

const retryAfter = (windowStart: number, windowMs: number, now: number) =>
  Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000))

// One atomic statement: insert the first hit, or increment only while below the limit. No row back = denied.
// Concurrent callers (any process) serialize on the row lock of the conflicting key.
const CONSUME_SQL = `
  insert into rate_limit_windows (key, window_start, count, expires_at)
  values ($1, $2, 1, $4)
  on conflict (key, window_start) do update set count = rate_limit_windows.count + 1
  where rate_limit_windows.count < $3
  returning count`

/** A Drizzle transaction (or database): anything that executes a `sql` template. */
export interface TransactionLike {
  execute(query: SQL): Promise<{ rows: unknown[] }>
}

export interface LimiterOptions {
  pool: Pick<pg.Pool, 'query'>
  /** Injectable clock (epoch ms) for tests. */
  now?: () => number
}

export const createLimiter = ({ pool, now = Date.now }: LimiterOptions) => {
  const consume = async (definition: LimitDefinition, subject: string): Promise<ConsumeResult> => {
    const current = now()
    const windowStart = windowStartOf(definition.windowMs, current)
    const key = `${definition.name}:${subject}`
    const { rows } = await pool.query(CONSUME_SQL, [
      key,
      new Date(windowStart),
      definition.limit,
      new Date(windowStart + definition.windowMs),
    ])
    if (rows.length === 0) {
      return { allowed: false, retryAfterSeconds: retryAfter(windowStart, definition.windowMs, current) }
    }
    return { allowed: true, remaining: definition.limit - Number(rows[0].count), windowStart }
  }

  /** Consumes one operation or throws `RateLimitedError`. */
  const enforce = async (definition: LimitDefinition, subject: string) => {
    const result = await consume(definition, subject)
    if (!result.allowed) throw new RateLimitedError(definition.name, result.retryAfterSeconds)
  }

  /**
   * Like `enforce`, but on the caller's transaction: the slot and the work it guards commit or roll back together,
   * so nothing needs refunding (an acknowledgement lost after a commit cannot return a slot whose work exists).
   * Throws `RateLimitedError` inside the transaction, which rolls it back.
   */
  const consumeIn = async (tx: TransactionLike, definition: LimitDefinition, subject: string) => {
    const current = now()
    const windowStart = windowStartOf(definition.windowMs, current)
    const { rows } = await tx.execute(sql`
      insert into rate_limit_windows (key, window_start, count, expires_at)
      values (${`${definition.name}:${subject}`}, ${new Date(windowStart)}, 1, ${new Date(windowStart + definition.windowMs)})
      on conflict (key, window_start) do update set count = rate_limit_windows.count + 1
      where rate_limit_windows.count < ${definition.limit}
      returning count`)
    if (rows.length === 0) throw new RateLimitedError(definition.name, retryAfter(windowStart, definition.windowMs, current))
  }

  return { consume, enforce, consumeIn }
}

export type Limiter = ReturnType<typeof createLimiter>

/** In-memory limiter for one connection (flips, rematch requests): create one per socket, dropped with it. */
export const createConnectionLimiter = (definition: LimitDefinition, now: () => number = Date.now) => {
  let windowStart = -1
  let count = 0
  return {
    consume(): ConsumeResult {
      const current = now()
      const start = windowStartOf(definition.windowMs, current)
      if (start !== windowStart) {
        windowStart = start
        count = 0
      }
      if (count >= definition.limit) {
        return { allowed: false, retryAfterSeconds: retryAfter(start, definition.windowMs, current) }
      }
      count += 1
      return { allowed: true, remaining: definition.limit - count, windowStart: start }
    },
  }
}
