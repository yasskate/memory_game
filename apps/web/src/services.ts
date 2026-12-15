import { getApiBaseUrl } from './config'
import { createHttpIdentityApi, type IdentityApi } from './identity/identityClient'
import { createHttpMatchesApi, type MatchesApi } from './versus/matchesClient'
import { createVersusSocket, type VersusSocket } from './versus/socketClient'

/** Everything that talks to the API. All `null` when `VITE_API_URL` is not set: the web is solo only. */
export interface AppServices {
  identityApi: IdentityApi | null
  matchesApi: MatchesApi | null
  socket: VersusSocket | null
}

export function createServices(env: { VITE_API_URL?: string } = import.meta.env): AppServices {
  const baseUrl = getApiBaseUrl(env)
  if (!baseUrl) return { identityApi: null, matchesApi: null, socket: null }
  return {
    identityApi: createHttpIdentityApi({ baseUrl }),
    matchesApi: createHttpMatchesApi({ baseUrl }),
    socket: createVersusSocket({ baseUrl }),
  }
}
