import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { nicknameKey } from '@memory-game/game'
import { createDatabase } from './client'
import { connectTestDatabase } from '../integration/database'

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle')
const database = connectTestDatabase()
const { pool } = database

afterAll(() => database.close())

const insertUser = async (fields: { id?: string; isAnonymous?: boolean; nicknameKey?: string | null } = {}) => {
  const id = fields.id ?? randomUUID()
  await pool.query(
    `insert into "user" (id, name, email, is_anonymous, nickname, nickname_key) values ($1, 'n', $2, $3, $4, $5)`,
    [id, `${id}@temp.invalid`, fields.isAnonymous ?? false, fields.nicknameKey ?? null, fields.nicknameKey ?? null],
  )
  return id
}

const insertMatch = async (createdBy: string | null) => {
  const id = randomUUID()
  await pool.query(
    `insert into matches (id, mode, difficulty, status, code, created_by) values ($1, 'versus', 'medium', 'waiting', $2, $3)`,
    [id, randomUUID().slice(0, 10), createdBy],
  )
  return id
}

describe('Better Auth tables and foreign keys', () => {
  beforeEach(async () => {
    await pool.query('truncate matches, "user", server_instances cascade')
  })

  it('creates the four Better Auth tables', async () => {
    const { rows } = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name in ('user', 'session', 'account', 'verification')`,
    )
    expect(rows.map(row => row.table_name).sort()).toEqual(['account', 'session', 'user', 'verification'])
  })

  it('accepts a match created by an existing user and rejects an unknown one', async () => {
    const userId = await insertUser()
    await expect(insertMatch(userId)).resolves.toBeTypeOf('string')
    await expect(insertMatch('ghost')).rejects.toThrow(/matches_created_by_user_id_fk|foreign key/)
    await expect(insertMatch(null)).resolves.toBeTypeOf('string')
  })

  it('accepts a seat for an existing user and rejects an unknown one', async () => {
    const userId = await insertUser()
    const matchId = await insertMatch(null)
    const seat = (n: number, user: string) =>
      pool.query(`insert into match_players (match_id, seat, user_id) values ($1, $2, $3)`, [matchId, n, user])

    await expect(seat(0, userId)).resolves.toBeDefined()
    await expect(seat(1, 'ghost')).rejects.toThrow(/foreign key/)
  })

  it('sets the references to null, and keeps the rows, when a user is deleted', async () => {
    const userId = await insertUser()
    const matchId = await insertMatch(userId)
    await pool.query(`insert into match_players (match_id, seat, user_id, nickname) values ($1, 0, $2, 'Ana')`, [matchId, userId])

    await pool.query(`delete from "user" where id = $1`, [userId])

    const match = await pool.query('select created_by from matches where id = $1', [matchId])
    const player = await pool.query('select user_id, nickname from match_players where match_id = $1', [matchId])
    expect(match.rows).toEqual([{ created_by: null }])
    expect(player.rows).toEqual([{ user_id: null, nickname: 'Ana' }])
  })

  it('deletes sessions and accounts with their user', async () => {
    const userId = await insertUser()
    await pool.query(
      `insert into session (id, expires_at, token, updated_at, user_id) values ('s1', now(), 't1', now(), $1)`,
      [userId],
    )
    await pool.query(
      `insert into account (id, account_id, provider_id, user_id, updated_at) values ('a1', 'x', 'anonymous', $1, now())`,
      [userId],
    )

    await pool.query(`delete from "user" where id = $1`, [userId])

    expect((await pool.query('select 1 from session')).rowCount).toBe(0)
    expect((await pool.query('select 1 from account')).rowCount).toBe(0)
  })
})

describe('nickname_key unique index', () => {
  beforeEach(async () => {
    await pool.query('truncate "user" cascade')
  })

  it('lets anonymous users share a nickname key', async () => {
    await insertUser({ isAnonymous: true, nicknameKey: 'ana' })
    await expect(insertUser({ isAnonymous: true, nicknameKey: 'ana' })).resolves.toBeTypeOf('string')
  })

  it('rejects two registered users with the same key', async () => {
    await insertUser({ isAnonymous: false, nicknameKey: 'ana' })
    await expect(insertUser({ isAnonymous: false, nicknameKey: 'ana' })).rejects.toThrow(/user_nickname_key_registered_idx/)
  })

  it('treats a missing anonymous flag as registered', async () => {
    await insertUser({ isAnonymous: false, nicknameKey: 'ana' })
    await expect(
      pool.query(`insert into "user" (id, name, email, is_anonymous, nickname_key) values ('u2', 'n', 'u2@x.invalid', null, 'ana')`),
    ).rejects.toThrow(/user_nickname_key_registered_idx/)
  })

  it('does not block an anonymous user whose key a registered user holds (the server checks that, ADR-0009)', async () => {
    await insertUser({ isAnonymous: false, nicknameKey: 'ana' })
    await expect(insertUser({ isAnonymous: true, nicknameKey: 'ana' })).resolves.toBeTypeOf('string')
  })

  it('allows many users without a nickname key', async () => {
    await insertUser({ isAnonymous: false })
    await expect(insertUser({ isAnonymous: false })).resolves.toBeTypeOf('string')
  })
})

describe('nickname keys from nicknameKey()', () => {
  beforeEach(async () => {
    await pool.query('truncate "user" cascade')
  })

  const variants: Array<[string, string, string]> = [
    ['case', 'Ana', 'ANA'],
    ['accent', 'Álvaro', 'álvaro'],
    ['tilde', 'Ñandú', 'ñandú'],
    ['composed vs decomposed', '\u00c1lvaro', 'A\u0301lvaro'],
  ]

  it.each(variants)('registered users collide on the %s variant', async (_name, first, second) => {
    expect(nicknameKey(first)).toBe(nicknameKey(second))
    await insertUser({ nicknameKey: nicknameKey(first) })
    await expect(insertUser({ nicknameKey: nicknameKey(second) })).rejects.toThrow(/user_nickname_key_registered_idx/)
  })

  it.each(variants)('guests may duplicate the %s variant', async (_name, first, second) => {
    await insertUser({ isAnonymous: true, nicknameKey: nicknameKey(first) })
    await expect(insertUser({ isAnonymous: true, nicknameKey: nicknameKey(second) })).resolves.toBeTypeOf('string')
  })
})

describe('migrating from the initial migration', () => {
  const adminUrl = process.env.DATABASE_URL as string
  const scratchName = `migration_${randomUUID().replaceAll('-', '')}`
  const scratchUrl = (() => {
    const url = new URL(adminUrl)
    url.pathname = `/${scratchName}`
    return url.toString()
  })()
  let initialOnly: string

  const withScratchDatabase = async <T>(run: (scratch: ReturnType<typeof createDatabase>) => Promise<T>) => {
    await pool.query(`create database ${scratchName}`)
    const scratch = createDatabase(scratchUrl, { maxConnections: 1 })
    try {
      return await run(scratch)
    } finally {
      await scratch.close()
      await pool.query(`drop database if exists ${scratchName} with (force)`)
    }
  }

  const folderWithOnlyTheInitialMigration = async () => {
    const folder = await mkdtemp(join(tmpdir(), 'memo-migrations-'))
    await cp(migrationsFolder, folder, { recursive: true })
    const journalPath = join(folder, 'meta/_journal.json')
    const journal = JSON.parse(await readFile(journalPath, 'utf8'))
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx === 0)
    await writeFile(journalPath, JSON.stringify(journal))
    return folder
  }

  beforeEach(async () => {
    initialOnly = await folderWithOnlyTheInitialMigration()
    return async () => {
      await rm(initialOnly, { recursive: true, force: true })
    }
  })

  afterAll(async () => {
    await pool.query(`drop database if exists ${scratchName} with (force)`)
  })

  it('keeps the existing matches, seats and deletion log', async () => {
    await withScratchDatabase(async scratch => {
      await migrate(scratch.db, { migrationsFolder: initialOnly })
      const matchId = randomUUID()
      await scratch.pool.query(
        `insert into matches (id, mode, difficulty, status, code, created_by) values ($1, 'versus', 'easy', 'finished', 'abc', null)`,
        [matchId],
      )
      await scratch.pool.query(`insert into match_players (match_id, seat, user_id, nickname) values ($1, 0, null, 'Ana')`, [matchId])
      await scratch.pool.query(`insert into deletion_log (user_id) values ('gone')`)

      await migrate(scratch.db, { migrationsFolder })

      expect((await scratch.pool.query('select id from matches')).rows).toEqual([{ id: matchId }])
      expect((await scratch.pool.query('select nickname from match_players')).rows).toEqual([{ nickname: 'Ana' }])
      expect((await scratch.pool.query('select user_id from deletion_log')).rows).toEqual([{ user_id: 'gone' }])
    })
  })

  const orphanCases = [
    {
      name: 'matches.created_by',
      insert: async (scratch: ReturnType<typeof createDatabase>, matchId: string) =>
        scratch.pool.query(
          `insert into matches (id, mode, difficulty, status, code, created_by) values ($1, 'versus', 'easy', 'finished', 'abc', 'ghost')`,
          [matchId],
        ),
      read: `select created_by as ref from matches`,
    },
    {
      name: 'match_players.user_id',
      insert: async (scratch: ReturnType<typeof createDatabase>, matchId: string) => {
        await scratch.pool.query(
          `insert into matches (id, mode, difficulty, status, code) values ($1, 'versus', 'easy', 'finished', 'abc')`,
          [matchId],
        )
        await scratch.pool.query(`insert into match_players (match_id, seat, user_id) values ($1, 0, 'ghost')`, [matchId])
      },
      read: `select user_id as ref from match_players`,
    },
  ]

  it.each(orphanCases)('fails on an orphan $name alone, leaving data and schema as they were', async orphan => {
    await withScratchDatabase(async scratch => {
      await migrate(scratch.db, { migrationsFolder: initialOnly })
      await orphan.insert(scratch, randomUUID())

      await expect(migrate(scratch.db, { migrationsFolder })).rejects.toThrow()

      expect((await scratch.pool.query(orphan.read)).rows).toEqual([{ ref: 'ghost' }])
      const tables = await scratch.pool.query(`select 1 from information_schema.tables where table_name = 'user'`)
      expect(tables.rowCount).toBe(0)
    })
  })
})
