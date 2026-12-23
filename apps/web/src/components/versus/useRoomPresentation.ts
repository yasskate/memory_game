import type { RoomView } from '@memory-game/game'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { motion } from '../../styles/tokens'
import { isActivePhase, nicknameOf } from './roomLogic'

/** The one modal the room shows. Priority: closure > pause > result. */
export type ActiveDialog = 'closure' | 'pause' | 'result' | null

const TOAST_MS = parseInt(motion.toast, 10)
const RESULT_DELAY_MS = parseInt(motion.resultDelay, 10)

const absentNickname = (room: RoomView) =>
  nicknameOf(room, room.deadlines.absentSeat ?? room.players.find(player => !player.connected)?.seat ?? room.turn)

/**
 * What the room puts in front of the board: the active dialog by priority, the brief "back" notice that
 * follows a pause, and the result (dialog, or the bar once the player closed it). When a pause ends the
 * board gets the focus back (no other dialog can be open then).
 */
export function useRoomPresentation(room: RoomView | null, boardRef: RefObject<HTMLElement | null>) {
  const [returned, setReturned] = useState<string | null>(null)
  /** Match whose result may show (after the delay, if there is one) and the one the player closed. */
  const [allowedFor, setAllowedFor] = useState<string | null>(null)
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const seenOffer = useRef<string | null>(null)
  const previous = useRef<{ matchId: string; phase: RoomView['phase']; absent: string; hasBoard: boolean } | null>(null)

  // The result waits only when this client saw the last pair; a room found finished, a forfeit or a result
  // without a board shows at once. Runs before the effect below, which replaces `previous`.
  useEffect(() => {
    if (!room || room.phase !== 'finished') return
    const { matchId } = room
    const before = previous.current
    const observedEnd =
      before?.matchId === matchId && before.phase !== 'finished' && before.phase !== 'waiting' && before.hasBoard && room.board.length > 0 && !(room.result?.kind === 'win' && room.result.reason === 'forfeit')
    if (!observedEnd) {
      setAllowedFor(matchId)
      return
    }
    const timer = setTimeout(() => setAllowedFor(matchId), RESULT_DELAY_MS)
    return () => clearTimeout(timer)
    // Keyed by the match and phase: the delay survives other updates of the same room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.matchId, room?.phase])

  useEffect(() => {
    const before = previous.current
    previous.current = room ? { matchId: room.matchId, phase: room.phase, absent: room.phase === 'paused' ? absentNickname(room) : '', hasBoard: room.board.length > 0 } : null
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

  // An incoming offer reopens a closed result, once per offer.
  const offerId = room?.phase === 'finished' && room.rematch.state === 'offered' && room.rematch.offeredBy !== room.you ? room.rematch.offerId : null
  useEffect(() => {
    if (offerId === null || offerId === seenOffer.current) return
    seenOffer.current = offerId
    setDismissedFor(null)
  }, [offerId])

  const resultAllowed = room?.phase === 'finished' && allowedFor === room.matchId
  const resultShown = resultAllowed && room.rematch.state !== 'accepted'
  const activeDialog: ActiveDialog =
    room?.phase === 'cancelled' || room?.phase === 'expired' ? 'closure'
    : room?.phase === 'paused' ? 'pause'
    : resultShown && dismissedFor !== room.matchId ? 'result'
    : null
  return {
    activeDialog,
    returned,
    /** The strip that stays after the player closed the result dialog. */
    resultBar: resultAllowed && dismissedFor === room.matchId,
    closeResult: () => room && setDismissedFor(room.matchId),
    openResult: () => setDismissedFor(null),
  }
}
