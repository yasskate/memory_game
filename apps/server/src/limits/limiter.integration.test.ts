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

  describe('inside a caller transaction (consumeIn)', () => {
    const def = { name: 't', limit: 2, windowMs: HOUR }
    const total = async () =>
      Number((await database.pool.query('select coalesce(sum(count), 0) as total from rate_limit_windows')).rows[0].total)

    it('counts when the transaction commits', async () => {
      const limiter = createLimiter({ pool: database.pool, now: () => T0 })
      await database.db.transaction(tx => limiter.consumeIn(tx, def, 'ip:a'))
      expect(await total()).toBe(1)
    })

    it('rolls the count back with the transaction, so a failed or unacknowledged unit of work never keeps a slot', async () => {
      const limiter = createLimiter({ pool: database.pool, now: () => T0 })
      await expect(
        database.db.transaction(async tx => {
          await limiter.consumeIn(tx, def, 'ip:a')
          throw new Error('boom after the work')
        }),
      ).rejects.toThrow('boom after the work')
      expect(await total()).toBe(0)
    })

    it('throws the typed error inside the transaction when over the limit', async () => {
      const limiter = createLimiter({ pool: database.pool, now: () => T0 })
      for (let i = 0; i < 2; i++) await database.db.transaction(tx => limiter.consumeIn(tx, def, 'ip:a'))
      await expect(database.db.transaction(tx => limiter.consumeIn(tx, def, 'ip:a'))).rejects.toMatchObject({
        limit: 't',
        retryAfterSeconds: 3600,
      })
      expect(await total()).toBe(2)
    })

    it('never exceeds the limit with concurrent transactions from two pools', async () => {
      const a = createLimiter({ pool: database.pool, now: () => T0 })
      const b = createLimiter({ pool: other.pool, now: () => T0 })
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) =>
          i % 2
            ? database.db.transaction(tx => a.consumeIn(tx, def, 'ip:a'))
            : other.db.transaction(tx => b.consumeIn(tx, def, 'ip:a')),
        ),
      )
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2)
      expect(await total()).toBe(2)
    })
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
