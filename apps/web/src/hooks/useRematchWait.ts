import type { RoomView } from '@memory-game/game'
import { useEffect, useReducer, useRef, useState } from 'react'

/** After the rival declines my offer, asking again waits this long (local help, not a server rule). */
export const REMATCH_WAIT_MS = 30_000

/** Seconds left of the local wait after MY offer was declined in this match; 0 when there is none. */
export function useRematchWait(room: RoomView | null) {
  const [until, setUntil] = useState<{ matchId: string; at: number } | null>(null)
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const previous = useRef<{ matchId: string; offeredByMe: boolean } | null>(null)

  useEffect(() => {
    const before = previous.current
    previous.current = room ? { matchId: room.matchId, offeredByMe: room.rematch.state === 'offered' && room.rematch.offeredBy === room.you } : null
    if (room?.phase === 'finished' && room.rematch.state === 'rejected' && before?.matchId === room.matchId && before.offeredByMe) {
      setUntil({ matchId: room.matchId, at: Date.now() + REMATCH_WAIT_MS })
    }
  }, [room])

  const left = until && until.matchId === room?.matchId ? Math.max(0, Math.ceil((until.at - Date.now()) / 1000)) : 0
  useEffect(() => {
    if (left === 0) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [left === 0])
  return left
}
