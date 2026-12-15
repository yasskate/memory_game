import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { API, WEB, cookieHeader, createIdentityApp, flakyReads, sessionCookie, setCookies, writeHeaders } from '../integration/identityApp'

const database = connectTestDatabase()
afterAll(() => database.close())

const DAY = 86_400_000
const SESSION_SECONDS = 184 * 86_400

beforeEach(async () => {
  await database.pool.query('truncate "user" cascade')
})

const createGuest = (app: ReturnType<typeof createIdentityApp>, nickname: string, cookie?: string) =>
  app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(cookie), payload: { nickname } })

const getSession = (app: ReturnType<typeof createIdentityApp>, cookie?: string) =>
  app.inject({
    method: 'GET',
    url: '/api/auth/get-session',
    headers: { origin: WEB, ...(cookie && { cookie }) },
  })

const count = async (table: string) => Number((await database.pool.query(`select count(*) from "${table}"`)).rows[0].count)

const registeredUser = (nickname: string, key = nickname.normalize('NFC').toLowerCase()) =>
  database.pool.query(
    `insert into "user" (id, name, email, nickname, nickname_key, is_anonymous) values ($1, $2, $3, $2, $4, false)`,
    [`reg-${key}`, nickname, `${key}@example.invalid`, key],
  )

