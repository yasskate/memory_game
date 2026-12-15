import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { touchUserActivity } from '../auth/activity'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, createIdentityApp, writeHeaders } from '../integration/identityApp'
import { deleteInactiveGuests } from './deleteGuest'
import { OWNER_LOST_AFTER, runCleanup } from './tasks'

const database = connectTestDatabase()
const { pool } = database

afterAll(() => database.close())

beforeEach(async () => {
  await pool.query('truncate "user", matches, server_instances, deletion_log, verification cascade')
})

const DAY = 24 * 60 * 60 * 1000
const ago = (days: number) => new Date(Date.now() - days * DAY)
const fromNow = (days: number) => new Date(Date.now() + days * DAY)

let counter = 0
const nextId = (prefix: string) => `${prefix}-${++counter}`

const insertUser = async (
  id: string,
  options: { anonymous?: boolean; createdDaysAgo?: number; activeDaysAgo?: number } = {},
) => {
  const { anonymous = true, createdDaysAgo = 400, activeDaysAgo = createdDaysAgo } = options
  await pool.query(
    `insert into "user" (id, name, email, is_anonymous, nickname, nickname_key, created_at, updated_at, last_active_at)
     values ($1, 'x', $2, $3, $4, $4, $5, $5, $6)`,
    [id, `${id}@example.invalid`, anonymous, `nick-${id}`, ago(createdDaysAgo), ago(activeDaysAgo)],
  )
}

const insertSession = async (userId: string, options: { updatedDaysAgo: number; expiresInDays?: number }) => {
  const id = nextId('session')
  await pool.query(
    `insert into session (id, token, user_id, expires_at, created_at, updated_at) values ($1, $1, $2, $3, $4, $4)`,
    [id, userId, fromNow(options.expiresInDays ?? 1), ago(options.updatedDaysAgo)],
  )
  return id
}

/** A guest whose only trace of activity is a session last renewed `idleDays` ago. */
const insertIdleGuest = async (idleDays: number) => {
  const id = nextId('guest')
  await insertUser(id, { activeDaysAgo: idleDays })
  await insertSession(id, { updatedDaysAgo: idleDays })
  return id
}

const insertMatch = async (fields: Record<string, unknown>) => {
  const row = { id: randomUUID(), mode: 'versus', difficulty: 'medium', code: randomUUID().slice(0, 10), ...fields }
  const columns = Object.keys(row)
  await pool.query(
    `insert into matches (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  )
  return row.id as string
}

const seat = async (matchId: string, seatNumber: number, userId: string, extra: { outcome?: string } = {}) =>
  pool.query(
    `insert into match_players (match_id, seat, user_id, nickname, outcome) values ($1, $2, $3, $4, $5)`,
    [matchId, seatNumber, userId, `nick-${userId}`, extra.outcome ?? null],
  )

const exists = async (table: 'user' | 'session' | 'matches', column: string, value: string) =>
  ((await pool.query(`select 1 from "${table}" where ${column} = $1`, [value])).rowCount ?? 0) > 0

const match = async (id: string) => (await pool.query('select * from matches where id = $1', [id])).rows[0]
const seats = async (matchId: string) =>
  (await pool.query('select * from match_players where match_id = $1 order by seat', [matchId])).rows

/** Resolves once some other backend is waiting for a lock: the cleanup is provably blocked behind the held one. */
const waitUntilBlocked = async () => {
  for (let attempt = 0; attempt < 250; attempt++) {
    const waiting = await pool.query(
      `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
    )
    if (waiting.rowCount) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('cleanup never blocked on the held lock')
}

