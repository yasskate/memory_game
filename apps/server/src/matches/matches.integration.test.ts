import {
  INVITE_TTL_MS,
  createMatchResponseSchema,
  featuresResponseSchema,
  httpErrorSchema,
  matchPreviewSchema,
} from '@memory-game/game'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { WEB, cookieHeader, createIdentityApp, writeHeaders } from '../integration/identityApp'
import { createHttpLimits } from '../limits/http'
import { createMatchRepository, CodeCollisionError } from './repository'
import { generateInviteCode } from './code'

const database = connectTestDatabase()
afterAll(() => database.close())
beforeEach(async () => {
  await database.pool.query('truncate rate_limit_windows')
  await database.pool.query('truncate matches cascade')
  await database.pool.query('truncate "user" cascade')
})

// Mid-window instant, so fixed windows never roll over during a test.
const NOW = Date.UTC(2026, 0, 1, 0, 30, 30)
const build = (options: { versusEnabled?: boolean; now?: () => number } = {}) =>
  createIdentityApp(database, {
    versusEnabled: options.versusEnabled ?? true,
    limits: createHttpLimits({ pool: database.pool, secret: 'k'.repeat(32), now: options.now ?? (() => NOW) }),
  })
type App = ReturnType<typeof build>

interface Guest {
  id: string
  cookie: string
}
const guest = async (app: App, nickname: string): Promise<Guest> => {
  const response = await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname } })
  expect(response.statusCode).toBe(201)
  return { id: response.json().id, cookie: cookieHeader(response) }
}

const create = (app: App, who?: Guest, difficulty: unknown = 'medium', headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/matches', headers: { ...writeHeaders(who?.cookie), ...headers }, payload: { difficulty } })
const preview = (app: App, code: string, remoteAddress = '198.51.100.1') =>
  app.inject({ method: 'GET', url: `/api/matches/${code}`, remoteAddress, headers: { 'x-protocol-version': '1' } })
const cancel = (app: App, code: string, who?: Guest) =>
  app.inject({ method: 'POST', url: `/api/matches/${code}/cancel`, headers: writeHeaders(who?.cookie), payload: {} })
const release = (app: App, code: string, who?: Guest) =>
  app.inject({ method: 'POST', url: `/api/matches/${code}/release`, headers: writeHeaders(who?.cookie), payload: {} })

const createdCode = async (app: App, who: Guest, difficulty = 'medium') => {
  const response = await create(app, who, difficulty)
  expect(response.statusCode).toBe(201)
  return createMatchResponseSchema.parse(response.json()).code
}

/** Stands in for the admission of PR 5: seats `who` as the challenger of a waiting match. */
const reserve = (code: string, who: Guest) =>
  database.pool.query(
    `insert into match_players (match_id, seat, user_id) select id, 1, $2 from matches where code = $1`,
    [code, who.id],
  )
const matchRow = async (code: string) =>
  (await database.pool.query('select * from matches where code = $1', [code])).rows[0]
const count = async (table: string) => Number((await database.pool.query(`select count(*) from "${table}"`)).rows[0].count)
const activityOf = async (who: Guest) =>
  (await database.pool.query('select last_active_at from "user" where id = $1', [who.id])).rows[0].last_active_at as Date
const makeStale = (who: Guest) =>
  database.pool.query(`update "user" set last_active_at = now() - interval '30 days' where id = $1`, [who.id])
const sessionOf = async (who: Guest) =>
  (await database.pool.query('select id from session where user_id = $1', [who.id])).rows[0].id as string
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Bounded polling: resolves when `check` holds, fails with its own error well before the test timeout otherwise. */
const BARRIER_TIMEOUT_MS = 3000
const until = async (what: string, check: () => Promise<boolean>) => {
  for (let waited = 0; waited < BARRIER_TIMEOUT_MS; waited += 20) {
    if (await check()) return
    await sleep(20)
  }
  throw new Error(`timed out waiting for ${what}`)
}
/** Observable barrier: `count` backends are waiting on a lock held by `holderPid`. */
const waitUntilBlockedBy = (holderPid: number, count = 1) =>
  until(`${count} backend(s) blocked by ${holderPid}`, async () => {
    const { rows } = await database.pool.query(
      'select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
      [holderPid],
    )
    return rows[0].n >= count
  })
/** The database clock (the one deadlines are judged on) has passed `instant`. */
const waitUntilPast = (instant: string) =>
  until(`the database clock to pass ${instant}`, async () =>
    (await database.pool.query('select clock_timestamp() > $1::timestamptz as past', [instant])).rows[0].past,
  )
const startHolder = async () => {
  const client = await database.pool.connect()
  await client.query('begin')
  const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid as number
  const tracked: Promise<unknown>[] = []
  return {
    client,
    pid,
    /** Registers a request that waits on the holder, so `close` can settle it. */
    track: <T>(request: Promise<T>) => (tracked.push(request), request),
    /** Always call in `finally`: rolls back whatever is still open (so no lock outlives a failed barrier), then settles the requests. */
    close: async () => {
      await client.query('rollback').catch(() => undefined)
      client.release()
      await Promise.allSettled(tracked)
    },
  }
}
const error = (response: { json: () => unknown }) => httpErrorSchema.parse(response.json())

describe('the preview and who is seated', () => {
  const previewAs = (app: App, code: string, who?: Guest | { cookie: string }) =>
    app.inject({ method: 'GET', url: `/api/matches/${code}`, remoteAddress: '198.51.100.9', headers: { 'x-protocol-version': '1', ...(who && { cookie: who.cookie }) } })

  it('tells a seated player so, and nobody else, in a response that is never cached', async () => {
    const app = build()
    const [creator, challenger, stranger] = [await guest(app, 'Cris'), await guest(app, 'Reta'), await guest(app, 'Ajeno')]
    const code = await createdCode(app, creator)
    await reserve(code, challenger)
    for (const seated of [creator, challenger]) {
      const response = await previewAs(app, code, seated)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.json()).toMatchObject({ status: 'full', seated: true })
      expect(matchPreviewSchema.parse(response.json()).seated).toBe(true)
    }
    // Not a participant, no session, or a session that does not exist: exactly the public preview, no hint at all.
    for (const other of [stranger, undefined, { cookie: 'x-session=forged' }]) {
      const body = (await previewAs(app, code, other)).json()
      expect(Object.keys(body).sort()).toEqual(['creatorNickname', 'difficulty', 'expiresAt', 'status'])
    }
  })
})

