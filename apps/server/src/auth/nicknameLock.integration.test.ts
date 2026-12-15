import { nicknameKey } from '@memory-game/game'
import { sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { connectTestDatabase } from '../integration/database'
import { cookieHeader, createIdentityApp, writeHeaders } from '../integration/identityApp'
import { lockNickname } from './nicknameLock'

const database = connectTestDatabase()
afterAll(() => database.close())

beforeEach(async () => {
  await database.pool.query('truncate "user" cascade')
})

type App = ReturnType<typeof createIdentityApp>

/**
 * Every code path that writes a nickname is listed here, and every entry must serialize with the others
 * on the nickname key (adjustment 10). PHASE 7: add the registered-user sign-up to this list; the tests
 * below then prove it takes the same lock and checks for collisions under it.
 */
const writers: { name: string; write: (app: App, nickname: string) => Promise<{ statusCode: number; json: () => unknown }> }[] = [
  {
    name: 'guest creation',
    write: (app, nickname) =>
      app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname } }),
  },
  {
    name: 'nickname edit',
    write: async (app, nickname) => {
      const created = await app.inject({ method: 'POST', url: '/api/guests', headers: writeHeaders(), payload: { nickname: 'Temporal' } })
      return app.inject({
        method: 'PATCH',
        url: '/api/me',
        headers: writeHeaders(cookieHeader(created)),
        payload: { nickname },
      })
    },
  },
]

const settledWithin = async (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))])

/** A registered-user write racing the writer: holds the lock for the nickname, inserts, then commits when told to. */
const holdLock = (nickname: string) => {
  let locked!: () => void
  let commit!: () => void
  const acquired = new Promise<void>(resolve => (locked = resolve))
  const gate = new Promise<void>(resolve => (commit = resolve))
  const done = database.db.transaction(async tx => {
    await lockNickname(tx, nicknameKey(nickname))
    locked()
    await gate
    await tx.execute(
      sql`insert into "user" (id, name, email, nickname, nickname_key, is_anonymous)
          values ('reg-1', 'x', 'reg-1@example.invalid', ${nickname}, ${nicknameKey(nickname)}, false)`,
    )
  })
  return { acquired, commit, done }
}

describe.each(writers)('nickname lock: $name', ({ write }) => {
  it('waits for a concurrent writer of the same key, then sees its registered user and answers 409', async () => {
    const app = createIdentityApp(database)
    const other = holdLock('Ñandú')
    await other.acquired

    const racing = write(app, 'ÑANDÚ')
    expect(await settledWithin(racing, 300)).toBe(false)

    other.commit()
    await other.done
    const response = await racing

    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({ error: 'nickname-taken' })
    expect((await database.pool.query(`select count(*)::int as n from "user" where nickname_key = 'ñandú'`)).rows[0].n).toBe(1)
  })

  it('does not block writers of other nicknames', async () => {
    const app = createIdentityApp(database)
    const other = holdLock('Ñandú')
    await other.acquired

    const response = await write(app, 'Otro')

    expect(response.statusCode).toBeLessThan(300)
    other.commit()
    await other.done
  })
})

describe('lockNickname', () => {
  it('is released when the transaction ends, whether it commits or fails', async () => {
    await expect(
      database.db.transaction(async tx => {
        await lockNickname(tx, 'ana')
        throw new Error('rollback')
      }),
    ).rejects.toThrow('rollback')

    const second = await Promise.race([
      database.db.transaction(tx => lockNickname(tx, 'ana')).then(() => 'acquired'),
      new Promise(resolve => setTimeout(() => resolve('blocked'), 2000)),
    ])
    expect(second).toBe('acquired')
  })
})
