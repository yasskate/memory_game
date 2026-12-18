import { PROTOCOL_VERSION, apiErrorSchema } from '@memory-game/game'
import { z } from 'zod'

/** Public identity shown in the UI. Never carries tokens or Better Auth internals. */
export const identitySchema = z.object({
  id: z.string().min(1),
  nickname: z.string(),
  isGuest: z.boolean(),
})
export type Identity = z.infer<typeof identitySchema>

export type IdentityErrorKind = 'invalid' | 'taken' | 'unauthorized' | 'version-unsupported' | 'network' | 'server'

export class IdentityError extends Error {
  readonly kind: IdentityErrorKind
  /** Only for `version-unsupported`: is this web build older or newer than the server? */
  readonly client?: 'old' | 'new'

  constructor(kind: IdentityErrorKind, client?: 'old' | 'new') {
    super(kind)
    this.name = 'IdentityError'
    this.kind = kind
    this.client = client
  }
}

/** What the UI needs from the server. Tests use a fake; the HTTP implementation is below. */
export interface IdentityApi {
  /** Current session identity, or `null` when there is none (absent or expired). */
  getSession(signal?: AbortSignal): Promise<Identity | null>
  /** Creates the guest user, nickname and session in one call. Rejects with `IdentityError`. */
  createGuest(nickname: string, signal?: AbortSignal): Promise<Identity>
  /** Advisory only: the write is the authoritative check (phase 4, adjustment 7). */
  checkAvailability(nickname: string, signal?: AbortSignal): Promise<boolean>
  /** Changes the nickname of the current guest; resolves with the confirmed identity. */
  updateNickname(nickname: string, signal?: AbortSignal): Promise<Identity>
}

export interface HttpIdentityApiOptions {
  baseUrl: string
  fetch?: typeof fetch
  /** A request that takes longer than this is aborted and reported as a network failure. */
  timeoutMs?: number
}

export const REQUEST_TIMEOUT_MS = 10_000

const availabilitySchema = z.object({ available: z.boolean() })

// Verified against the real server (phase 5, PR 11): `apps/server/src/clients.integration.test.ts` runs this very client
// through a cookie-aware fetch, and `e2e.integration.test.ts` checks the bodies are exactly the public identity. Better Auth's
// session endpoint answers the public identity `{ id, nickname, isGuest }` or `null`, guest creation and `PATCH /api/me`
// answer the same identity, and availability answers `{ available }`. The server never exposes tokens here.
const paths = {
  session: '/api/auth/get-session',
  createGuest: '/api/guests',
  availability: (nickname: string) => `/api/nicknames/${encodeURIComponent(nickname)}/availability`,
  me: '/api/me',
}

async function toError(response: Response): Promise<IdentityError> {
  const body: unknown = await response.json().catch(() => null)
  const parsed = apiErrorSchema.safeParse(body)
  if (parsed.success) {
    switch (parsed.data.error) {
      case 'invalid-request':
        return new IdentityError('invalid')
      case 'unauthorized':
        return new IdentityError('unauthorized')
      case 'nickname-taken':
        return new IdentityError('taken')
      case 'version-unsupported':
        return new IdentityError('version-unsupported', parsed.data.client)
    }
  }
  return new IdentityError('server')
}

export function createHttpIdentityApi({
  baseUrl,
  fetch: fetchImpl,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: HttpIdentityApiOptions): IdentityApi {
  const root = baseUrl.replace(/\/+$/, '')

  /** Fetches and reads the response under one timeout; an abort (timeout or caller) is a network failure. */
  async function call<T>(
    path: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
    handle: (response: Response) => Promise<T>,
  ): Promise<T> {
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
      const response = await doFetch(`${root}${path}`, {
        ...init,
        headers,
        credentials: 'include',
        signal: controller.signal,
      })
      const result = await handle(response)
      if (controller.signal.aborted) throw new IdentityError('network')
      return result
    } catch (error) {
      if (error instanceof IdentityError && !controller.signal.aborted) throw error
      throw new IdentityError('network')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }

  async function parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    if (!response.ok) throw await toError(response)
    const body: unknown = await response.json().catch(() => null)
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new IdentityError('server')
    return parsed.data
  }

  const write = (path: string, method: string, nickname: string, signal?: AbortSignal) =>
    call(path, { method, body: JSON.stringify({ nickname }) }, signal, response => parse(response, identitySchema))

  return {
    getSession: (signal) =>
      call(paths.session, {}, signal, async response => {
        // No session is a normal state, not an error.
        if (response.status === 401) return null
        return parse(response, identitySchema.nullable())
      }),
    createGuest: (nickname, signal) => write(paths.createGuest, 'POST', nickname, signal),
    checkAvailability: (nickname, signal) =>
      call(paths.availability(nickname), {}, signal, async response => (await parse(response, availabilitySchema)).available),
    updateNickname: (nickname, signal) => write(paths.me, 'PATCH', nickname, signal),
  }
}