describe('GET /api/features and the VERSUS_ENABLED switch', () => {
  it('reports the switch without a session and never caches it', async () => {
    for (const versusEnabled of [true, false]) {
      const response = await build({ versusEnabled }).inject({ method: 'GET', url: '/api/features', headers: { 'x-protocol-version': '1' } })
      expect(response.statusCode).toBe(200)
      expect(featuresResponseSchema.parse(response.json())).toEqual({ versus: versusEnabled })
      expect(response.headers['cache-control']).toBe('no-store')
    }
  })

  it('answers 404 on every challenge route while the switch is closed, even for a valid session', async () => {
    const open = build()
    const ana = await guest(open, 'Ana')
    const code = await createdCode(open, ana)
    const closed = build({ versusEnabled: false })

    for (const response of [
      await create(closed, ana),
      await preview(closed, code),
      await cancel(closed, code, ana),
      await release(closed, code, ana),
    ]) {
      expect(response.statusCode).toBe(404)
      expect(response.json()).toEqual({ error: 'not-found' })
    }
    expect((await matchRow(code)).status).toBe('waiting')
  })
})

describe('POST /api/matches', () => {
  it('creates a waiting challenge with the creator in seat 0 and a 24 hour expiry', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')

    const response = await create(app, ana, 'hard')

    expect(response.statusCode).toBe(201)
    expect(response.headers['cache-control']).toBe('no-store')
    const body = createMatchResponseSchema.parse(response.json())
    expect(body.code).toMatch(/^[0-9A-Za-z]{10}$/)
    const row = await matchRow(body.code)
    expect(row).toMatchObject({ id: body.matchId, mode: 'versus', difficulty: 'hard', status: 'waiting', created_by: ana.id })
    expect(new Date(body.expiresAt).getTime()).toBe(new Date(row.expires_at).getTime())
    expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBe(INVITE_TTL_MS)
    const seats = await database.pool.query('select seat, user_id from match_players where match_id = $1', [body.matchId])
    expect(seats.rows).toEqual([{ seat: 0, user_id: ana.id }])
  })

  it('builds the url from WEB_ORIGIN, never from the Host header', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')

    const response = await create(app, ana, 'easy', { host: 'evil.test', 'x-forwarded-host': 'evil.test' })

    const body = createMatchResponseSchema.parse(response.json())
    expect(body.url).toBe(`${WEB}/r/${body.code}`)
    expect(response.body).not.toContain('evil.test')
  })

  it('requires an identity and a valid body', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')

    const anonymous = await create(app, undefined)
    expect(anonymous.statusCode).toBe(401)
    expect(error(anonymous)).toEqual({ error: 'unauthorized' })
    for (const difficulty of ['impossible', '', 3, null]) {
      const invalid = await create(app, ana, difficulty)
      expect(invalid.statusCode).toBe(400)
      expect(error(invalid).error).toBe('invalid-request')
    }
    const noBody = await app.inject({ method: 'POST', url: '/api/matches', headers: writeHeaders(ana.cookie) })
    expect(noBody.statusCode).toBe(400)
    expect(await count('matches')).toBe(0)
  })

  it('refuses a missing protocol version', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const response = await create(app, ana, 'easy', { 'x-protocol-version': '' })
    expect(response.statusCode).toBe(426)
  })

  it('bumps the creator activity in the same write (ADR-0017)', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    await makeStale(ana)
    const before = await activityOf(ana)

    await create(app, ana)

    expect((await activityOf(ana)).getTime()).toBeGreaterThan(before.getTime())
  })
})

