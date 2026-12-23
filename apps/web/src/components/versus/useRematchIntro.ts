import type { RoomView } from '@memory-game/game'
import { useEffect, useRef, useState } from 'react'
import { motion } from '../../styles/tokens'

const INTRO_MS = parseInt(motion.rematchIntro, 10)

/**
 * Who starts the successor of an accepted rematch, for `motion.rematchIntro`. Identified by the successor's
 * `matchId`; it never blocks a flip and ends on the first flip, a phase change, a new match or expiry.
 */
export function useRematchIntro(room: RoomView | null) {
  const [intro, setIntro] = useState<{ matchId: string; starter: number } | null>(null)
  const previous = useRef<RoomView | null>(null)

  useEffect(() => {
    const before = previous.current
    previous.current = room
    if (!room || before?.matchId === room.matchId) return
    const fromRematch = before?.phase === 'finished' && before.rematch.state === 'accepted' && before.rematch.next.matchId === room.matchId
    setIntro(fromRematch && room.phase === 'playing' ? { matchId: room.matchId, starter: room.turn } : null)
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
