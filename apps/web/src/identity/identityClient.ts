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
  getSession(): Promise<Identity | null>
  /** Creates the guest user, nickname and session in one call. Rejects with `IdentityError`. */
  createGuest(nickname: string): Promise<Identity>
  /** Advisory only: the write is the authoritative check (phase 4, adjustment 7). */
  checkAvailability(nickname: string): Promise<boolean>
  /** Changes the nickname of the current guest; resolves with the confirmed identity. */
  updateNickname(nickname: string): Promise<Identity>
}

export interface HttpIdentityApiOptions {
  baseUrl: string
  fetch?: typeof fetch
}

const availabilitySchema = z.object({ available: z.boolean() })

// TODO(phase 4, PR 4): align these paths and body shapes with the real server routes (Better Auth session
// endpoint, guest creation, availability, PATCH /api/me). The session/creation responses are assumed to
// already be the public identity `{ id, nickname, isGuest }`; the server must not expose tokens here.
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

export function createHttpIdentityApi({ baseUrl, fetch: fetchImpl }: HttpIdentityApiOptions): IdentityApi {
  const root = baseUrl.replace(/\/+$/, '')

  async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const doFetch = fetchImpl ?? globalThis.fetch.bind(globalThis)
    const headers = new Headers(init.headers)
    headers.set('X-Protocol-Version', String(PROTOCOL_VERSION))
    headers.set('Accept', 'application/json')
    if (init.body !== undefined) headers.set('Content-Type', 'application/json')
    try {
      return await doFetch(`${root}${path}`, { ...init, headers, credentials: 'include' })
    } catch {
      throw new IdentityError('network')
    }
  }

  async function parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    if (!response.ok) throw await toError(response)
    const body: unknown = await response.json().catch(() => null)
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new IdentityError('server')
    return parsed.data
  }

  const send = (path: string, method: string, nickname: string) =>
    request(path, { method, body: JSON.stringify({ nickname }) })

  return {
    async getSession() {
      const response = await request(paths.session)
      // No session is a normal state, not an error.
      if (response.status === 401) return null
      return parse(response, identitySchema.nullable())
    },
    async createGuest(nickname) {
      return parse(await send(paths.createGuest, 'POST', nickname), identitySchema)
    },
    async checkAvailability(nickname) {
      const { available } = await parse(await request(paths.availability(nickname)), availabilitySchema)
      return available
    },
    async updateNickname(nickname) {
      return parse(await send(paths.me, 'PATCH', nickname), identitySchema)
    },
  }
}