describe('GET /api/matches/:code', () => {
  it('previewDoesNotConsume: shows the challenge without reserving anything or leaking ids', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const code = await createdCode(app, ana, 'easy')
    const seatsBefore = await count('match_players')

    for (let i = 0; i < 5; i++) {
      const response = await preview(app, code)
      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(matchPreviewSchema.parse(response.json())).toMatchObject({ difficulty: 'easy', creatorNickname: 'Ana', status: 'available' })
      expect(Object.keys(response.json()).sort()).toEqual(['creatorNickname', 'difficulty', 'expiresAt', 'status'])
      expect(response.body).not.toContain(ana.id)
    }

    expect(await count('match_players')).toBe(seatsBefore)
    expect((await matchRow(code)).status).toBe('waiting')
  })

  it('reports full when the challenger seat is taken, whether waiting or playing', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    await reserve(code, bea)
    expect((await preview(app, code)).json().status).toBe('full')

    await database.pool.query(`update matches set status = 'playing', started_at = now() where code = $1`, [code])
    expect((await preview(app, code)).json().status).toBe('full')
  })

  it('expiresAt is exactly 24 hours after creation and an overdue challenge reads as expired', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const code = await createdCode(app, ana)
    const row = await matchRow(code)
    expect((await preview(app, code)).json().expiresAt).toBe(new Date(row.created_at.getTime() + 24 * 3_600_000).toISOString())

    await database.pool.query(`update matches set expires_at = now() - interval '1 second' where code = $1`, [code])
    const response = await preview(app, code)

    expect(response.statusCode).toBe(200)
    expect(response.json().status).toBe('expired')
    expect((await matchRow(code)).status).toBe('expired')
  })

  it('reports cancelled and unknown codes', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const code = await createdCode(app, ana)
    await cancel(app, code, ana)
    expect((await preview(app, code)).json().status).toBe('cancelled')

    const unknown = await preview(app, 'AAAAAAAAAA')
    expect(unknown.statusCode).toBe(404)
    expect(error(unknown)).toEqual({ error: 'not-found' })
  })

  it('rejects codes that are not 10 base62 characters', async () => {
    const app = build()
    for (const code of ['short', 'AAAAAAAAAAA', 'AAAAAAAA-A', 'AAAAAAAAA%0A']) {
      const response = await preview(app, code)
      expect(response.statusCode).toBe(400)
      expect(error(response).error).toBe('invalid-request')
    }
  })

  it('needs no session', async () => {
    const app = build()
    const code = await createdCode(app, await guest(app, 'Ana'))
    expect((await preview(app, code)).statusCode).toBe(200)
  })
})

