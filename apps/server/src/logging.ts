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

/** Removes credentials, emails and sensitive query values from free text; the rest stays debuggable. */
export const scrubSecrets = (text: string) =>
  text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/([?&;](?:token|code|email|password|secret|key)=)[^&\s#]*/gi, '$1[redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]')

export interface SanitizedError {
  type: string
  code?: string
  message: string
  cause?: SanitizedError
}

/** Plain, allow-listed view of an error: no stack and no arbitrary properties (ADR-0018). */
export const sanitizeError = (error: unknown, depth = 0): SanitizedError => {
  if (typeof error !== 'object' || error === null) {
    return { type: typeof error, message: scrubSecrets(String(error)) }
  }
  const { name, message, code, cause } = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown }
  const type = error.constructor?.name || (typeof name === 'string' ? name : 'Object')
  const sanitized: SanitizedError = { type, message: scrubSecrets(typeof message === 'string' ? message : '') }
  if (typeof code === 'string') sanitized.code = code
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
