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

const REFUND_SQL = `
  update rate_limit_windows set count = count - 1
  where key = $1 and window_start = $2 and count > 0`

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

  const refund = async (definition: LimitDefinition, subject: string, windowStart: number) => {
    await pool.query(REFUND_SQL, [`${definition.name}:${subject}`, new Date(windowStart)])
  }

  /** Consumes one operation or throws `RateLimitedError`. The returned `refund` undoes it, once (for work that fails before it commits). */
  const enforce = async (definition: LimitDefinition, subject: string) => {
    const result = await consume(definition, subject)
    if (!result.allowed) throw new RateLimitedError(definition.name, result.retryAfterSeconds)
    // A reservation gives its slot back at most once, however many times (or how concurrently) it is released.
    let released = false
    return {
      refund: async () => {
        if (released) return
        released = true
        await refund(definition, subject, result.windowStart)
      },
    }
  }

  return { consume, refund, enforce }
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
