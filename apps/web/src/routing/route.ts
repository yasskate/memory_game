import { createMatchResponseSchema, difficultySchema, inviteCodeSchema, type CreateMatchResponse, type Difficulty } from '@memory-game/game'
import { useCallback, useEffect, useState } from 'react'

/**
 * Screens of the app. Only a challenge link has its own URL (`/r/:code`, rewritten to the SPA by
 * `vercel.json`); the other screens live at `/` and are told apart by the history entry state.
 */
/** A created challenge, kept in the history entry so a reload, back or forward restores it without a new POST. */
export type SharedChallenge = CreateMatchResponse & { difficulty: Difficulty }

const sharedChallengeSchema = createMatchResponseSchema.extend({ difficulty: difficultySchema })

export type Route =
  | { name: 'home' }
  | { name: 'solo' }
  /** `difficulty` is the one of the match a new challenge comes from; without it the solo one applies. */
  | { name: 'create'; difficulty?: Difficulty }
  | { name: 'nickname' }
  | { name: 'share'; challenge: SharedChallenge }
  | { name: 'challenge'; code: string }

export function parseRoute(pathname: string): Route {
  const match = /^\/r\/([^/]+)\/?$/.exec(pathname)
  if (match && inviteCodeSchema.safeParse(match[1]).success) return { name: 'challenge', code: match[1]! }
  return { name: 'home' }
}

export const pathOf = (route: Route): string => (route.name === 'challenge' ? `/r/${route.code}` : '/')

const fromHistory = (state: unknown): Route | null => {
  const route = (state as { route?: Route } | null)?.route
  if (!route || typeof route.name !== 'string') return null
  if (route.name === 'share') {
    const challenge = sharedChallengeSchema.safeParse(route.challenge)
    return challenge.success ? { name: 'share', challenge: challenge.data } : null
  }
  if (route.name === 'create') {
    const difficulty = difficultySchema.safeParse((route as { difficulty?: unknown }).difficulty)
    return difficulty.success ? { name: 'create', difficulty: difficulty.data } : { name: 'create' }
  }
  return route
}

/**
 * Minimal history-API router: no dependency, back and forward work. `navigated` turns true after the
 * first navigation (including back/forward) so screens know to move focus; the first load keeps it.
 */
export function useRoute() {
  const [route, setRoute] = useState<Route>(() => fromHistory(window.history.state) ?? parseRoute(window.location.pathname))
  const [navigated, setNavigated] = useState(false)

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      setNavigated(true)
      setRoute(fromHistory(event.state) ?? parseRoute(window.location.pathname))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const navigate = useCallback((next: Route) => {
    window.history.pushState({ route: next }, '', pathOf(next))
    setNavigated(true)
    setRoute(next)
  }, [])

  /** Swaps the current entry (no new history step). */
  const replace = useCallback((next: Route) => {
    window.history.replaceState({ route: next }, '', pathOf(next))
    setRoute(next)
  }, [])

  return { route, navigate, replace, navigated }
}