describe('POST /api/guests', () => {
  it('creates the guest atomically and answers 201 with the public identity only', async () => {
    const app = createIdentityApp(database)

    const response = await createGuest(app, '  Álvaro ')

    expect(response.statusCode).toBe(201)
    const body = response.json()
    expect(body).toEqual({ id: expect.any(String), nickname: 'Álvaro', isGuest: true })
    const { rows } = await database.pool.query('select id, name, email, is_anonymous, nickname, nickname_key from "user"')
    expect(rows).toEqual([
      expect.objectContaining({ id: body.id, is_anonymous: true, nickname: 'Álvaro', nickname_key: 'álvaro' }),
    ])
    expect(await count('session')).toBe(1)
    const { rows: sessions } = await database.pool.query('select token from session')
    expect(response.body).not.toContain(sessions[0].token)
    expect(response.body).not.toContain(rows[0].email)
    expect(response.headers['access-control-allow-origin']).toBe(WEB)
    expect(response.headers['access-control-allow-credentials']).toBe('true')
  })

  it('sets the session cookie with the attributes of ADR-0010 and a 184 day lifetime', async () => {
    const response = await createGuest(createIdentityApp(database), 'Ana')

    const cookies = setCookies(response)
    expect(cookies).toHaveLength(1)
    const cookie = sessionCookie(response)
    expect(cookie).toMatch(/^__Secure-better-auth\.session_token=/)
    const attributes = cookie.split(';').slice(1).map(part => part.trim().toLowerCase())
    expect(attributes).toEqual(expect.arrayContaining(['httponly', 'secure', 'samesite=lax', 'path=/', `max-age=${SESSION_SECONDS}`]))
    expect(attributes.some(attribute => attribute.startsWith('domain'))).toBe(false)
    const { rows } = await database.pool.query('select expires_at from session')
    const lifetime = new Date(rows[0].expires_at).getTime() - Date.now()
    expect(Math.abs(lifetime - SESSION_SECONDS * 1000)).toBeLessThan(60_000)
  })

  it('drops Secure and the prefix only in the development configuration', async () => {
    const response = await createGuest(createIdentityApp(database, { secureCookies: false }), 'Ana')

    const cookie = sessionCookie(response)
    expect(cookie).toMatch(/^better-auth\.session_token=/)
    expect(cookie.toLowerCase()).not.toContain('secure')
    expect(cookie.toLowerCase()).toContain('httponly')
    expect(cookie.toLowerCase()).toContain('samesite=lax')
  })

  it('recovers the identity through get-session with the cookie, also after the app is rebuilt', async () => {
    const created = await createGuest(createIdentityApp(database), 'Ñandú')
    const cookie = cookieHeader(created)

    const rebuilt = createIdentityApp(database)
    const response = await getSession(rebuilt, cookie)

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(created.json())
    expect(response.json()).toEqual({ id: created.json().id, nickname: 'Ñandú', isGuest: true })
    expect(response.body).not.toMatch(/token|email|session/i)
  })

  it('allows several guests to share a nickname', async () => {
    const app = createIdentityApp(database)

    const first = await createGuest(app, 'Ana')
    const second = await createGuest(app, 'ana')

    expect([first.statusCode, second.statusCode]).toEqual([201, 201])
    expect(first.json().id).not.toBe(second.json().id)
    expect(await count('user')).toBe(2)
  })

  it('answers 400 for invalid nicknames and bodies without creating anything', async () => {
    const app = createIdentityApp(database)

    for (const payload of [{ nickname: 'ab' }, { nickname: 'Admin' }, { nickname: 'has space' }, { nickname: 7 }, {}]) {
      const response = await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: 'invalid-request' })
    }
    const malformed = await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: '{nope' })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json()).toEqual({ error: 'invalid-request' })
    expect(await count('user')).toBe(0)
  })

  it('returns the existing identity, creating nothing, when the request already has a valid session', async () => {
    const app = createIdentityApp(database)
    const first = await createGuest(app, 'Ana')
    const cookie = cookieHeader(first)

    const again = await createGuest(app, 'Otro', cookie)

    expect(again.statusCode).toBe(200)
    expect(again.json()).toEqual(first.json())
    expect(await count('user')).toBe(1)
    expect(await count('session')).toBe(1)
  })

  it('gives each of two concurrent requests without a session its own identity', async () => {
    const app = createIdentityApp(database)

    const responses = await Promise.all([createGuest(app, 'Ana'), createGuest(app, 'Ana')])

    expect(responses.map(response => response.statusCode)).toEqual([201, 201])
    expect(new Set(responses.map(response => response.json().id)).size).toBe(2)
    expect(await count('user')).toBe(2)
    expect(await count('session')).toBe(2)
  })

  it('creates one identity when two concurrent requests carry the same session', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    const responses = await Promise.all([createGuest(app, 'Luis', cookie), createGuest(app, 'Luis', cookie)])

    expect(responses.map(response => response.statusCode)).toEqual([200, 200])
    expect(await count('user')).toBe(1)
  })

  describe('when a step of the transaction fails', () => {
    beforeEach(async () => {
      await database.pool.query(`
        create or replace function test_fail_session() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
        drop trigger if exists test_fail_session on session;
        create trigger test_fail_session before insert on session for each row execute function test_fail_session();`)
    })
    afterAll(async () => {
      await database.pool.query('drop trigger if exists test_fail_session on session')
    })

    it('leaves no user and no session behind, and answers 500 without internals or a cookie', async () => {
      const response = await createGuest(createIdentityApp(database), 'Ana')

      expect(response.statusCode).toBe(500)
      expect(response.json()).toEqual({ error: 'internal-error' })
      expect(setCookies(response)).toEqual([])
      expect(await count('user')).toBe(0)
      expect(await count('session')).toBe(0)
      await database.pool.query('drop trigger test_fail_session on session')
    })
  })
})

describe('collision with registered users', () => {
  it.each([
    ['same case', 'Ñandú'],
    ['upper case', 'ÑANDÚ'],
    ['lower case', 'ñandú'],
    ['decomposed form', 'Ñandú'],
  ])('rejects a guest with a registered nickname (%s) and stores nothing', async (_name, nickname) => {
    await registeredUser('Ñandú')
    const app = createIdentityApp(database)

    const response = await createGuest(app, nickname)

    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({ error: 'nickname-taken' })
    expect(setCookies(response)).toEqual([])
    expect(await count('user')).toBe(1)
    expect(await count('session')).toBe(0)
  })

  it('treats guests as not reserving nicknames', async () => {
    const app = createIdentityApp(database)
    await createGuest(app, 'Ana')

    const response = await app.inject({ method: 'GET', url: '/api/nicknames/ana/availability', headers: { 'x-protocol-version': '1' } })

    expect(response.json()).toEqual({ available: true })
  })
})

