import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../db/client'
import { runCleanup } from '../cleanup/tasks'
import { connectTestDatabase } from '../integration/database'
import { GUEST_CREATION_LIMIT } from './definitions'
import { RateLimitedError, createLimiter } from './limiter'

const database = connectTestDatabase()
// A second pool stands for a second process (a deploy overlap): it shares nothing but the database.
const other = createDatabase(process.env.DATABASE_URL!, { maxConnections: 8 })
afterAll(async () => {
  await database.close()
  await other.close()
})
beforeEach(async () => {
  await database.pool.query('truncate rate_limit_windows')
})

const HOUR = 3_600_000
const T0 = 100 * HOUR

describe('Postgres limiter', () => {
  it('lets exactly the limit through when two pools race on the same window', async () => {
    const a = createLimiter({ pool: database.pool, now: () => T0 })
    const b = createLimiter({ pool: other.pool, now: () => T0 })
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) => (i % 2 ? a : b).consume(GUEST_CREATION_LIMIT, 'ip:shared')),
    )
    expect(results.filter(r => r.allowed)).toHaveLength(20)
    expect(results.filter(r => !r.allowed)).toHaveLength(40)
    const { rows } = await database.pool.query('select count from rate_limit_windows')
    expect(rows).toEqual([{ count: 20 }])
  })

  it('counts subjects separately and resets in the next window', async () => {
    let now = T0
    const limiter = createLimiter({ pool: database.pool, now: () => now })
    const def = { name: 't', limit: 1, windowMs: HOUR }
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(true)
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(false)
    expect((await limiter.consume(def, 'ip:b')).allowed).toBe(true)
    now = T0 + HOUR - 1
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(false)
    now = T0 + HOUR
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(true)
  })

  it('enforce throws the typed error with the retry time', async () => {
    const limiter = createLimiter({ pool: database.pool, now: () => T0 + 1000 })
    const def = { name: 't', limit: 1, windowMs: HOUR }
    await limiter.enforce(def, 'ip:a')
    await expect(limiter.enforce(def, 'ip:a')).rejects.toMatchObject({ limit: 't', retryAfterSeconds: 3599 })
    await expect(limiter.enforce(def, 'ip:a')).rejects.toBeInstanceOf(RateLimitedError)
  })

  it('refund gives back a consumed slot', async () => {
    const limiter = createLimiter({ pool: database.pool, now: () => T0 })
    const def = { name: 't', limit: 1, windowMs: HOUR }
    const { refund } = await limiter.enforce(def, 'ip:a')
    await refund()
    await refund()
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(true)
  })

  it('refunds each reservation at most once, even concurrently, and never takes another reservation slot', async () => {
    const limiter = createLimiter({ pool: database.pool, now: () => T0 })
    const def = { name: 't', limit: 2, windowMs: HOUR }
    const first = await limiter.enforce(def, 'ip:a')
    await limiter.enforce(def, 'ip:a')

    await Promise.all([first.refund(), first.refund(), first.refund()])
    await first.refund()

    const { rows } = await database.pool.query('select count from rate_limit_windows')
    expect(rows).toEqual([{ count: 1 }])
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(true)
    expect((await limiter.consume(def, 'ip:a')).allowed).toBe(false)
  })

  it('cleanup removes expired windows and keeps current ones', async () => {
    const real = Date.now()
    const limiter = createLimiter({ pool: database.pool, now: () => real - 3 * HOUR })
    const def = { name: 't', limit: 5, windowMs: HOUR }
    await limiter.consume(def, 'old')
    await createLimiter({ pool: database.pool, now: () => real }).consume(def, 'current')

    // Ended 30 minutes ago: inside the grace period, so clock skew or a late request cannot hit a deleted window.
    await database.pool.query(
      `insert into rate_limit_windows (key, window_start, count, expires_at)
       values ('t:recent', now() - interval '90 minutes', 1, now() - interval '30 minutes')`,
    )

    const result = await runCleanup(database.pool)

    expect(result.expiredRateLimits).toBe(1)
    const { rows } = await database.pool.query('select key from rate_limit_windows')
    expect(rows.map(row => row.key).sort()).toEqual(['t:current', 't:recent'])
  })
})
