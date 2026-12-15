import { nicknameKey } from '@memory-game/game'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { anonymous } from 'better-auth/plugins'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import * as schema from './schema'

const database = connectTestDatabase()
afterAll(() => database.close())

// Proof of concept for plan blocker 3: the pinned library over this schema, through its server API only.
// `transaction: true` is required: without it the adapter's transaction() runs without BEGIN and does not roll back.
const auth = betterAuth({
  secret: 'integration-test-secret-0123456789abcdef',
  baseURL: 'http://localhost:3000',
  database: drizzleAdapter(database.db, { provider: 'pg', schema, transaction: true }),
  user: {
    additionalFields: {
      // Property names of src/db/schema.ts: the Drizzle adapter finds columns by them.
      nickname: { type: 'string', required: false, input: false },
      nicknameKey: { type: 'string', required: false, input: false },
    },
  },
  plugins: [anonymous()],
})

beforeEach(async () => {
  await database.pool.query('truncate "user" cascade')
})

describe('better-auth 1.7.30 over the schema', () => {
  it('creates an anonymous user and session and reads the session back', async () => {
    const { headers, response } = await auth.api.signInAnonymous({ returnHeaders: true })
    expect(response?.user.id).toBeTypeOf('string')

    const cookie = (headers.getSetCookie?.() ?? []).map(value => value.split(';')[0]).join('; ')
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })

    expect(session?.user.id).toBe(response?.user.id)
    expect(session?.user).toMatchObject({ isAnonymous: true })
    const { rows } = await database.pool.query('select is_anonymous, nickname, nickname_key from "user"')
    expect(rows).toEqual([{ is_anonymous: true, nickname: null, nickname_key: null }])
    expect((await database.pool.query('select 1 from session')).rowCount).toBe(1)
  })

  it('writes nickname and nicknameKey through the adapter after creation', async () => {
    const { response } = await auth.api.signInAnonymous({ returnHeaders: true })
    const ctx = await auth.$context
    await ctx.internalAdapter.updateUser(response!.user.id, { nickname: 'Álvaro', nicknameKey: nicknameKey('Álvaro') })

    const { rows } = await database.pool.query('select nickname, nickname_key from "user"')
    expect(rows).toEqual([{ nickname: 'Álvaro', nickname_key: 'álvaro' }])
  })
})

describe('setting the nickname at creation (blocker 3)', () => {
  it('is ignored when sent in the body of signInAnonymous, even with input: true', async () => {
    const withInput = betterAuth({
      secret: 'integration-test-secret-0123456789abcdef',
      baseURL: 'http://localhost:3000',
      database: drizzleAdapter(database.db, { provider: 'pg', schema, transaction: true }),
      user: { additionalFields: { nickname: { type: 'string', required: false, input: true } } },
      plugins: [anonymous()],
    })

    await withInput.api.signInAnonymous({ body: { nickname: 'Ana' } as never })

    expect((await database.pool.query('select nickname from "user"')).rows).toEqual([{ nickname: null }])
  })

  it('works in one transaction through the adapter: user with nickname, anonymous flag and session', async () => {
    const ctx = await auth.$context
    const created = await ctx.adapter.transaction(async trx => {
      const user = await trx.create<Record<string, unknown>>({
        model: 'user',
        data: {
          name: 'Anonymous',
          email: 'temp@anon.invalid',
          emailVerified: false,
          isAnonymous: true,
          nickname: 'Álvaro',
          nicknameKey: nicknameKey('Álvaro'),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      })
      await trx.create({
        model: 'session',
        data: {
          userId: user.id,
          token: 'tok',
          expiresAt: new Date(Date.now() + 1000),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      })
      return user
    })

    expect(created.nickname).toBe('Álvaro')
    const { rows } = await database.pool.query('select nickname_key from "user"')
    expect(rows).toEqual([{ nickname_key: 'álvaro' }])
    expect((await database.pool.query('select 1 from session')).rowCount).toBe(1)
  })

  it('rolls the user back when a later step of the transaction fails', async () => {
    const ctx = await auth.$context
    await expect(
      ctx.adapter.transaction(async trx => {
        await trx.create({
          model: 'user',
          data: { name: 'A', email: 'rb@anon.invalid', emailVerified: false, createdAt: new Date(), updatedAt: new Date() },
        })
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    expect((await database.pool.query('select 1 from "user"')).rowCount).toBe(0)
  })
})
