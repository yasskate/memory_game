import type { RoomView } from '@memory-game/game'
import { useEffect, useRef, useState } from 'react'
import type { VersusStrings } from '../i18n/translations'
import { isActivePhase, MILESTONES, nicknameOf, resultHeadline } from '../components/versus/roomLogic'

interface Options {
  room: RoomView | null
  t: VersusStrings
  cardNames: Record<number, string>
  /** The countdown on screen, if any: only its 60, 30, 10 and 0 second marks are spoken. */
  countdown: { key: string; seconds: number } | null
  reconnecting: boolean
}

/**
 * The text for the one polite live region of the room: turn changes, flips, pairs, pauses, results and
 * countdown milestones. Everything comes from the public view, so it never says what a hidden card shows.
 * Both effects of one commit are merged so a pause and its first countdown mark are not one overwriting the other.
 */
export function useRoomAnnouncements({ room, t, cardNames, countdown, reconnecting }: Options) {
  const [message, setMessage] = useState('')
  const pending = useRef<string[]>([])
  const previous = useRef<RoomView | null>(null)
  const counted = useRef<{ key: string; seconds: number } | null>(null)
  const wasReconnecting = useRef(false)

  useEffect(() => {
    if (reconnecting && !wasReconnecting.current) pending.current.push(t.reconnecting)
    wasReconnecting.current = reconnecting
  }, [reconnecting, t])

  useEffect(() => {
    if (!room) return
    const before = previous.current?.matchId === room.matchId ? previous.current : null
    if (before?.version === room.version) return
    previous.current = room
    const say = (text: string | null) => text && pending.current.push(text)
    const who = nicknameOf(room, room.turn)

    if (before) {
      room.board.forEach((card, index) => {
        if (before.board[index]?.state === 'down' && card.state !== 'down') say(t.flipped(who, index + 1, cardNames[card.pairId] ?? ''))
      })
      room.players.forEach((player, i) => {
        if (player.pairs > (before.players[i]?.pairs ?? 0)) say(t.pairFound(player.nickname))
      })
      if (room.phase === 'resolving' && before.phase !== 'resolving') say(t.noMatch)
    }
    if (room.phase === 'paused' && before?.phase !== 'paused') {
      const absent = room.deadlines.absentSeat ?? room.players.find(player => !player.connected)?.seat ?? room.turn
      say(t.paused(nicknameOf(room, absent)))
    }
    if (before?.phase === 'paused' && isActivePhase(room) && room.phase !== 'paused') say(t.resumed)
    if (room.phase === 'finished' && before?.phase !== 'finished') say(resultHeadline(room, t))
    if (room.phase === 'cancelled' && before?.phase !== 'cancelled') say(t.cancelled[room.cancelReason ?? 'server-update'])
    if (room.phase === 'expired' && before?.phase !== 'expired') say(t.expiredRoom)
    if (room.phase === 'playing' && (!before || before.phase === 'waiting' || before.turn !== room.turn)) {
      say(room.turn === room.you ? t.yourTurn : t.turnOf(who))
    }
  }, [room, t, cardNames])

  useEffect(() => {
    if (!countdown) {
      counted.current = null
      return
    }
    const before = counted.current?.key === countdown.key ? counted.current.seconds : null
    counted.current = countdown
    const crossed = MILESTONES.filter(m => (before === null ? countdown.seconds === m : before > m && countdown.seconds <= m))
    if (crossed.length > 0) pending.current.push(t.secondsLeft(crossed[crossed.length - 1]!))
  }, [countdown, t])

  useEffect(() => {
    if (pending.current.length === 0) return
    setMessage(pending.current.join(' '))
    pending.current = []
  })

  return message
}
