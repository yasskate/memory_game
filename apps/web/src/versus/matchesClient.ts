import {
  PROTOCOL_VERSION,
  cancelMatchResponseSchema,
  createMatchResponseSchema,
  featuresResponseSchema,
  httpErrorSchema,
  inviteCodeSchema,
  matchPreviewSchema,
  releaseReservationResponseSchema,
  type CreateMatchResponse,
  type Difficulty,
  type FeaturesResponse,
  type MatchError,
  type MatchPreview,
} from '@memory-game/game'
import type { z } from 'zod'

export type MatchesErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'invalid'
  | 'not-found'
  | 'expired'
  | 'cancelled'
  | 'full'
  | 'quota-exceeded'
  | 'rate-limited'
  | 'version-unsupported'
  | 'network'
  | 'server'

type LimitOf<K extends MatchError['error']> = Extract<MatchError, { error: K }> extends { limit: infer L } ? L : never

export class MatchesError extends Error {
  readonly kind: MatchesErrorKind
  /** `quota-exceeded` and `rate-limited`: which limit applied, so the UI can say it. */
  readonly limit?: LimitOf<'quota-exceeded'> | LimitOf<'rate-limited'>
  readonly retryAfterSeconds?: number
  /** Only for `version-unsupported`: is this web build older or newer than the server? */
  readonly client?: 'old' | 'new'

  constructor(kind: MatchesErrorKind, extra: { limit?: MatchesError['limit']; retryAfterSeconds?: number; client?: 'old' | 'new' } = {}) {
    super(kind)
    this.name = 'MatchesError'
    this.kind = kind
    this.limit = extra.limit
    this.retryAfterSeconds = extra.retryAfterSeconds
    this.client = extra.client
  }
}

/** What the UI needs from the challenge routes. Tests use a fake; the HTTP implementation is below. */
export interface MatchesApi {
  create(difficulty: Difficulty, signal?: AbortSignal): Promise<CreateMatchResponse>
  preview(code: string, signal?: AbortSignal): Promise<MatchPreview>
  cancel(code: string, signal?: AbortSignal): Promise<void>
  release(code: string, signal?: AbortSignal): Promise<void>
  /** Asks the server whether versus is open; the web never guesses. */
  getFeatures(signal?: AbortSignal): Promise<FeaturesResponse>
}

export interface HttpMatchesApiOptions {
  baseUrl: string
  fetch?: typeof fetch
  /** A request that takes longer than this is aborted and reported as a network failure. */
  timeoutMs?: number
}

export const MATCHES_REQUEST_TIMEOUT_MS = 10_000

async function toError(response: Response): Promise<MatchesError> {
  const body: unknown = await response.json().catch(() => null)
  const parsed = httpErrorSchema.safeParse(body)
  if (!parsed.success) return new MatchesError('server')
  const error = parsed.data
  switch (error.error) {
    case 'invalid-request':
      return new MatchesError('invalid')
    case 'unauthorized':
    case 'not-found':
    case 'expired':
    case 'cancelled':
    case 'full':
      return new MatchesError(error.error)
    case 'forbidden':
    case 'forbidden-origin':
      return new MatchesError('forbidden')
    case 'quota-exceeded':
      return new MatchesError('quota-exceeded', { limit: error.limit })
    case 'rate-limited':
      return new MatchesError('rate-limited', { limit: error.limit, retryAfterSeconds: error.retryAfterSeconds })
    case 'version-unsupported':
      return new MatchesError('version-unsupported', { client: error.client })
    default:
      return new MatchesError('server')
  }
}

export function createHttpMatchesApi({ baseUrl, fetch: fetchImpl, timeoutMs = MATCHES_REQUEST_TIMEOUT_MS }: HttpMatchesApiOptions): MatchesApi {
  const root = baseUrl.replace(/\/+$/, '')

  /** One request under one timeout; an abort (timeout or caller) is a network failure. */
  async function call<T>(path: string, init: RequestInit, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis)
    const headers = new Headers(init.headers)
    headers.set('X-Protocol-Version', String(PROTOCOL_VERSION))
    headers.set('Accept', 'application/json')
    if (init.body !== undefined) headers.set('Content-Type', 'application/json')

    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = setTimeout(abort, timeoutMs)
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const response = await doFetch(`${root}${path}`, { ...init, headers, credentials: 'include', signal: controller.signal })
      if (!response.ok) throw await toError(response)
      const body: unknown = await response.json().catch(() => null)
      const parsed = schema.safeParse(body)
      if (!parsed.success) throw new MatchesError('server')
      return parsed.data
    } catch (error) {
      if (error instanceof MatchesError && !controller.signal.aborted) throw error
      throw new MatchesError('network')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }

  /** A malformed code never reaches the network (and never ends up in a path). */
  const codePath = (code: string, suffix = ''): string => {
    if (!inviteCodeSchema.safeParse(code).success) throw new MatchesError('invalid')
    return `/api/matches/${code}${suffix}`
  }
  const guarded = <T>(build: () => Promise<T>): Promise<T> => {
    try {
      return build()
    } catch (error) {
      return Promise.reject(error)
    }
  }

  return {
    create: (difficulty, signal) =>
      call('/api/matches', { method: 'POST', body: JSON.stringify({ difficulty }) }, createMatchResponseSchema, signal),
    preview: (code, signal) => guarded(() => call(codePath(code), {}, matchPreviewSchema, signal)),
    cancel: (code, signal) =>
      guarded(() => call(codePath(code, '/cancel'), { method: 'POST' }, cancelMatchResponseSchema, signal).then(() => undefined)),
    release: (code, signal) =>
      guarded(() => call(codePath(code, '/release'), { method: 'POST' }, releaseReservationResponseSchema, signal).then(() => undefined)),
    getFeatures: signal => call('/api/features', {}, featuresResponseSchema, signal),
  }
}
