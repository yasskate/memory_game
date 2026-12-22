import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { runCleanup } from './tasks'

const database = connectTestDatabase()
const { pool } = database

afterAll(() => database.close())

beforeEach(async () => {
  // match_players rows go with their matches (on delete cascade).
  await pool.query('truncate matches, server_instances, rate_limit_windows cascade')
})

const insertMatch = async (fields: Record<string, unknown>) => {
  const row = { id: randomUUID(), mode: 'versus', difficulty: 'medium', code: randomUUID().slice(0, 10), ...fields }
  const columns = Object.keys(row)
  await pool.query(
    `insert into matches (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  )
  return row.id as string
}

const statusOf = async (id: string) =>
  (await pool.query('select status, cancel_reason from matches where id = $1', [id])).rows[0]

describe('runCleanup', () => {
  it('expires waiting challenges past their deadline and leaves current ones alone', async () => {
    const overdue = await insertMatch({ status: 'waiting', expires_at: new Date(Date.now() - 1000) })
    const current = await insertMatch({ status: 'waiting', expires_at: new Date(Date.now() + 60_000) })

    const result = await runCleanup(pool)

    expect(result.expiredChallenges).toBe(1)
    expect(await statusOf(overdue)).toEqual({ status: 'expired', cancel_reason: null })
    expect(await statusOf(current)).toEqual({ status: 'waiting', cancel_reason: null })
  })

  it('cancels playing matches whose owner stopped sending heartbeats, not those of live owners', async () => {
    const dead = randomUUID()
    const alive = randomUUID()
    await pool.query(
      `insert into server_instances (id, heartbeat_at) values ($1, now() - interval '10 minutes'), ($2, now())`,
      [dead, alive],
    )
    const orphan = await insertMatch({ status: 'playing', owner_instance: dead })
    const healthy = await insertMatch({ status: 'playing', owner_instance: alive })

    const result = await runCleanup(pool)

    expect(result.cancelledOrphans).toBe(1)
    expect(await statusOf(orphan)).toEqual({ status: 'cancelled', cancel_reason: 'owner-lost' })
    expect(await statusOf(healthy)).toEqual({ status: 'playing', cancel_reason: null })
  })

  it('logs one match.cancelled with its reason for each owner-lost cancellation, after it committed, with ids only', async () => {
    const dead = randomUUID()
    await pool.query(`insert into server_instances (id, heartbeat_at) values ($1, now() - interval '10 minutes')`, [dead])
    const first = await insertMatch({ status: 'playing', owner_instance: dead })
    const second = await insertMatch({ status: 'playing', owner_instance: dead })
    const entries: Record<string, unknown>[] = []

    await runCleanup(pool, entry => entries.push(entry))

    const cancelled = entries.filter(entry => entry.msg === 'match.cancelled')
    expect(cancelled.map(entry => entry.matchId).sort()).toEqual([first, second].sort())
    for (const entry of cancelled) expect(entry).toEqual({ level: 'info', msg: 'match.cancelled', matchId: expect.any(String), reason: 'owner-lost' })
    // Cancellations that did not happen are not logged.
    entries.length = 0
    await runCleanup(pool, entry => entries.push(entry))
    expect(entries.filter(entry => entry.msg === 'match.cancelled')).toEqual([])
  })

  it('removes expired and cancelled matches older than 5 days, keeping finished ones', async () => {
    const old = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    const oldExpired = await insertMatch({ status: 'expired', created_at: old })
    const oldFinished = await insertMatch({ status: 'finished', created_at: old })
    const recentCancelled = await insertMatch({ status: 'cancelled', cancel_reason: 'creator-cancelled' })

    const result = await runCleanup(pool)

    expect(result.deletedMatches).toBe(1)
    expect(await statusOf(oldExpired)).toBeUndefined()
    expect(await statusOf(oldFinished)).toEqual({ status: 'finished', cancel_reason: null })
    expect(await statusOf(recentCancelled)).toEqual({ status: 'cancelled', cancel_reason: 'creator-cancelled' })
  })

  it('is idempotent: a second run changes nothing', async () => {
    await insertMatch({ status: 'waiting', expires_at: new Date(Date.now() - 1000) })
    await runCleanup(pool)

    expect(await runCleanup(pool)).toEqual({
      expiredChallenges: 0,
      cancelledOrphans: 0,
      deletedMatches: 0,
      deletedInstances: 0,
      expiredRateLimits: 0,
      deletedGuests: 0,
      skippedGuests: 0,
      failedGuests: 0,
      purgedSessions: 0,
      purgedVerifications: 0,
    })
  })
})
