import { inviteCodeSchema } from '@memory-game/game'
import { useCallback, useEffect, useState } from 'react'

/**
 * Screens of the app. Only a challenge link has its own URL (`/r/:code`, rewritten to the SPA by
 * `vercel.json`); the other screens live at `/` and are told apart by the history entry state.
 */
export type Route =
  | { name: 'home' }
  | { name: 'solo' }
  | { name: 'create' }
  | { name: 'nickname' }
  | { name: 'challenge'; code: string }

export function parseRoute(pathname: string): Route {
  const match = /^\/r\/([^/]+)\/?$/.exec(pathname)
  if (match && inviteCodeSchema.safeParse(match[1]).success) return { name: 'challenge', code: match[1]! }
  return { name: 'home' }
}

export const pathOf = (route: Route): string => (route.name === 'challenge' ? `/r/${route.code}` : '/')

const fromHistory = (state: unknown): Route | null => {
  const route = (state as { route?: Route } | null)?.route
  return route && typeof route.name === 'string' ? route : null
}

/** Minimal history-API router: no dependency, back and forward work. */
export function useRoute(): [Route, (route: Route) => void] {
  const [route, setRoute] = useState<Route>(() => fromHistory(window.history.state) ?? parseRoute(window.location.pathname))

  useEffect(() => {
    const onPop = (event: PopStateEvent) => setRoute(fromHistory(event.state) ?? parseRoute(window.location.pathname))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = useCallback((next: Route) => {
    window.history.pushState({ route: next }, '', pathOf(next))
    setRoute(next)
  }, [])

  return [route, navigate]
}
