import type { RoomView } from '@memory-game/game'
import { useEffect, useRef, useState } from 'react'
import { motion } from '../../styles/tokens'

const INTRO_MS = parseInt(motion.rematchIntro, 10)

/**
 * Who starts the successor of an accepted rematch, for `motion.rematchIntro`. Identified by the successor's
 * `matchId`, from the moment it first plays; it never blocks a flip and ends on the first flip, a phase change, a new match or expiry.
 */
export function useRematchIntro(room: RoomView | null) {
  const [intro, setIntro] = useState<{ matchId: string; starter: number } | null>(null)
  /** The successor of an accepted rematch, until it first enters `playing` (it may be published as `waiting` first). */
  const pending = useRef<string | null>(null)

  useEffect(() => {
    if (!room) return
    if (room.phase === 'finished' && room.rematch.state === 'accepted') {
      pending.current = room.rematch.next.matchId
      return
    }
    if (room.matchId !== pending.current) {
      pending.current = null
      return
    }
    if (room.phase === 'waiting') return
    pending.current = null
    if (room.phase === 'playing') setIntro({ matchId: room.matchId, starter: room.turn })
  }, [room])

  useEffect(() => {
    if (intro === null) return
    const timer = setTimeout(() => setIntro(null), INTRO_MS)
    return () => clearTimeout(timer)
  }, [intro])

  // The intro ends for good on the first flip or phase change: a later pause and resume must not bring it back.
  useEffect(() => {
    if (intro !== null && (room?.matchId !== intro.matchId || room.phase !== 'playing' || room.board.some(card => card.state !== 'down'))) setIntro(null)
  }, [room, intro])

  const showing = intro !== null && room?.matchId === intro.matchId && room.phase === 'playing' && room.board.every(card => card.state === 'down')
  return showing ? room.players.find(player => player.seat === intro.starter) ?? null : null
}
