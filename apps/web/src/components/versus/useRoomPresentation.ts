import type { RoomView } from '@memory-game/game'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { motion } from '../../styles/tokens'
import { isActivePhase, nicknameOf } from './roomLogic'

/** The one modal the room shows. Priority: closure > pause (> result, added with the result dialog). */
export type ActiveDialog = 'closure' | 'pause' | null

const TOAST_MS = parseInt(motion.toast, 10)

const absentNickname = (room: RoomView) =>
  nicknameOf(room, room.deadlines.absentSeat ?? room.players.find(player => !player.connected)?.seat ?? room.turn)

/**
 * What the room puts in front of the board: the active dialog by priority, and the brief "back" notice that
 * follows a pause. When a pause ends the board gets the focus back (no other dialog can be open then).
 */
export function useRoomPresentation(room: RoomView | null, boardRef: RefObject<HTMLElement | null>) {
  const [returned, setReturned] = useState<string | null>(null)
  const previous = useRef<{ matchId: string; phase: RoomView['phase']; absent: string } | null>(null)

  useEffect(() => {
    const before = previous.current
    previous.current = room ? { matchId: room.matchId, phase: room.phase, absent: room.phase === 'paused' ? absentNickname(room) : '' } : null
    if (!room || !isActivePhase(room) || room.phase === 'paused' || (before !== null && before.matchId !== room.matchId)) {
      setReturned(null)
      return
    }
    if (before?.matchId === room.matchId && before.phase === 'paused' && (room.phase === 'playing' || room.phase === 'resolving')) {
      setReturned(before.absent)
      boardRef.current?.focus()
    }
  }, [room, boardRef])

  useEffect(() => {
    if (returned === null) return
    const timer = setTimeout(() => setReturned(null), TOAST_MS)
    return () => clearTimeout(timer)
  }, [returned])

  const activeDialog: ActiveDialog =
    room?.phase === 'cancelled' || room?.phase === 'expired' ? 'closure' : room?.phase === 'paused' ? 'pause' : null
  return { activeDialog, returned }
}
