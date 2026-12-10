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

export const loggerOptions = (
  level: string,
  stream?: NodeJS.WritableStream,
): NonNullable<FastifyServerOptions['logger']> => ({
  level,
  redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
  serializers: { req: serializeRequest },
  ...(stream && { stream }),
})