/** Holds a transaction open, rolling it back and releasing the connection in `finally` whatever happens. */
const holding = async (work: (client: pg.PoolClient) => Promise<void>) => {
  const client = await pool.connect()
  try {
    await client.query('begin')
    await work(client)
    await client.query('commit')
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

describe('deleting inactive guests', () => {
  it('deletesInactiveGuestAndAnonymizes', async () => {
    const guest = nextId('guest')
    const rival = nextId('rival')
    const host = nextId('host')
    await insertUser(guest)
    await insertUser(rival, { anonymous: false })
    await insertUser(host, { anonymous: false })
    await insertSession(guest, { updatedDaysAgo: 200 })
    await insertSession(guest, { updatedDaysAgo: 250 })
    await pool.query(
      `insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ('acc-1', 'a', 'p', $1, now(), now())`,
      [guest],
    )

    const finished = await insertMatch({
      status: 'finished',
      created_by: guest,
      created_at: ago(200),
      started_at: ago(200),
      finished_at: ago(200),
    })
    await seat(finished, 0, guest, { outcome: 'win' })
    await seat(finished, 1, rival, { outcome: 'loss' })

    const challenge = await insertMatch({
      status: 'waiting',
      created_by: guest,
      created_at: ago(190),
      expires_at: fromNow(1),
    })
    await seat(challenge, 0, guest)

    const orphan = await insertMatch({
      status: 'playing',
      created_by: rival,
      created_at: ago(190),
      started_at: ago(190),
      owner_instance: null,
    })
    await seat(orphan, 0, rival)
    await seat(orphan, 1, guest)

    const solo = await insertMatch({ mode: 'solo', code: null, status: 'finished', created_by: guest, created_at: ago(195) })

    const reservedChallenge = await insertMatch({
      status: 'waiting',
      created_by: host,
      created_at: ago(190),
      expires_at: fromNow(1),
    })
    await seat(reservedChallenge, 0, host)
    await seat(reservedChallenge, 1, guest)

    // The guest step alone: in a full run the retention step would also drop these old cancelled matches.
    const result = await deleteInactiveGuests(pool, OWNER_LOST_AFTER)

    expect(result).toEqual({ deleted: 1, skipped: 0, failed: 0 })
    expect(await exists('user', 'id', guest)).toBe(false)
    expect(await exists('session', 'user_id', guest)).toBe(false)
    expect((await pool.query('select 1 from account where user_id = $1', [guest])).rowCount).toBe(0)
    expect((await pool.query('select user_id from deletion_log')).rows).toEqual([{ user_id: guest }])

    // History stays usable: the seat is anonymized, the rival's seat and the result are untouched.
    expect(await seats(finished)).toMatchObject([
      { seat: 0, user_id: null, nickname: null, deleted_kind: 'guest', outcome: 'win' },
      { seat: 1, user_id: rival, nickname: `nick-${rival}`, deleted_kind: null, outcome: 'loss' },
    ])
    expect(await match(finished)).toMatchObject({ status: 'finished', created_by: null })

    // Open challenge: cancelled, seat anonymized.
    expect(await match(challenge)).toMatchObject({ status: 'cancelled', cancel_reason: 'user-deleted', created_by: null })
    expect(await seats(challenge)).toMatchObject([{ seat: 0, user_id: null, nickname: null, deleted_kind: 'guest' }])

    // Active match without a live owner: recovered as orphaned, no result fabricated.
    expect(await match(orphan)).toMatchObject({ status: 'cancelled', cancel_reason: 'owner-lost', end_reason: null })
    expect(await seats(orphan)).toMatchObject([
      { seat: 0, user_id: rival, outcome: null },
      { seat: 1, user_id: null, nickname: null, deleted_kind: 'guest', outcome: null },
    ])

    // Only the guest's own data goes: the solo match is deleted, the reservation is released.
    expect(await exists('matches', 'id', solo)).toBe(false)
    expect(await match(reservedChallenge)).toMatchObject({ status: 'waiting', created_by: host })
    expect(await seats(reservedChallenge)).toMatchObject([{ seat: 0, user_id: host }])
    expect(await exists('user', 'id', rival)).toBe(true)
    expect(await exists('user', 'id', host)).toBe(true)
  })

  it('preservesRecentlyActiveGuest', async () => {
    const recentSession = await insertIdleGuest(183)

    // A match writer bumped last_active_at 10 days ago; the session is old.
    const recentMatch = nextId('guest')
    await insertUser(recentMatch, { activeDaysAgo: 10 })
    await insertSession(recentMatch, { updatedDaysAgo: 300 })
    const finished = await insertMatch({ status: 'finished', created_at: ago(10), started_at: ago(10), finished_at: ago(10) })
    await seat(finished, 0, recentMatch)

    const liveOwner = nextId('guest')
    const instance = randomUUID()
    await pool.query(`insert into server_instances (id, heartbeat_at) values ($1, now())`, [instance])
    await insertUser(liveOwner)
    await insertSession(liveOwner, { updatedDaysAgo: 300 })
    const playing = await insertMatch({
      status: 'playing',
      created_at: ago(300),
      started_at: ago(300),
      owner_instance: instance,
    })
    await seat(playing, 0, liveOwner)

    const result = await runCleanup(pool)

    expect(result.deletedGuests).toBe(0)
    for (const id of [recentSession, recentMatch, liveOwner]) expect(await exists('user', 'id', id)).toBe(true)
    expect(await match(playing)).toMatchObject({ status: 'playing' })
    expect(await seats(finished)).toMatchObject([{ user_id: recentMatch }])
  })

  it('does not delete registered users, however idle', async () => {
    const registered = nextId('registered')
    await insertUser(registered, { anonymous: false, createdDaysAgo: 900 })
    await insertSession(registered, { updatedDaysAgo: 800 })

    const result = await runCleanup(pool)

    expect(result.deletedGuests).toBe(0)
    expect(await exists('user', 'id', registered)).toBe(true)
    expect(await exists('session', 'user_id', registered)).toBe(true)
  })

  it('deletes a guest whose sessions are gone, judging by last_active_at', async () => {
    const guest = nextId('guest')
    await insertUser(guest, { createdDaysAgo: 200 })

    expect((await runCleanup(pool)).deletedGuests).toBe(1)
    expect(await exists('user', 'id', guest)).toBe(false)
  })

  it('deletes guests in bounded batches, all of them over a run', async () => {
    for (let index = 0; index < 120; index++) await insertIdleGuest(190)

    const result = await runCleanup(pool)

    expect(result.deletedGuests).toBe(120)
    expect((await pool.query('select count(*)::int as n from "user"')).rows[0].n).toBe(0)
    expect((await pool.query('select count(*)::int as n from deletion_log')).rows[0].n).toBe(120)
  })

  it('repeatedCleanupIsIdempotent', async () => {
    const guest = await insertIdleGuest(200)
    // A previous attempt that died after logging the deletion must not make the retry fail.
    await pool.query('insert into deletion_log (user_id) values ($1)', [guest])

    expect((await runCleanup(pool)).deletedGuests).toBe(1)
    expect(await runCleanup(pool)).toMatchObject({
      expiredChallenges: 0,
      cancelledOrphans: 0,
      deletedMatches: 0,
      deletedInstances: 0,
      deletedGuests: 0,
      skippedGuests: 0,
      failedGuests: 0,
      purgedSessions: 0,
      purgedVerifications: 0,
    })
    expect((await pool.query('select count(*)::int as n from deletion_log')).rows[0].n).toBe(1)
  })

  it('purges expired sessions and verifications, keeping current ones', async () => {
    const registered = nextId('registered')
    await insertUser(registered, { anonymous: false, createdDaysAgo: 5 })
    const expired = await insertSession(registered, { updatedDaysAgo: 3, expiresInDays: -1 })
    const current = await insertSession(registered, { updatedDaysAgo: 1, expiresInDays: 30 })
    await pool.query(
      `insert into verification (id, identifier, value, expires_at) values ('v-old', 'i', 'v', $1), ('v-new', 'i', 'v', $2)`,
      [ago(1), fromNow(1)],
    )

    const result = await runCleanup(pool)

    expect(result).toMatchObject({ purgedSessions: 1, purgedVerifications: 1 })
    expect(await exists('session', 'id', expired)).toBe(false)
    expect(await exists('session', 'id', current)).toBe(true)
    expect((await pool.query('select id from verification')).rows).toEqual([{ id: 'v-new' }])
  })
})

describe('durable activity (last_active_at)', () => {
  const createGuest = async (app: ReturnType<typeof createIdentityApp>, nickname: string) => {
    const created = await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname } })
    const id = (created.json() as { id: string }).id
    return { id, cookie: cookieHeader(created) }
  }
  /** The user idle for `days`, with a session still valid but 100 days old, so its renewal is due. */
  const backdate = async (guest: string, days: number) => {
    await pool.query(`update "user" set created_at = $2, last_active_at = $2 where id = $1`, [guest, ago(days)])
    await pool.query(
      `update session set created_at = $2::timestamptz, updated_at = $2::timestamptz, expires_at = $2::timestamptz + interval '184 days' where user_id = $1`,
      [guest, ago(100)],
    )
  }
  const lastActive = async (guest: string) =>
    ((await pool.query('select last_active_at from "user" where id = $1', [guest])).rows[0].last_active_at as Date).getTime()

  it('keeps a guest that renewed its session today and then signed out', async () => {
    const app = createIdentityApp(database)
    try {
      const { id, cookie } = await createGuest(app, 'Renewer')
      await backdate(id, 200)
      await app.inject({ method: 'GET', url: '/api/auth/get-session', headers: writeHeaders(cookie) })
      const out = await app.inject({ method: 'POST', url: '/api/auth/sign-out', headers: writeHeaders(cookie), payload: {} })
      expect(out.statusCode).toBe(200)
      expect(await exists('session', 'user_id', id)).toBe(false)

      expect((await runCleanup(pool)).deletedGuests).toBe(0)
      expect(await exists('user', 'id', id)).toBe(true)
    } finally {
      await app.close()
    }
  })

  it('bumps last_active_at when signing out, even without a renewal', async () => {
    const app = createIdentityApp(database)
    try {
      const { id, cookie } = await createGuest(app, 'Leaver')
      await pool.query(`update "user" set last_active_at = $2 where id = $1`, [id, ago(200)])
      await app.inject({ method: 'POST', url: '/api/auth/sign-out', headers: writeHeaders(cookie), payload: {} })
      expect(Date.now() - (await lastActive(id))).toBeLessThan(60_000)
    } finally {
      await app.close()
    }
  })

  it('bumps last_active_at on session renewal', async () => {
    const app = createIdentityApp(database)
    try {
      const { id, cookie } = await createGuest(app, 'Renewed')
      await backdate(id, 200)
      await app.inject({ method: 'GET', url: '/api/auth/get-session', headers: writeHeaders(cookie) })
      expect(Date.now() - (await lastActive(id))).toBeLessThan(60_000)
    } finally {
      await app.close()
    }
  })

  it('bumps last_active_at on a nickname change', async () => {
    const app = createIdentityApp(database)
    try {
      const { id, cookie } = await createGuest(app, 'Before')
      await pool.query(`update "user" set last_active_at = $2 where id = $1`, [id, ago(200)])
      const edit = await app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'After' } })
      expect(edit.statusCode).toBe(200)
      expect(Date.now() - (await lastActive(id))).toBeLessThan(60_000)
    } finally {
      await app.close()
    }
  })

  it('keeps a guest whose only recent activity is a match that retention later purges', async () => {
    const guest = nextId('guest')
    await insertUser(guest, { activeDaysAgo: 400 })
    const cancelled = await insertMatch({ status: 'cancelled', cancel_reason: 'creator-cancelled', created_by: guest, created_at: ago(10) })
    await seat(cancelled, 0, guest)
    await touchUserActivity(database.db, guest, ago(10))

    await runCleanup(pool)
    expect(await exists('matches', 'id', cancelled)).toBe(false)
    const second = await runCleanup(pool)

    expect(second.deletedGuests).toBe(0)
    expect(await exists('user', 'id', guest)).toBe(true)
  })

  it('touchUserActivity never moves the date backwards', async () => {
    const guest = nextId('guest')
    await insertUser(guest, { activeDaysAgo: 1 })
    await touchUserActivity(database.db, guest, ago(50))
    expect(Date.now() - (await lastActive(guest))).toBeLessThan(2 * DAY)
  })

  it('the migration marks every existing user active now: lost evidence never causes a deletion', async () => {
    const sqlText = readFileSync(new URL('../../drizzle/0003_last_active_at.sql', import.meta.url), 'utf8')
    const backfill = sqlText.split('--> statement-breakpoint').map(part => part.replace(/^--.*$/gm, '').trim()).find(part => /^update\s/i.test(part))
    expect(backfill).toBeDefined()

    // An old guest whose sessions and matches are long gone: nothing proves it was ever active.
    const guest = nextId('guest')
    await insertUser(guest, { createdDaysAgo: 400 })

    await pool.query(backfill as string)

    expect(Date.now() - (await lastActive(guest))).toBeLessThan(60_000)
    expect((await runCleanup(pool)).deletedGuests).toBe(0)
    expect(await exists('user', 'id', guest)).toBe(true)
  })

  it('waits one session renewal period past 184 days: a visit just before its renewal was due still counts', async () => {
    const withinGrace = nextId('guest')
    await insertUser(withinGrace, { activeDaysAgo: 184.5 })
    const pastGrace = nextId('guest')
    await insertUser(pastGrace, { activeDaysAgo: 185.5 })

    const result = await runCleanup(pool)

    expect(result.deletedGuests).toBe(1)
    expect(await exists('user', 'id', withinGrace)).toBe(true)
    expect(await exists('user', 'id', pastGrace)).toBe(false)
  })
})

