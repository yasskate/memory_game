import { sql } from 'drizzle-orm'
import { check, index, integer, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'

// See docs/architecture/multiplayer.md ("Modelo de datos").
// User ids are text until Better Auth adds its `user` table; foreign keys to it come with that migration.

export const matchMode = pgEnum('match_mode', ['solo', 'versus'])
export const difficulty = pgEnum('difficulty', ['easy', 'medium', 'hard'])
export const matchStatus = pgEnum('match_status', ['waiting', 'playing', 'finished', 'expired', 'cancelled'])
export const endReason = pgEnum('end_reason', ['completed', 'forfeit'])
export const playerOutcome = pgEnum('player_outcome', ['win', 'loss', 'draw'])

export const matches = pgTable(
  'matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Invitation code; only versus matches have one.
    code: text('code').unique(),
    mode: matchMode('mode').notNull(),
    difficulty: difficulty('difficulty').notNull(),
    status: matchStatus('status').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    totalMoves: integer('total_moves'),
    endReason: endReason('end_reason'),
    rematchOf: uuid('rematch_of'),
  },
  table => [
    index('matches_created_by_idx').on(table.createdBy),
    check('matches_versus_has_code', sql`${table.mode} = 'solo' or ${table.code} is not null`),
  ],
)

export const matchPlayers = pgTable(
  'match_players',
  {
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    seat: integer('seat').notNull(),
    // Nickname at the time of the match, so history keeps it if the player renames.
    nickname: text('nickname').notNull(),
    moves: integer('moves').notNull().default(0),
    pairs: integer('pairs').notNull().default(0),
    // Null for solo matches.
    outcome: playerOutcome('outcome'),
  },
  table => [
    primaryKey({ columns: [table.matchId, table.seat] }),
    index('match_players_user_idx').on(table.userId, table.matchId),
    check('match_players_seat', sql`${table.seat} in (0, 1)`),
  ],
)
