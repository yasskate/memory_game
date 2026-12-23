import type { RoomView } from '@memory-game/game'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'

/** After the rival declines my offer, asking again waits this long (local help, not a server rule). */
export const REMATCH_WAIT_MS = 30_000

/**
 * Seconds left of the local wait after MY offer was declined in this match; 0 when there is none.
 * Ownership does not depend on which states got rendered: `markOffered` (called when my request is acknowledged)
 * and any received state that shows my offer set it, so an offer and its rejection batched in one commit still count.
 */
export function useRematchWait(room: RoomView | null) {
  const [until, setUntil] = useState<{ matchId: string; at: number } | null>(null)
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const offerOut = useRef<string | null>(null)

  const markOffered = useCallback((matchId: string) => {
    offerOut.current = matchId
  }, [])

  useEffect(() => {
    if (room?.phase !== 'finished') return
    const { rematch, matchId } = room
    if (rematch.state === 'offered') offerOut.current = rematch.offeredBy === room.you ? matchId : null
    else if (rematch.state === 'rejected' && offerOut.current === matchId) {
      offerOut.current = null
      setUntil({ matchId, at: Date.now() + REMATCH_WAIT_MS })
    } else if (rematch.state !== 'none' && rematch.state !== 'rejected') offerOut.current = null
  }, [room])

  const left = until && until.matchId === room?.matchId ? Math.max(0, Math.ceil((until.at - Date.now()) / 1000)) : 0
  useEffect(() => {
    if (left === 0) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [left === 0])
  return { seconds: left, markOffered }
}