describe('guest deletion races', () => {
  it('cleanupRacesSessionRenewal: a renewal committed while cleanup waits for the session lock saves the guest', async () => {
    const guest = await insertIdleGuest(200)
    let cleanup!: ReturnType<typeof runCleanup>

    await holding(async renewal => {
      await renewal.query('select 1 from session where user_id = $1 for update', [guest])
      cleanup = runCleanup(pool)
      await waitUntilBlocked()
      // As confirmAndRenew does: session rows first, then the user row.
      await renewal.query(`update session set updated_at = now(), expires_at = now() + interval '184 days' where user_id = $1`, [guest])
      await renewal.query(`update "user" set last_active_at = now() where id = $1`, [guest])
    })
    const result = await cleanup

    expect(result).toMatchObject({ deletedGuests: 0, skippedGuests: 1, failedGuests: 0 })
    expect(await exists('user', 'id', guest)).toBe(true)
    expect(await exists('session', 'user_id', guest)).toBe(true)
  })

  it('cleanupRacesMatchWrite: a match written under the user lock while cleanup waits saves the guest', async () => {
    const guest = await insertIdleGuest(200)
    const id = randomUUID()
    let cleanup!: ReturnType<typeof runCleanup>

    await holding(async writer => {
      // The documented order for match writers: touch the user row first, then write the match and its seats.
      await writer.query(`update "user" set last_active_at = now() where id = $1`, [guest])
      cleanup = runCleanup(pool)
      await waitUntilBlocked()
      await writer.query(
        `insert into matches (id, code, mode, difficulty, status, created_by, started_at) values ($1, 'abcdefghij', 'versus', 'easy', 'playing', $2, now())`,
        [id, guest],
      )
      await writer.query(`insert into match_players (match_id, seat, user_id, nickname) values ($1, 0, $2, 'x')`, [id, guest])
    })
    const result = await cleanup

    expect(result).toMatchObject({ deletedGuests: 0, skippedGuests: 1, failedGuests: 0 })
    expect(await exists('user', 'id', guest)).toBe(true)
    expect(await match(id)).toMatchObject({ status: 'playing' })
  })

  it('a write that loses the race to the deletion cannot use the deleted identity', async () => {
    const guest = await insertIdleGuest(200)
    await runCleanup(pool)

    await expect(
      pool.query(`insert into matches (code, mode, difficulty, status, created_by) values ('zzzzzzzzzz', 'versus', 'easy', 'waiting', $1)`, [guest]),
    ).rejects.toThrow()
  })

  it('deletionLockOrderDoesNotDeadlock: cleanup, nickname edits and match writers in the documented order all finish', async () => {
    const app = createIdentityApp(database)
    try {
      for (let round = 0; round < 6; round++) {
        const created = await app.inject({
          method: 'POST',
          url: '/api/guests',
          headers: writeHeaders(),
          payload: { nickname: `Racer${round}` },
        })
        const guest = (created.json() as { id: string }).id
        // Idle for 200 days, with a session that still works so the edit can reach its locks.
        await pool.query(`update "user" set created_at = $2, last_active_at = $2 where id = $1`, [guest, ago(200)])
        await pool.query(`update session set created_at = $2::timestamptz, updated_at = $2::timestamptz, expires_at = $2::timestamptz + interval '184 days' where user_id = $1`, [guest, ago(100)])

        const edit = app.inject({
          method: 'PATCH',
          url: '/api/me',
          headers: writeHeaders(cookieHeader(created)),
          payload: { nickname: `Renamed${round}` },
        })
        const writer = (async () => {
          const client = await pool.connect()
          try {
            await client.query('begin')
            const found = await client.query('update "user" set last_active_at = now() where id = $1', [guest])
            if (found.rowCount) {
              const id = randomUUID()
              await client.query(
                `insert into matches (id, code, mode, difficulty, status, created_by, started_at) values ($1, $2, 'versus', 'easy', 'playing', $3, now())`,
                [id, randomUUID().slice(0, 10), guest],
              )
              await client.query(`insert into match_players (match_id, seat, user_id, nickname) values ($1, 0, $2, 'x')`, [id, guest])
            }
            await client.query('commit')
          } finally {
            client.release()
          }
        })()
        const [result, editResponse] = await Promise.all([runCleanup(pool), edit, writer])

        expect(result.failedGuests).toBe(0)
        expect([200, 401]).toContain(editResponse.statusCode)
        // Either the deletion won, or some write counted as activity and saved the guest.
        const survived = await exists('user', 'id', guest)
        expect(survived).toBe(result.deletedGuests === 0)
      }
    } finally {
      await app.close()
    }
  })
})
