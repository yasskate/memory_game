/**
 * Nickname contract shared by the web app and the server (ADR-0009).
 * Steps: trim, NFC, 3-20 code points, no inner spaces, Latin letters (plus á é í ó ú ü ñ), digits, `_` and `-`.
 * Keep it pure: no DOM, timers or I/O.
 */
import { z } from 'zod'

export const NICKNAME_MIN_LENGTH = 3
export const NICKNAME_MAX_LENGTH = 20

export const NICKNAME_ERROR_CODES = [
  'nickname-too-short',
  'nickname-too-long',
  'nickname-has-spaces',
  'nickname-invalid-characters',
  'nickname-reserved',
] as const

export type NicknameErrorCode = (typeof NICKNAME_ERROR_CODES)[number]

/** Initial reserved list (phase 4, adjustment 3). Compared through `nicknameKey`, so case and NFC do not matter. */
export const RESERVED_NICKNAMES: readonly string[] = [
  'admin',
  'administrador',
  'administrator',
  'moderador',
  'moderator',
  'mod',
  'staff',
  'soporte',
  'support',
  'sistema',
  'system',
  'root',
  'guest',
  'invitado',
  'anonimo',
  'anónimo',
  'anonymous',
  'memoclash',
  'memo-clash',
  'memo_clash',
  'null',
  'undefined',
  'oficial',
  'official',
]

/**
 * The single source of the `nickname_key` column and of every nickname comparison:
 * trim, NFC, then lowercase. It does not depend on the database collation.
 * The key identifies the normalized nickname, so raw input and its validated form give the same key.
 */
export function nicknameKey(nickname: string): string {
  return nickname.trim().normalize('NFC').toLowerCase()
}

const reservedKeys: ReadonlySet<string> = new Set(RESERVED_NICKNAMES.map(nicknameKey))

const ALLOWED_CHARACTERS = /^[A-Za-z0-9_\-áéíóúüñÁÉÍÓÚÜÑ]+$/u
const WHITESPACE = /\s/u

export type NicknameValidation = { ok: true; nickname: string } | { ok: false; error: NicknameErrorCode }

/** Validates untrusted input. On success `nickname` is trimmed and in NFC (case is preserved). */
export function validateNickname(input: unknown): NicknameValidation {
  if (typeof input !== 'string') return { ok: false, error: 'nickname-invalid-characters' }
  const nickname = input.trim().normalize('NFC')
  const length = [...nickname].length
  if (length < NICKNAME_MIN_LENGTH) return { ok: false, error: 'nickname-too-short' }
  if (length > NICKNAME_MAX_LENGTH) return { ok: false, error: 'nickname-too-long' }
  if (WHITESPACE.test(nickname)) return { ok: false, error: 'nickname-has-spaces' }
  if (!ALLOWED_CHARACTERS.test(nickname)) return { ok: false, error: 'nickname-invalid-characters' }
  if (reservedKeys.has(nicknameKey(nickname))) return { ok: false, error: 'nickname-reserved' }
  return { ok: true, nickname }
}

/** zod schema over `validateNickname`; the issue message is the stable error code. Output is the normalized nickname. */
export const nicknameSchema = z.unknown().transform((value, ctx): string => {
  const result = validateNickname(value)
  if (result.ok) return result.nickname
  ctx.addIssue({ code: 'custom', message: result.error })
  return z.NEVER
})

export type Nickname = z.output<typeof nicknameSchema>

/** Stable HTTP error bodies of the application routes (phase 4 plan). */
export const apiErrorSchema = z.discriminatedUnion('error', [
  z.object({
    error: z.literal('invalid-request'),
    details: z.array(z.object({ field: z.string(), code: z.string() })).optional(),
  }),
  z.object({ error: z.literal('unauthorized') }),
  z.object({ error: z.literal('forbidden-origin') }),
  z.object({ error: z.literal('forbidden') }),
  z.object({ error: z.literal('nickname-taken') }),
  z.object({ error: z.literal('version-unsupported'), client: z.enum(['old', 'new']) }),
])

export type ApiError = z.infer<typeof apiErrorSchema>
export type ApiErrorCode = ApiError['error']
