import { useEffect, useReducer } from 'react'

/** After the rival declines my offer, asking again waits this long (local help, not a server rule). */
export const REMATCH_WAIT_MS = 30_000

/**
 * Seconds left of the local wait after MY offer was declined in this match; 0 when there is none. Who made the
 * offer is tracked by `useVersusGame` when states are received, so batched renders cannot lose it.
 */
export function useRematchWait(matchId: string | undefined, rejectedMine: { matchId: string; at: number } | null) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const left = rejectedMine && rejectedMine.matchId === matchId ? Math.max(0, Math.ceil((rejectedMine.at + REMATCH_WAIT_MS - Date.now()) / 1000)) : 0
  useEffect(() => {
    if (left === 0) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [left === 0])
  return left
}