describe('quotas', () => {
  it('concurrentFourthChallengeRejected: four parallel creations leave exactly three open', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')

    const responses = await Promise.all([1, 2, 3, 4].map(() => create(app, ana)))

    expect(responses.map(r => r.statusCode).sort()).toEqual([201, 201, 201, 409])
    const rejected = responses.find(r => r.statusCode === 409)!
    expect(error(rejected)).toEqual({ error: 'quota-exceeded', limit: { kind: 'open-challenges', max: 3 } })
    expect(await count('matches')).toBe(3)
  })

  it('does not count expired or cancelled challenges, and frees the slot on cancel', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const codes = [await createdCode(app, ana), await createdCode(app, ana), await createdCode(app, ana)]
    expect((await create(app, ana)).statusCode).toBe(409)

    await cancel(app, codes[0]!, ana)
    expect((await create(app, ana)).statusCode).toBe(201)
    expect((await create(app, ana)).statusCode).toBe(409)

    await database.pool.query(`update matches set expires_at = now() - interval '1 second' where code = $1`, [codes[1]])
    expect((await create(app, ana)).statusCode).toBe(201)
  })

  it('does not share quotas between identities', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    for (let i = 0; i < 3; i++) await createdCode(app, ana)
    expect((await create(app, bea)).statusCode).toBe(201)
  })

  it('reservationCountsAsActive: a challenger holding a seat cannot create a challenge', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    await reserve(code, bea)

    const response = await create(app, bea)

    expect(response.statusCode).toBe(409)
    expect(error(response)).toEqual({ error: 'quota-exceeded', limit: { kind: 'active-matches', max: 1 } })
  })

  it('counts a match in progress as active, but not the creator of a waiting challenge', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    expect((await create(app, ana)).statusCode).toBe(201)

    await reserve(code, bea)
    await database.pool.query(`update matches set status = 'playing', started_at = now() where code = $1`, [code])

    expect(error(await create(app, ana)).error).toBe('quota-exceeded')
    expect(error(await create(app, bea)).error).toBe('quota-exceeded')
  })

  it('a reservation on an expired or cancelled challenge no longer counts', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    await reserve(code, bea)
    await database.pool.query(`update matches set expires_at = now() - interval '1 second' where code = $1`, [code])

    expect((await create(app, bea)).statusCode).toBe(201)
  })

  it('a quota rejection consumes no rate-limit slot', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    for (let i = 0; i < 3; i++) await createdCode(app, ana)
    await create(app, ana)
    const { rows } = await database.pool.query(`select count from rate_limit_windows where key like 'challenge-creation:%'`)
    expect(rows.map(r => r.count)).toEqual([3])
  })
})

describe('rate limits', () => {
  it('limits challenge creation to 10 per hour per identity with a typed 429', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    for (let i = 0; i < 10; i++) await cancel(app, await createdCode(app, ana), ana)

    const limited = await create(app, ana)

    expect(limited.statusCode).toBe(429)
    expect(error(limited)).toEqual({
      error: 'rate-limited',
      limit: { kind: 'create-challenge', max: 10, windowSeconds: 3600 },
      retryAfterSeconds: 1770,
    })
    expect(limited.headers['retry-after']).toBe('1770')
    expect((await create(app, bea)).statusCode).toBe(201)
    expect(await count('matches')).toBe(11)
  })

  it('limits previews to 30 per minute per IP, and a new window starts after it', async () => {
    let now = NOW
    const app = build({ now: () => now })
    const code = await createdCode(app, await guest(app, 'Ana'))
    for (let i = 0; i < 30; i++) expect((await preview(app, code, '198.51.100.9')).statusCode).toBe(200)

    const limited = await preview(app, code, '198.51.100.9')

    expect(limited.statusCode).toBe(429)
    expect(error(limited)).toEqual({
      error: 'rate-limited',
      limit: { kind: 'room-join', max: 30, windowSeconds: 60 },
      retryAfterSeconds: 30,
    })
    expect(limited.body).not.toContain('198.51.100.9')
    expect((await preview(app, code, '198.51.100.10')).statusCode).toBe(200)
    now += 31_000
    expect((await preview(app, code, '198.51.100.9')).statusCode).toBe(200)
  })
})

