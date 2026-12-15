import { describe, expect, it } from 'vitest'
import {
  CARD_FLIP_LIMIT,
  CHALLENGE_CREATION_LIMIT,
  GUEST_CREATION_LIMIT,
  REMATCH_REQUEST_LIMIT,
  ROOM_JOIN_LIMIT,
} from './definitions'
import { RateLimitedError, createConnectionLimiter, createLimiter, windowStartOf } from './limiter'

const HOUR = 3_600_000

describe('definitions', () => {
  it('match the quotas of the phase 5 plan', () => {
    expect(GUEST_CREATION_LIMIT).toEqual({ name: 'guest-creation', limit: 20, windowMs: HOUR })
    expect(CHALLENGE_CREATION_LIMIT).toEqual({ name: 'challenge-creation', limit: 10, windowMs: HOUR })
    expect(ROOM_JOIN_LIMIT).toEqual({ name: 'room-join', limit: 30, windowMs: 60_000 })
    expect(CARD_FLIP_LIMIT).toEqual({ name: 'card-flip', limit: 10, windowMs: 1000 })
    expect(REMATCH_REQUEST_LIMIT).toEqual({ name: 'rematch-request', limit: 5, windowMs: 60_000 })
  })
})

describe('windowStartOf', () => {
  it('aligns to the window size, so every process agrees on the window', () => {
    expect(windowStartOf(HOUR, 2 * HOUR + 5)).toBe(2 * HOUR)
    expect(windowStartOf(HOUR, 3 * HOUR - 1)).toBe(2 * HOUR)
    expect(windowStartOf(HOUR, 3 * HOUR)).toBe(3 * HOUR)
  })
})

describe('createConnectionLimiter', () => {
  const makeClock = (start = 0) => {
    let now = start
    return { now: () => now, set: (value: number) => void (now = value) }
  }

  it('allows the limit, then rejects with the time left in the window', () => {
    const clock = makeClock(10_250)
    const limiter = createConnectionLimiter({ name: 'x', limit: 3, windowMs: 1000 }, clock.now)
    expect([1, 2, 3].map(() => limiter.consume().allowed)).toEqual([true, true, true])
    const rejected = limiter.consume()
    expect(rejected).toEqual({ allowed: false, retryAfterSeconds: 1 })
  })

  it('opens a new window exactly at the boundary', () => {
    const clock = makeClock(10_999)
    const limiter = createConnectionLimiter({ name: 'x', limit: 1, windowMs: 1000 }, clock.now)
    expect(limiter.consume().allowed).toBe(true)
    expect(limiter.consume().allowed).toBe(false)
    clock.set(11_000)
    expect(limiter.consume().allowed).toBe(true)
  })

  it('keeps independent counters per limiter (per connection)', () => {
    const clock = makeClock()
    const a = createConnectionLimiter({ name: 'x', limit: 1, windowMs: 1000 }, clock.now)
    const b = createConnectionLimiter({ name: 'x', limit: 1, windowMs: 1000 }, clock.now)
    expect(a.consume().allowed).toBe(true)
    expect(a.consume().allowed).toBe(false)
    expect(b.consume().allowed).toBe(true)
  })
})

describe('RateLimitedError', () => {
  it('exposes only the limit name and retry time, never internals', () => {
    const error = new RateLimitedError('guest-creation', 90)
    expect(error.toBody()).toEqual({ error: 'rate-limited', limit: 'guest-creation', retryAfterSeconds: 90 })
    expect(error.message).toBe('rate-limited')
  })
})

describe('createLimiter (statement parameters)', () => {
  const recordingPool = (rows: unknown[]) => {
    const calls: unknown[][] = []
    return { calls, query: async (_sql: string, params: unknown[]) => (calls.push(params), { rows, rowCount: rows.length }) }
  }

  it('addresses the fixed window containing the injected clock and expires it at its end', async () => {
    const pool = recordingPool([{ count: 1 }])
    const limiter = createLimiter({ pool: pool as never, now: () => 2 * HOUR + 123 })
    const result = await limiter.consume(GUEST_CREATION_LIMIT, 'ip:abc')
    expect(result).toMatchObject({ allowed: true, remaining: 19 })
    const [key, windowStart, limit, expiresAt] = pool.calls[0]!
    expect(key).toBe('guest-creation:ip:abc')
    expect((windowStart as Date).getTime()).toBe(2 * HOUR)
    expect(limit).toBe(20)
    expect((expiresAt as Date).getTime()).toBe(3 * HOUR)
  })

  it('reports denial with the seconds left when the upsert returns no row', async () => {
    const limiter = createLimiter({ pool: recordingPool([]) as never, now: () => 2 * HOUR + 1000 })
    expect(await limiter.consume(GUEST_CREATION_LIMIT, 'ip:abc')).toEqual({ allowed: false, retryAfterSeconds: 3599 })
  })

  it('enforce throws the typed error on denial', async () => {
    const limiter = createLimiter({ pool: recordingPool([]) as never, now: () => 0 })
    await expect(limiter.enforce(GUEST_CREATION_LIMIT, 'ip:abc')).rejects.toBeInstanceOf(RateLimitedError)
  })
})
