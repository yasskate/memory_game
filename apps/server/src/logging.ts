import type { FastifyRequest, FastifyServerOptions } from 'fastify'

// ADR-0018: never log emails, cookies, tokens, auth headers or invitation codes. `redact` only hides
// named fields, so requests are serialized with their route pattern: the raw URL and its query string
// (where magic-link tokens travel) never reach the logs.
export const REDACTED_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'email',
  'token',
  'code',
  '*.email',
  '*.token',
  '*.code',
]

export const serializeRequest = (request: FastifyRequest) => ({
  reqId: request.id,
  method: request.method,
  route: request.routeOptions?.url ?? 'unmatched',
})

const MAX_CAUSE_DEPTH = 3

const SENSITIVE_KEYS = 'token|code|email|password|passwd|pwd|secret|key|apikey|api_key|authorization'
// Group 1: key and separator. Then a complete quoted value (2 quote, 3 body, honoring \" and doubled-quote escapes),
// an unterminated quoted value (4), or an unquoted one that ends at whitespace, & , ; # or a quote.
const SENSITIVE_PAIR = new RegExp(
  `(\\b(?:${SENSITIVE_KEYS})["']?\\s*[=:]\\s*)(?:(["'])((?:\\\\.|\\2\\2|(?!\\2)[^\\\\])*)\\2|(["'])[^]*|(?!\\[redacted\\]|Bearer\\s)[^\\s&,;#"']+)`,
  'gi',
)

const redactPair = (_match: string, prefix: string, quote?: string, _body?: string, openQuote?: string) =>
  quote ? `${prefix}${quote}[redacted]${quote}` : openQuote ? `${prefix}${openQuote}[redacted]` : `${prefix}[redacted]`

/** Removes credentials, emails, bearer tokens and sensitive key/value pairs from free text; the rest stays debuggable. */
export const scrubSecrets = (text: string) =>
  text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(SENSITIVE_PAIR, redactPair)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]')

// Postgres SQLSTATE codes this server can realistically see (connection, data, integrity, auth, locks, ...).
const SQLSTATE_CODES = new Set([
  '08000', '08001', '08003', '08004', '08006', '08P01', '22001', '22P02', '23502', '23503', '23505', '23514',
  '25P02', '28000', '28P01', '40001', '40P01', '42501', '42601', '42703', '42P01', '53100', '53200', '53300',
  '55P03', '57014', '57P01', '57P02', '57P03', '58000', '58030', 'XX000',
])

const NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNABORTED',
])

/** Only known diagnostic codes (Postgres SQLSTATE classes the server expects, network and framework codes) are logged: an arbitrary `code` may be an invitation code (ADR-0018). */
export const isDiagnosticCode = (code: string) =>
  SQLSTATE_CODES.has(code) || NETWORK_CODES.has(code) || /^(ERR|FST)_[A-Z0-9_]+$/.test(code)

export interface SanitizedError {
  type: string
  code?: string
  message: string
  cause?: SanitizedError
}

// Drizzle puts the whole statement and its parameters in the message of a failed query.
const FAILED_QUERY = /^Failed query:[^]*/

/** Plain, allow-listed view of an error: no stack and no arbitrary properties (ADR-0018). */
export const sanitizeError = (error: unknown, depth = 0): SanitizedError => {
  if (typeof error !== 'object' || error === null) {
    return { type: typeof error, message: scrubSecrets(String(error)) }
  }
  const { name, message, code, cause } = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown }
  const type = error.constructor?.name || (typeof name === 'string' ? name : 'Object')
  const text = typeof message === 'string' ? message.replace(FAILED_QUERY, 'Failed query') : ''
  const sanitized: SanitizedError = { type, message: scrubSecrets(text) }
  if (typeof code === 'string' && isDiagnosticCode(code)) sanitized.code = code
  if (cause !== undefined && cause !== null && depth < MAX_CAUSE_DEPTH) sanitized.cause = sanitizeError(cause, depth + 1)
  return sanitized
}

// `redact` censors every `*.code` (invitation codes) after serializers run, which would also hide an
// error's own `code` (ECONNREFUSED, 28P01). Logged errors therefore carry it as `errorCode`.
const renameCode = ({ code, cause, ...rest }: SanitizedError): Record<string, unknown> => ({
  ...rest,
  ...(code && { errorCode: code }),
  ...(cause && { cause: renameCode(cause) }),
})

const serializeError = (error: unknown) => renameCode(sanitizeError(error))

export const loggerOptions = (
  level: string,
  stream?: NodeJS.WritableStream,
): NonNullable<FastifyServerOptions['logger']> => ({
  level,
  redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
  serializers: { req: serializeRequest, err: serializeError as never, error: serializeError as never },
  ...(stream && { stream }),
})