describe('POST /api/matches/:code/cancel', () => {
  it('cancelOnlyByCreator: others get 404 and the challenge stays open', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)

    const anonymous = await cancel(app, code)
    const other = await cancel(app, code, bea)

    expect(anonymous.statusCode).toBe(401)
    expect(other.statusCode).toBe(404)
    expect(error(other)).toEqual({ error: 'not-found' })
    expect((await matchRow(code)).status).toBe('waiting')

    const creator = await cancel(app, code, ana)
    expect(creator.statusCode).toBe(200)
    expect(creator.json()).toEqual({ status: 'cancelled' })
    expect(await matchRow(code)).toMatchObject({ status: 'cancelled', cancel_reason: 'creator-cancelled' })
    expect((await matchRow(code)).finished_at).not.toBeNull()
  })

  it('is idempotent for the creator', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const code = await createdCode(app, ana)
    const first = await cancel(app, code, ana)
    const second = await cancel(app, code, ana)
    expect([first.statusCode, second.statusCode]).toEqual([200, 200])
    expect(second.json()).toEqual({ status: 'cancelled' })
  })

  it('answers expired, full and not-found by state, and validates the code', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const overdue = await createdCode(app, ana)
    await database.pool.query(`update matches set expires_at = now() - interval '1 second' where code = $1`, [overdue])
    const expired = await cancel(app, overdue, ana)
    expect(expired.statusCode).toBe(410)
    expect(error(expired)).toEqual({ error: 'expired' })

    const started = await createdCode(app, ana)
    await reserve(started, bea)
    await database.pool.query(`update matches set status = 'playing', started_at = now() where code = $1`, [started])
    const full = await cancel(app, started, ana)
    expect(full.statusCode).toBe(409)
    expect(error(full)).toEqual({ error: 'full' })
    expect((await matchRow(started)).status).toBe('playing')

    expect((await cancel(app, 'AAAAAAAAAA', ana)).statusCode).toBe(404)
    expect((await cancel(app, 'nope', ana)).statusCode).toBe(400)
  })

  it('bumps the creator activity', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const code = await createdCode(app, ana)
    await makeStale(ana)
    const before = await activityOf(ana)
    await cancel(app, code, ana)
    expect((await activityOf(ana)).getTime()).toBeGreaterThan(before.getTime())
  })
})

describe('POST /api/matches/:code/release', () => {
  it('releaseReservation: frees the challenger seat and the active quota', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    await reserve(code, bea)
    expect((await preview(app, code)).json().status).toBe('full')
    expect((await create(app, bea)).statusCode).toBe(409)
    await makeStale(bea)
    const before = await activityOf(bea)

    const response = await release(app, code, bea)

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ released: true })
    expect((await activityOf(bea)).getTime()).toBeGreaterThan(before.getTime())
    expect((await preview(app, code)).json().status).toBe('available')
    expect((await create(app, bea)).statusCode).toBe(201)
    expect((await database.pool.query('select seat from match_players where match_id = $1', [(await matchRow(code)).id])).rows).toEqual([{ seat: 0 }])
  })

  it('only the reserved guest can release: the creator, strangers and anonymous callers cannot', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const cris = await guest(app, 'Cris')
    const code = await createdCode(app, ana)
    await reserve(code, bea)

    expect((await release(app, code)).statusCode).toBe(401)
    for (const who of [ana, cris]) {
      const response = await release(app, code, who)
      expect(response.statusCode).toBe(404)
      expect(error(response)).toEqual({ error: 'not-found' })
    }
    expect(await count('match_players')).toBe(2)
    expect((await release(app, code, bea)).statusCode).toBe(200)
    expect((await release(app, code, bea)).statusCode).toBe(404)
  })

  it('refuses once the match is no longer waiting', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    await reserve(code, bea)

    await database.pool.query(`update matches set status = 'playing', started_at = now() where code = $1`, [code])
    const playing = await release(app, code, bea)
    expect(playing.statusCode).toBe(409)
    expect(error(playing)).toEqual({ error: 'full' })

    await cancel(app, code, ana).catch(() => undefined)
    await database.pool.query(`update matches set status = 'cancelled', cancel_reason = 'creator-cancelled' where code = $1`, [code])
    const cancelled = await release(app, code, bea)
    expect(cancelled.statusCode).toBe(410)
    expect(error(cancelled)).toEqual({ error: 'cancelled' })
    expect(await count('match_players')).toBe(2)
  })
})

