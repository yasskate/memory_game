import type { RoomView } from '@memory-game/game'
import { useEffect, useState } from 'react'
import type { ActiveDialog } from './useRoomPresentation'
import { isActivePhase } from './roomLogic'

/**
 * The header's "leave the room" while a match is active asks first (leaving forfeits it). The confirmation
 * belongs to the match it was asked for, and to the moment: a pause or closure replaces it and the end of the
 * match drops it, so it never comes back later.
 */
export function useLeaveConfirmation(room: RoomView | null, activeDialog: ActiveDialog) {
  /** `matchId` the confirmation was asked for. */
  const [askedFor, setAskedFor] = useState<string | null>(null)
  const active = room !== null && isActivePhase(room)
  const open = room !== null && activeDialog === null && askedFor === room.matchId && active
  const stale = askedFor !== null && (activeDialog !== null || !active || room?.matchId !== askedFor)
  useEffect(() => {
    if (stale) setAskedFor(null)
  }, [stale])
  return {
    open,
    /** Asks if a match is active; returns false when there is nothing to confirm (the caller leaves at once). */
    ask: () => {
      if (!room || !active) return false
      setAskedFor(room.matchId)
      return true
    },
    dismiss: () => setAskedFor(null),
  }
}