describe('GET /api/nicknames/:nickname/availability', () => {
  const availability = (app: ReturnType<typeof createIdentityApp>, nickname: string) =>
    app.inject({
      method: 'GET',
      url: `/api/nicknames/${encodeURIComponent(nickname)}/availability`,
      headers: { 'x-protocol-version': '1', origin: WEB },
    })

  it('answers whether a registered user has the nickname, in any case or normalization form', async () => {
    await registeredUser('Ñandú')
    const app = createIdentityApp(database)

    expect((await availability(app, 'Libre')).json()).toEqual({ available: true })
    for (const taken of ['Ñandú', 'ÑANDÚ', 'Ñandú']) {
      const response = await availability(app, taken)
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({ available: false })
    }
  })

  it('answers 400 for invalid or reserved nicknames and requires the protocol version', async () => {
    const app = createIdentityApp(database)

    for (const nickname of ['ab', 'Admin', 'a b c']) {
      const response = await availability(app, nickname)
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: 'invalid-request' })
    }
    const noVersion = await app.inject({ method: 'GET', url: '/api/nicknames/Ana/availability' })
    expect(noVersion.statusCode).toBe(426)
  })
})

describe('GET /api/auth/get-session', () => {
  it('answers 200 with null without a cookie, with a tampered cookie or with a stranger secret', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    const [name, value] = cookie.split('=') as [string, string]

    for (const header of [undefined, `${name}=garbage`, `${name}=${value.slice(0, -4)}AAAA`, `${name}=`]) {
      const response = await getSession(app, header)
      expect(response.statusCode).toBe(200)
      expect(response.json()).toBeNull()
    }
  })

  it('answers null once the session has expired and does not recover it', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query(`update session set expires_at = now() - interval '1 second'`)

    const response = await getSession(app, cookie)

    expect(response.json()).toBeNull()
    expect(setCookies(response).every(value => /max-age=0/i.test(value))).toBe(true)
  })

  it('renews the session by use: past one day the expiry slides to 184 days and a fresh cookie is sent', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query(
      // Better Auth derives the session's start from expires_at - expiresIn.
      `update session set expires_at = now() + interval '100 days'`,
    )

    const response = await getSession(app, cookie)

    expect(response.json()).toMatchObject({ nickname: 'Ana' })
    const { rows } = await database.pool.query('select expires_at from session')
    const lifetime = new Date(rows[0].expires_at).getTime() - Date.now()
    expect(Math.abs(lifetime - SESSION_SECONDS * 1000)).toBeLessThan(60_000)
    expect(sessionCookie(response)).toContain(`Max-Age=${SESSION_SECONDS}`)
    expect(response.headers['access-control-allow-origin']).toBe(WEB)
    expect(response.headers['cache-control']).toMatch(/no-store/)
  })

  it('does not renew a session used within the last day', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query(`update session set expires_at = now() + interval '184 days' - interval '1 hour'`)

    const response = await getSession(app, cookie)

    expect(setCookies(response)).toEqual([])
    const { rows } = await database.pool.query(`select expires_at < now() + interval '184 days' as unchanged from session`)
    expect(rows[0].unchanged).toBe(true)
  })

  it('needs no protocol version (Better Auth routes are exempt)', async () => {
    expect((await getSession(createIdentityApp(database))).statusCode).toBe(200)
  })
})