describe('invitation codes', () => {
  const repository = (codes: string[]) =>
    createMatchRepository({ db: database.db, webOrigin: WEB, generateCode: () => codes.shift() ?? generateInviteCode() })

  it('retries a colliding code and settles on a free one', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const taken = await createdCode(app, ana)

    const created = await repository([taken, taken, 'FreshCode01']).create({ userId: ana.id, sessionId: await sessionOf(ana), difficulty: 'easy' })

    expect(created).toMatchObject({ ok: true, code: 'FreshCode01' })
    expect(await count('matches')).toBe(2)
  })

  it('gives up after a bounded number of collisions without leaving a half-created challenge', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const taken = await createdCode(app, ana)
    const attempts: string[] = []
    const stuck = createMatchRepository({
      db: database.db,
      webOrigin: WEB,
      generateCode: () => (attempts.push(taken), taken),
    })

    await expect(stuck.create({ userId: ana.id, sessionId: await sessionOf(ana), difficulty: 'easy' })).rejects.toBeInstanceOf(CodeCollisionError)

    expect(attempts.length).toBeGreaterThanOrEqual(3)
    expect(attempts.length).toBeLessThanOrEqual(10)
    expect(await count('matches')).toBe(1)
    expect(await count('match_players')).toBe(1)
  })
})

describe('logs (ADR-0018)', () => {
  it('never contain invitation codes or urls', async () => {
    const { Writable } = await import('node:stream')
    const { loggerOptions } = await import('../logging')
    const lines: string[] = []
    const stream = new Writable({ write: (chunk, _e, done) => (lines.push(String(chunk)), done()) })
    const app = createIdentityApp(database, {
      versusEnabled: true,
      logger: { logger: loggerOptions('trace', stream) },
      limits: createHttpLimits({ pool: database.pool, secret: 'k'.repeat(32) }),
    })
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const created = await create(app, ana)
    const { code, url } = createMatchResponseSchema.parse(created.json())
    await preview(app, code)
    await reserve(code, bea)
    await release(app, code, bea)
    await cancel(app, code, ana)
    await cancel(app, code, bea)
    await preview(app, 'bad code')

    const output = lines.join('')
    expect(output.length).toBeGreaterThan(0)
    expect(output).not.toContain(code)
    expect(output).not.toContain(url)
    expect(output).toContain('/api/matches/:code')
    const events = lines.map(line => JSON.parse(line)).filter(entry => typeof entry.msg === 'string' && /^(match|reservation)\./.test(entry.msg))
    const matchId = created.json().matchId
    expect(events.map(entry => entry.msg)).toEqual(['match.created', 'reservation.released', 'match.cancelled'])
    for (const entry of events) expect(entry).toMatchObject({ matchId })
    for (const entry of events) expect(Object.keys(entry).join(' ')).not.toMatch(/cookie|token|code|url|header/i)
  })
})

