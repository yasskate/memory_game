import { Writable } from 'node:stream'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { loggerOptions } from '../logging'
import { connectTestDatabase } from '../integration/database'
import { WEB, cookieHeader, createIdentityApp, setCookies, writeHeaders } from '../integration/identityApp'

const database = connectTestDatabase()
afterAll(() => database.close())

beforeEach(async () => {
  await database.pool.query('truncate "user" cascade')
})

const captureLogs = () => {
  const lines: string[] = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk))
      callback()
    },
  })
  return { lines, logger: { logger: loggerOptions('trace', stream) } }
}

describe('logs with the real Better Auth handler (ADR-0018)', () => {
  it('contain no cookies, tokens, emails, nicknames or queries across success and failure paths', async () => {
    const { lines, logger } = captureLogs()
    const app = createIdentityApp(database, { logger })

    const created = await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname: 'Secreto' } })
    const cookie = cookieHeader(created)
    const cookieValue = cookie.split('=').slice(1).join('=')
    await app.inject({ method: 'GET', url: '/api/auth/get-session?token=querysecret', headers: { origin: WEB, cookie } })
    await app.inject({ method: 'PATCH', url: '/api/me', headers: writeHeaders(cookie), payload: { nickname: 'Nuevo' } })
    await app.inject({ method: 'POST', url: '/api/auth/sign-out', headers: { ...writeHeaders(cookie), origin: 'https://evil.test' }, payload: {} })
    await app.inject({ method: 'POST', url: '/api/auth/sign-in/email', headers: writeHeaders(), payload: { email: 'leak@example.com', password: 'hunter2hunter2' } })
    await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: '{"nickname": "Secreto' })
    // A failing insert: drizzle's error message carries the query and its parameters.
    await database.pool.query(`
      create or replace function test_fail_session() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
      create trigger test_fail_session before insert on session for each row execute function test_fail_session();`)
    try {
      await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname: 'Fallido' } })
    } finally {
      await database.pool.query('drop trigger test_fail_session on session')
    }
    await app.inject({ method: 'GET', url: '/api/auth/get-session', headers: { origin: WEB, cookie } })
    const { rows } = await database.pool.query('select email from "user" limit 1')

    const output = lines.join('')
    expect(output.length).toBeGreaterThan(0)
    for (const secret of [cookie, cookieValue, setCookies(created)[0]!, 'querysecret', 'leak@example.com', 'hunter2', rows[0].email, 'Secreto', 'Fallido', 'Nuevo']) {
      expect(output).not.toContain(secret)
    }
    expect(output).not.toMatch(/insert into|select .* from|update "user"|params:/i)
    expect(output).not.toMatch(/session_token/)
  })
})