describe('PATCH /api/me', () => {
  const patch = (app: ReturnType<typeof createIdentityApp>, nickname: unknown, cookie?: string) =>
    app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname } })

  it('changes the nickname and its key for the authenticated guest and answers the identity', async () => {
    const app = createIdentityApp(database)
    const created = await createGuest(app, 'Ana')

    const response = await patch(app, ' Álvaro', cookieHeader(created))

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ id: created.json().id, nickname: 'Álvaro', isGuest: true })
    const { rows } = await database.pool.query('select nickname, nickname_key from "user"')
    expect(rows).toEqual([{ nickname: 'Álvaro', nickname_key: 'álvaro' }])
    expect((await getSession(app, cookieHeader(created))).json()).toEqual(response.json())
  })

  it('answers 401 without a session or with an expired one', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    const none = await patch(app, 'Luis')
    expect(none.statusCode).toBe(401)
    expect(none.json()).toEqual({ error: 'unauthorized' })

    await database.pool.query(`update session set expires_at = now() - interval '1 second'`)
    expect((await patch(app, 'Luis', cookie)).statusCode).toBe(401)
    expect((await database.pool.query('select nickname from "user"')).rows).toEqual([{ nickname: 'Ana' }])
  })

  it('answers 409 for a registered nickname and 400 for an invalid one, changing nothing', async () => {
    await registeredUser('Ñandú')
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    const taken = await patch(app, 'ÑANDÚ', cookie)
    expect(taken.statusCode).toBe(409)
    expect(taken.json()).toEqual({ error: 'nickname-taken' })
    const invalid = await patch(app, 'x', cookie)
    expect(invalid.statusCode).toBe(400)
    expect((await database.pool.query(`select nickname from "user" where is_anonymous`)).rows).toEqual([{ nickname: 'Ana' }])
  })

  it('rejects the write without the web Origin before touching anything', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers: { ...writeHeaders(cookie), origin: 'https://evil.test' },
      payload: { nickname: 'Luis' },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'forbidden-origin' })
  })
})

describe('the Better Auth mount under /api/auth/*', () => {
  const signOut = (app: ReturnType<typeof createIdentityApp>, cookie: string, origin: string | null = WEB) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/sign-out',
      headers: { 'content-type': 'application/json', ...(origin && { origin }), cookie },
      payload: {},
    })

  it('signs out through the real handler, keeping every Set-Cookie and the CORS headers', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    const response = await signOut(app, cookie)

    expect(response.statusCode).toBe(200)
    const cookies = setCookies(response)
    expect(cookies.length).toBeGreaterThanOrEqual(2)
    expect(cookies.every(value => /max-age=0/i.test(value))).toBe(true)
    expect(cookies.some(value => value.startsWith('__Secure-better-auth.session_token='))).toBe(true)
    expect(response.headers['access-control-allow-origin']).toBe(WEB)
    expect(response.headers['access-control-allow-credentials']).toBe('true')
    expect(response.headers.vary).toContain('Origin')
    expect(await count('session')).toBe(0)
    expect((await getSession(app, cookie)).json()).toBeNull()
  })

  it('rejects a sign-out without the web Origin or from another origin, and keeps the session', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    for (const origin of [null, 'https://evil.test', API]) {
      const response = await signOut(app, cookie, origin)
      expect(response.statusCode).toBe(403)
      expect(response.json()).toEqual({ error: 'forbidden-origin' })
    }
    expect(await count('session')).toBe(1)
  })

  it.each([
    ['POST', '/api/auth/sign-in/anonymous'],
    ['POST', '/api/auth/delete-anonymous-user'],
    ['POST', '/api/auth/sign-up/email'],
    ['POST', '/api/auth/sign-in/email'],
    ['POST', '/api/auth/delete-user'],
    ['POST', '/api/auth/update-user'],
    ['POST', '/api/auth/change-email'],
    ['POST', '/api/auth/change-password'],
    ['POST', '/api/auth/revoke-sessions'],
    ['POST', '/api/auth/guests/create'],
    ['POST', '/api/auth/guests/nickname'],
    ['GET', '/api/auth/guests/session'],
    ['GET', '/api/auth/list-sessions'],
    ['GET', '/api/auth/ok'],
    ['GET', '/api/auth/error'],
    ['GET', '/api/auth/delete-user/callback'],
  ])('does not expose %s %s', async (method, url) => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    const response = await app.inject({
      method: method as 'GET',
      url,
      headers: { 'content-type': 'application/json', origin: WEB, cookie },
      ...(method === 'POST' && { payload: { nickname: 'Hacker' } }),
    })

    expect(response.statusCode).toBe(404)
    expect(await count('user')).toBe(1)
    expect(await count('session')).toBe(1)
  })
})