describe('authorization is re-checked inside the write (ADR-0019)', () => {
  const repository = () => createMatchRepository({ db: database.db, webOrigin: WEB })

  it('a session revoked after the identity was read cannot create, cancel or release', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const code = await createdCode(app, ana)
    await reserve(code, bea)
    const [anaSession, beaSession] = [await sessionOf(ana), await sessionOf(bea)]
    await database.pool.query('delete from session')
    const repo = repository()

    expect(await repo.create({ userId: ana.id, sessionId: anaSession, difficulty: 'easy' })).toEqual({ ok: false, error: 'unauthorized' })
    expect(await repo.cancel({ userId: ana.id, sessionId: anaSession, code })).toEqual({ ok: false, error: 'unauthorized' })
    expect(await repo.release({ userId: bea.id, sessionId: beaSession, code })).toEqual({ ok: false, error: 'unauthorized' })

    expect(await count('matches')).toBe(1)
    expect((await matchRow(code)).status).toBe('waiting')
    expect(await count('match_players')).toBe(2)
  })

  it('an expired session is not authorization either', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    await database.pool.query(`update session set expires_at = now() - interval '1 second'`)
    expect(await repository().create({ userId: ana.id, sessionId: await sessionOf(ana), difficulty: 'easy' })).toEqual({
      ok: false,
      error: 'unauthorized',
    })
    expect(await count('matches')).toBe(0)
  })

  it('a sign-out that commits while the write waits for the session lock wins', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const sessionId = await sessionOf(ana)
    const holder = await startHolder()
    try {
      await holder.client.query('select 1 from session where id = $1 for update', [sessionId])
      const pending = holder.track(repository().create({ userId: ana.id, sessionId, difficulty: 'easy' }))
      await waitUntilBlockedBy(holder.pid)
      await holder.client.query('delete from session where id = $1', [sessionId])
      await holder.client.query('commit')

      expect(await pending).toEqual({ ok: false, error: 'unauthorized' })
      expect(await count('matches')).toBe(0)
    } finally {
      await holder.close()
    }
  })

  it('a session that expires while the write waits for its lock no longer authorizes it', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const sessionId = await sessionOf(ana)
    const { rows } = await database.pool.query(
      `update session set expires_at = clock_timestamp() + interval '1 second' where id = $1 returning expires_at`,
      [sessionId],
    )
    const holder = await startHolder()
    try {
      await holder.client.query('select 1 from session where id = $1 for update', [sessionId])
      const pending = holder.track(repository().create({ userId: ana.id, sessionId, difficulty: 'easy' }))
      await waitUntilBlockedBy(holder.pid)
      await waitUntilPast(rows[0].expires_at.toISOString())
      await holder.client.query('commit')

      expect(await pending).toEqual({ ok: false, error: 'unauthorized' })
      expect(await count('matches')).toBe(0)
    } finally {
      await holder.close()
    }
  })

  it('answers 401 over HTTP when the session is gone before the request', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    await database.pool.query('delete from session')
    const response = await create(app, ana)
    expect(response.statusCode).toBe(401)
    expect(await count('matches')).toBe(0)
  })
})

describe('expiry is judged after the locks are taken', () => {
  it('a cancel and a release that waited across the deadline see the challenge as expired', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const bea = await guest(app, 'Bea')
    const forCancel = await createdCode(app, ana)
    const forRelease = await createdCode(app, ana)
    await reserve(forRelease, bea)
    await database.pool.query(
      `update matches set expires_at = clock_timestamp() + interval '1200 milliseconds' where code in ($1, $2)`,
      [forCancel, forRelease],
    )
    const holder = await startHolder()
    try {
      await holder.client.query('select 1 from matches where code in ($1, $2) for update', [forCancel, forRelease])
      const cancelling = holder.track(cancel(app, forCancel, ana))
      const releasing = holder.track(release(app, forRelease, bea))
      await waitUntilBlockedBy(holder.pid, 2)
      await waitUntilPast((await matchRow(forCancel)).expires_at.toISOString())
      await holder.client.query('commit')

      const [cancelled, released] = await Promise.all([cancelling, releasing])
      expect(cancelled.statusCode).toBe(410)
      expect(error(cancelled)).toEqual({ error: 'expired' })
      expect(released.statusCode).toBe(410)
      expect((await matchRow(forCancel)).status).toBe('expired')
      expect(await count('match_players')).toBe(3)
    } finally {
      await holder.close()
    }
  })

  it('a creation that waited on the overdue update counts the quota at the instant after the wait', async () => {
    const app = build()
    const ana = await guest(app, 'Ana')
    const [overdue] = [await createdCode(app, ana)]
    await createdCode(app, ana)
    await createdCode(app, ana)
    await database.pool.query(`update matches set expires_at = now() - interval '1 second' where code = $1`, [overdue])
    const last = await createdCode(app, ana) // frees the overdue slot, so this is the third open challenge
    await database.pool.query(`update matches set status = 'waiting', expires_at = now() - interval '1 second' where code = $1`, [overdue])
    const { rows } = await database.pool.query(
      `update matches set expires_at = clock_timestamp() + interval '1200 milliseconds' where code = $1 returning expires_at`,
      [last],
    )
    const holder = await startHolder()
    try {
      await holder.client.query('select 1 from matches where code = $1 for update', [overdue])
      const creating = holder.track(create(app, ana))
      await waitUntilBlockedBy(holder.pid)
      await waitUntilPast(rows[0].expires_at.toISOString())
      await holder.client.query('commit')

      // Open now: the two long-lived challenges; the one that expired during the wait no longer counts.
      expect((await creating).statusCode).toBe(201)
    } finally {
      await holder.close()
    }
  })
})
