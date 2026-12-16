import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

// Data model from ADR-0012. User ids are text (Better Auth's); matches.created_by and
// match_players.user_id reference `user` with on delete set null (ADR-0017).

export const matchMode = pgEnum('match_mode', ['solo', 'versus'])
export const difficulty = pgEnum('difficulty', ['easy', 'medium', 'hard'])
export const matchStatus = pgEnum('match_status', ['waiting', 'playing', 'finished', 'expired', 'cancelled'])
export const endReason = pgEnum('end_reason', ['completed', 'forfeit'])
export const forfeitCause = pgEnum('forfeit_cause', ['disconnect', 'leave', 'inactivity'])
export const cancelReason = pgEnum('cancel_reason', [
  'server-update',
  'both-absent',
  'owner-lost',
  'persistence-failure',
  'user-deleted',
  'creator-cancelled',
])
export const playerOutcome = pgEnum('player_outcome', ['win', 'loss', 'draw'])
export const deletedKind = pgEnum('deleted_kind', ['guest', 'player'])

const timestamptz = (name: string) => timestamp(name, { withTimezone: true })

// Better Auth tables (better-auth 1.7.30, anonymous plugin), as its CLI generates them for Drizzle
// (`npx auth generate`), except that timestamps are timestamptz like the rest of the schema.
// Keep the property names: the Drizzle adapter finds columns by them.

export const user = pgTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    // The anonymous plugin fills it with a generated address that is never shown or mailed.
    email: text('email').notNull().unique(),
    emailVerified: boolean('email_verified').default(false).notNull(),
    image: text('image'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
    // The anonymous plugin's flag (nullable there; the index treats null as not anonymous).
    isAnonymous: boolean('is_anonymous').default(false),
    // Chosen display name (ADR-0009). Nullable because the plugin creates the user before any nickname exists.
    nickname: text('nickname'),
    // NFC + lowercase of nickname, computed by nicknameKey() in @memory-game/game; never depends on collation.
    nicknameKey: text('nickname_key'),
    // Durable "last seen" for guest deletion (ADR-0017): bumped by identity and match writes through
    // touchUserActivity. Sessions and terminal matches get deleted, so they cannot serve as the evidence.
    lastActiveAt: timestamptz('last_active_at').defaultNow().notNull(),
  },
  table => [
    // Registered users cannot share a nickname; anonymous users can (ADR-0009).
    uniqueIndex('user_nickname_key_registered_idx')
      .on(table.nicknameKey)
      .where(sql`${table.isAnonymous} is not true`),
  ],
)

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamptz('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  table => [index('session_userId_idx').on(table.userId)],
)

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamptz('access_token_expires_at'),
    refreshTokenExpiresAt: timestamptz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
  },
  table => [index('account_userId_idx').on(table.userId)],
)

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
    updatedAt: timestamptz('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  table => [index('verification_identifier_idx').on(table.identifier)],
)

/** Live server processes; a match's owner is presumed dead after 2 minutes without a heartbeat (ADR-0011). */
export const serverInstances = pgTable('server_instances', {
  id: uuid('id').primaryKey(),
  startedAt: timestamptz('started_at').notNull().defaultNow(),
  heartbeatAt: timestamptz('heartbeat_at').notNull().defaultNow(),
})

export const matches = pgTable(
  'matches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Invitation code; only versus matches have one.
    code: text('code').unique(),
    mode: matchMode('mode').notNull(),
    difficulty: difficulty('difficulty').notNull(),
    status: matchStatus('status').notNull(),
    endReason: endReason('end_reason'),
    forfeitCause: forfeitCause('forfeit_cause'),
    cancelReason: cancelReason('cancel_reason'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    // Waiting matches: the process serving the room holds it until `lease_expires_at` (renewed by its heartbeat,
    // released on shutdown). Playing matches: the process that started it (ADR-0011, section 2).
    leaseExpiresAt: timestamptz('lease_expires_at'),
    ownerInstance: uuid('owner_instance').references(() => serverInstances.id, { onDelete: 'set null' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    // Grows with every state a room publishes, on any process, so a rebuilt room never sends a lower version.
    stateVersion: bigint('state_version', { mode: 'number' }).notNull().default(0),
    expiresAt: timestamptz('expires_at'),
    startedAt: timestamptz('started_at'),
    finishedAt: timestamptz('finished_at'),
    totalMoves: integer('total_moves'),
    durationMs: integer('duration_ms'),
    // A match has at most one rematch.
    rematchOf: uuid('rematch_of')
      .unique()
      .references((): AnyPgColumn => matches.id, { onDelete: 'set null' }),
    // Solo matches only: idempotency key generated by the browser, and when the browser says it ended.
    clientGameId: uuid('client_game_id'),
    playedAt: timestamptz('played_at'),
  },
  table => [
    unique('matches_created_by_client_game_id').on(table.createdBy, table.clientGameId),
    index('matches_finished_at_id_idx').on(table.finishedAt, table.id),
    // Guest deletion (ADR-0017) looks up a user's matches by creator.
    index('matches_created_by_idx').on(table.createdBy),
    index('matches_status_expires_at_idx').on(table.status, table.expiresAt),
    check('matches_versus_has_code', sql`${table.mode} = 'solo' or ${table.code} is not null`),
  ],
)

export const matchPlayers = pgTable(
  'match_players',
  {
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    seat: integer('seat').notNull(),
    // Null once the player is deleted (ADR-0017).
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    // Nickname when the match started; null once the player is deleted.
    nickname: text('nickname'),
    deletedKind: deletedKind('deleted_kind'),
    moves: integer('moves').notNull().default(0),
    pairs: integer('pairs').notNull().default(0),
    // Null for solo matches.
    outcome: playerOutcome('outcome'),
  },
  table => [
    primaryKey({ columns: [table.matchId, table.seat] }),
    // The same identity cannot take both seats.
    unique('match_players_match_user').on(table.matchId, table.userId),
    index('match_players_user_match_idx').on(table.userId, table.matchId),
    check('match_players_seat', sql`${table.seat} in (0, 1)`),
  ],
)

/** Deleted user ids (no personal data): blocks later writes and re-applies deletions after a restore (ADR-0017). */
export const deletionLog = pgTable('deletion_log', {
  userId: text('user_id').primaryKey(),
  deletedAt: timestamptz('deleted_at').notNull().defaultNow(),
})

/**
 * Fixed-window counters for rate limits (phase 5 plan). One row per (key, window), upserted atomically so two
 * processes during a deploy overlap share the same count. `key` is `<limit>:<subject>`; subjects that identify
 * a client are keyed hashes, never raw IPs (ADR-0018). Rows past `expires_at` are removed by the cleanup job.
 */
export const rateLimitWindows = pgTable(
  'rate_limit_windows',
  {
    key: text('key').notNull(),
    windowStart: timestamptz('window_start').notNull(),
    count: integer('count').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
  },
  table => [
    primaryKey({ columns: [table.key, table.windowStart] }),
    index('rate_limit_windows_expires_idx').on(table.expiresAt),
  ],
)