describe('a failed session read is not "no session"', () => {
  it('POST /api/guests answers 5xx, creates nothing and sets no cookie; the original identity survives', async () => {
    const flaky = flakyReads(database)
    const app = createIdentityApp(database, { db: flaky.db })
    const created = await createGuest(app, 'Ana')
    const cookie = cookieHeader(created)

    flaky.failNextRead()
    const response = await createGuest(app, 'Otro', cookie)

    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual({ error: 'internal-error' })
    expect(setCookies(response)).toEqual([])
    expect(await count('user')).toBe(1)
    expect(await count('session')).toBe(1)
    expect((await getSession(app, cookie)).json()).toEqual(created.json())
  })

  it('PATCH /api/me answers 5xx, not 401, and changes nothing', async () => {
    const flaky = flakyReads(database)
    const app = createIdentityApp(database, { db: flaky.db })
    const cookie = cookieHeader(await createGuest(app, 'Ana'))

    flaky.failNextRead()
    const response = await app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'Luis' } })

    expect(response.statusCode).toBe(500)
    expect(setCookies(response)).toEqual([])
    expect((await database.pool.query('select nickname from "user"')).rows).toEqual([{ nickname: 'Ana' }])
  })
})

describe('sliding renewal on the write routes', () => {
  const nearlyStale = () => database.pool.query(`update session set expires_at = now() + interval '100 days'`)
  const expiryMatchesCookie = async (response: Parameters<typeof sessionCookie>[0]) => {
    expect(sessionCookie(response)).toContain(`Max-Age=${SESSION_SECONDS}`)
    const { rows } = await database.pool.query('select expires_at from session')
    expect(Math.abs(new Date(rows[0].expires_at).getTime() - Date.now() - SESSION_SECONDS * 1000)).toBeLessThan(60_000)
  }

  it('a repeated POST /api/guests renews the session and re-sends the cookie', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await nearlyStale()

    const again = await createGuest(app, 'Ana', cookie)

    expect(again.statusCode).toBe(200)
    await expiryMatchesCookie(again)
    expect(await count('user')).toBe(1)
  })

  it('a successful PATCH /api/me renews the session and re-sends the cookie', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await nearlyStale()

    const response = await app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'Luis' } })

    expect(response.statusCode).toBe(200)
    await expiryMatchesCookie(response)
  })

  it('a PATCH that fails with 409 neither renews the session nor sends a cookie: expiry and cookie stay consistent', async () => {
    await registeredUser('Ñandú')
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await nearlyStale()
    const before = (await database.pool.query('select expires_at from session')).rows[0].expires_at

    const response = await app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'ÑANDÚ' } })

    expect(response.statusCode).toBe(409)
    expect(setCookies(response)).toEqual([])
    expect((await database.pool.query('select expires_at from session')).rows[0].expires_at).toEqual(before)
  })
})

describe('PATCH /api/me for registered users', () => {
  it('answers 403 forbidden until phase 7 defines their rules', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query('update "user" set is_anonymous = false')

    const response = await app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'Luis' } })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'forbidden' })
    expect((await database.pool.query('select nickname from "user"')).rows).toEqual([{ nickname: 'Ana' }])
  })
})

