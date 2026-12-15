import { afterAll, describe, expect, it } from 'vitest'
import { buildApp } from '../app'
import { connectTestDatabase } from './database'

const database = connectTestDatabase()

afterAll(() => database.close())

describe('GET /health against Postgres', () => {
  it('answers 200 when the real database is reachable', async () => {
    const app = buildApp({ checkDatabase: database.ping, version: 'dev', webOrigin: 'https://web.test' })

    const response = await app.inject({ method: 'GET', url: '/health' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ status: 'ok', version: 'dev' })
  })

  it('has the migrated tables', async () => {
    const { rows } = await database.pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    )

    expect(rows.map(row => row.table_name)).toEqual(
      expect.arrayContaining(['deletion_log', 'match_players', 'matches', 'server_instances']),
    )
  })
})
