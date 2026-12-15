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