describe('renewal is part of the write', () => {
  const nearlyStale = () => database.pool.query(`update session set expires_at = now() + interval '100 days'`)
  const patch = (app: ReturnType<typeof createIdentityApp>, cookie: string) =>
    app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'Luis' } })

  it('PATCH /api/me does not commit the nickname when the renewal fails: 500, no cookie, nothing changed', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await nearlyStale()
    await database.pool.query(`
      create or replace function test_fail_session_update() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
      create trigger test_fail_session_update before update on session for each row execute function test_fail_session_update();`)
    try {
      const response = await patch(app, cookie)

      expect(response.statusCode).toBe(500)
      expect(setCookies(response)).toEqual([])
      expect((await database.pool.query('select nickname, nickname_key from "user"')).rows).toEqual([{ nickname: 'Ana', nickname_key: 'ana' }])
    } finally {
      await database.pool.query('drop trigger test_fail_session_update on session')
    }
  })

  /** Holds the session row, as a concurrent sign-out would, until `signOut()` deletes it and commits. */
  const holdSessionRow = async () => {
    const client = await database.pool.connect()
    await client.query('begin')
    await client.query('select 1 from session for update')
    return {
      signOut: async () => {
        await client.query('delete from session')
        await client.query('commit')
        client.release()
      },
    }
  }
  const settledWithin = (promise: Promise<unknown>, ms: number) =>
    Promise.race([promise.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))])

  it.each([[false], [true]])('PATCH /api/me for a session deleted after the read (renewal due: %s) rolls back and answers 401', async due => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    if (due) await nearlyStale()
    const held = await holdSessionRow()

    const racing = patch(app, cookie)
    expect(await settledWithin(racing, 300)).toBe(false)
    await held.signOut()
    const response = await racing

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'unauthorized' })
    expect(setCookies(response)).toEqual([])
    expect((await database.pool.query('select nickname from "user"')).rows).toEqual([{ nickname: 'Ana' }])
  })

  it.each([[false], [true]])('a repeated POST /api/guests for a session deleted after the read (renewal due: %s) answers 401, not the old identity', async due => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    if (due) await nearlyStale()
    const held = await holdSessionRow()

    const racing = createGuest(app, 'Ana', cookie)
    expect(await settledWithin(racing, 300)).toBe(false)
    await held.signOut()
    const response = await racing

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'unauthorized' })
    expect(setCookies(response)).toEqual([])
    expect(await count('session')).toBe(0)
  })

  /** Holds the session row until the session has expired in the holding transaction itself, then commits. */
  const holdUntilExpired = async () => {
    const client = await database.pool.connect()
    await client.query('begin')
    await client.query('select 1 from session for update')
    return {
      expire: async () => {
        await client.query(`update session set expires_at = now() - interval '1 second'`)
        await client.query('commit')
        client.release()
      },
    }
  }

  it('PATCH /api/me for a session that expires while waiting for the row lock answers 401 and changes nothing', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query(`update session set expires_at = now() + interval '5 seconds'`)
    const held = await holdUntilExpired()

    const racing = patch(app, cookie)
    expect(await settledWithin(racing, 300)).toBe(false)
    await held.expire()
    const response = await racing

    expect(response.statusCode).toBe(401)
    expect(setCookies(response)).toEqual([])
    expect((await database.pool.query('select nickname from "user"')).rows).toEqual([{ nickname: 'Ana' }])
    const { rows } = await database.pool.query('select expires_at < now() as expired from session')
    expect(rows).toEqual([{ expired: true }])
  })

  it('a repeated POST /api/guests for a session that expires while waiting for the row lock answers 401 and does not renew it', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query(`update session set expires_at = now() + interval '5 seconds'`)
    const held = await holdUntilExpired()

    const racing = createGuest(app, 'Ana', cookie)
    expect(await settledWithin(racing, 300)).toBe(false)
    await held.expire()
    const response = await racing

    expect(response.statusCode).toBe(401)
    expect(setCookies(response)).toEqual([])
    const { rows } = await database.pool.query('select expires_at < now() as expired from session')
    expect(rows).toEqual([{ expired: true }])
  })

  it('GET get-session for a session that expires while waiting for the row lock answers null, clears the cookie and does not renew', async () => {
    const app = createIdentityApp(database)
    const cookie = cookieHeader(await createGuest(app, 'Ana'))
    await database.pool.query(`update session set expires_at = now() + interval '5 seconds'`)
    const held = await holdUntilExpired()

    const racing = getSession(app, cookie)
    expect(await settledWithin(racing, 300)).toBe(false)
    await held.expire()
    const response = await racing

    expect(response.statusCode).toBe(200)
    expect(response.json()).toBeNull()
    expect(setCookies(response).length).toBeGreaterThan(0)
    expect(setCookies(response).every(value => /max-age=0/i.test(value))).toBe(true)
    expect((await database.pool.query('select expires_at < now() as expired from session')).rows).toEqual([{ expired: true }])
  })

  it('GET get-session on a transient database error answers null without clearing the cookie, and recovers', async () => {
    const flaky = flakyReads(database)
    const app = createIdentityApp(database, { db: flaky.db })
    const created = await createGuest(app, 'Ana')
    const cookie = cookieHeader(created)

    flaky.failNextRead()
    const response = await getSession(app, cookie)

    expect(response.json()).toBeNull()
    expect(setCookies(response)).toEqual([])
    expect((await getSession(app, cookie)).json()).toEqual(created.json())
  })
})
