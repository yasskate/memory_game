import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, createIdentityApp, writeHeaders } from '../integration/identityApp'
import { createHttpLimits } from './http'

const database = connectTestDatabase()
afterAll(() => database.close())
beforeEach(async () => {
  await database.pool.query('truncate rate_limit_windows')
  await database.pool.query('truncate "user" cascade')
})

const build = (clientIpHeader?: 'x-real-ip', now?: () => number) =>
  createIdentityApp(database, { limits: createHttpLimits({ pool: database.pool, secret: 'k'.repeat(32), clientIpHeader, now }) })

type App = ReturnType<typeof build>
const consumed = async () =>
  Number((await database.pool.query('select coalesce(sum(count), 0) as total from rate_limit_windows')).rows[0].total)
const create = (app: App, remoteAddress: string, nickname = 'Ana', headers: Record<string, string> = {}, cookie?: string) =>
  app.inject({ method: 'POST', url: '/api/guests', remoteAddress, headers: { ...writeHeaders(cookie), ...headers }, payload: { nickname } })

describe('POST /api/guests rate limit', () => {
  it('rejects the 21st creation from one IP with a typed 429 while another IP still passes', async () => {
    const app = build()
    for (let i = 0; i < 20; i++) expect((await create(app, '198.51.100.1')).statusCode).toBe(201)

    const rejected = await create(app, '198.51.100.1')

    expect(rejected.statusCode).toBe(429)
    expect(rejected.json()).toEqual({ error: 'rate-limited', limit: 'guest-creation', retryAfterSeconds: expect.any(Number) })
    expect(Number(rejected.headers['retry-after'])).toBe(rejected.json().retryAfterSeconds)
    expect(rejected.body).not.toContain('198.51.100.1')
    expect((await create(app, '198.51.100.2')).statusCode).toBe(201)
  })

  it('still serves an existing session with 200 when the IP bucket is full', async () => {
    const app = build()
    const first = await create(app, '198.51.100.6')
    const cookie = cookieHeader(first)
    for (let i = 0; i < 19; i++) await create(app, '198.51.100.6')
    expect((await create(app, '198.51.100.6')).statusCode).toBe(429)

    const reused = await create(app, '198.51.100.6', 'Ana', {}, cookie)

    expect(reused.statusCode).toBe(200)
    expect(reused.json()).toMatchObject({ nickname: 'Ana' })
  })

  it('does not consume quota when the nickname is taken by a registered user', async () => {
    await database.pool.query(
      `insert into "user" (id, name, email, nickname, nickname_key, is_anonymous) values ('reg-1', 'Ñandú', 'n@example.invalid', 'Ñandú', 'ñandú', false)`,
    )
    const app = build()
    for (let i = 0; i < 25; i++) expect((await create(app, '198.51.100.7', 'Ñandú')).statusCode).toBe(409)
    expect(await consumed()).toBe(0)
    expect((await create(app, '198.51.100.7', 'Ana')).statusCode).toBe(201)
  })

  it('does not consume quota when the creation transaction fails and rolls back', async () => {
    await database.pool.query(`
      create or replace function test_fail_session() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
      drop trigger if exists test_fail_session on session;
      create trigger test_fail_session before insert on session for each row execute function test_fail_session();`)
    try {
      const app = build()
      for (let i = 0; i < 5; i++) expect((await create(app, '198.51.100.8')).statusCode).toBe(500)
      expect(await consumed()).toBe(0)
    } finally {
      await database.pool.query('drop trigger if exists test_fail_session on session')
    }
  })

  it('never creates more than 20 guests from one IP under concurrent requests', async () => {
    const app = build()
    const responses = await Promise.all(Array.from({ length: 40 }, (_, i) => create(app, '198.51.100.10', `Ana${i}`)))
    expect(responses.filter(r => r.statusCode === 201)).toHaveLength(20)
    expect(responses.filter(r => r.statusCode === 429)).toHaveLength(20)
    expect(Number((await database.pool.query('select count(*) from "user"')).rows[0].count)).toBe(20)
    expect(await consumed()).toBe(20)
  })

  it('consumes exactly one slot per successful creation', async () => {
    await create(build(), '198.51.100.9')
    expect(await consumed()).toBe(1)
  })

  it('does not spend quota on invalid nicknames or on requests that reuse an existing session', async () => {
    const app = build()
    const first = await create(app, '198.51.100.3')
    const cookie = cookieHeader(first)
    for (let i = 0; i < 25; i++) expect((await create(app, '198.51.100.3', 'Ana', {}, cookie)).statusCode).toBe(200)
    for (let i = 0; i < 25; i++) expect((await create(app, '198.51.100.3', '')).statusCode).toBe(400)
    expect((await create(app, '198.51.100.3', 'Berta')).statusCode).toBe(201)
  })

  it('stores a keyed hash, never the raw IP', async () => {
    await create(build(), '198.51.100.4')
    const { rows } = await database.pool.query('select key from rate_limit_windows')
    expect(rows).toHaveLength(1)
    expect(rows[0].key).toMatch(/^guest-creation:ip:[0-9a-f]{32}$/)
  })

  it('takes the IP from the configured proxy header only when configured', async () => {
    const trusting = build('x-real-ip')
    for (let i = 0; i < 20; i++) await create(trusting, '10.0.0.1', 'Ana', { 'x-real-ip': '203.0.113.9' })
    expect((await create(trusting, '10.0.0.1', 'Ana', { 'x-real-ip': '203.0.113.9' })).statusCode).toBe(429)
    expect((await create(trusting, '10.0.0.1', 'Ana', { 'x-real-ip': '203.0.113.10' })).statusCode).toBe(201)

    await database.pool.query('truncate rate_limit_windows')
    const plain = build()
    for (let i = 0; i < 20; i++) await create(plain, '10.0.0.1', 'Ana', { 'x-real-ip': `203.0.113.${i}` })
    expect((await create(plain, '10.0.0.1', 'Ana', { 'x-real-ip': '203.0.113.99' })).statusCode).toBe(429)
  })

  it('allows creations again once the hour window passes (injected clock)', async () => {
    let now = 100 * 3_600_000
    const app = build(undefined, () => now)
    for (let i = 0; i < 20; i++) await create(app, '198.51.100.5')
    expect((await create(app, '198.51.100.5')).statusCode).toBe(429)
    now += 3_600_000
    expect((await create(app, '198.51.100.5')).statusCode).toBe(201)
  })
})
