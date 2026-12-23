import type { RoomView } from '@memory-game/game'
import { useEffect, useRef, useState } from 'react'
import type { VersusStrings } from '../i18n/translations'
import { type CountdownKind, MILESTONES, nicknameOf, rivalName } from '../components/versus/roomLogic'

interface Options {
  room: RoomView | null
  t: VersusStrings
  cardNames: Record<number, string>
  /** The countdown on screen, if any: only its 60, 30, 10 and 0 second marks are spoken. */
  countdown: { key: string; kind: CountdownKind; seconds: number } | null
}

/**
 * The text for the one polite live region of the room: turn changes, flips, pairs, rematch states and countdown
 * milestones. Pauses, closures, results and the reconnection are not here: their dialog or veil says them. Everything comes from the public view, so it never says what a hidden card shows.
 * Both effects of one commit are merged so a pause and its first countdown mark are not one overwriting the other.
 */
export function useRoomAnnouncements({ room, t, cardNames, countdown }: Options) {
  // `seq` tells a new announcement from the same text kept in state.
  const [message, setMessage] = useState({ text: '', seq: 0 })
  const pending = useRef<string[]>([])
  const previous = useRef<RoomView | null>(null)
  const counted = useRef<{ key: string; seconds: number } | null>(null)
  const kind = useRef<CountdownKind | null>(null)

  useEffect(() => {
    if (!room) return
    const before = previous.current?.matchId === room.matchId ? previous.current : null
    if (before?.version === room.version) return
    previous.current = room
    const say = (text: string | null) => text && pending.current.push(text)
    const who = nicknameOf(room, room.turn)

    if (before) {
      // My own flips are not spoken: the control I just pressed already changes its name.
      room.board.forEach((card, index) => {
        if (room.turn !== room.you && before.board[index]?.state === 'down' && card.state !== 'down') say(t.flipped(who, index + 1, cardNames[card.pairId] ?? ''))
      })
      room.players.forEach((player, i) => {
        if (player.pairs > (before.players[i]?.pairs ?? 0)) say(t.pairFound(player.nickname))
      })
      if (room.phase === 'resolving' && before.phase !== 'resolving') say(t.noMatch)
    }
    const rematch = room.rematch
    // A new offer is told by its id: one offer can expire and another arrive between two renders.
    const offerId = (view: RoomView | null) => (view?.rematch.state === 'offered' ? view.rematch.offerId : null)
    const newOffer = rematch.state === 'offered' && offerId(room) !== offerId(before)
    if (room.phase === 'finished' && (rematch.state !== (before?.rematch.state ?? 'none') || newOffer)) {
      if (rematch.state === 'offered') say(rematch.offeredBy === room.you ? t.rematchWaiting(rivalName(room)) : t.rematchOffered(nicknameOf(room, rematch.offeredBy)))
      else if (rematch.state === 'accepted') say(t.rematchStarting)
      else if (rematch.state === 'rejected') say(t.rematchRejected)
      else if (rematch.state === 'expired') say(t.rematchExpired)
      else if (rematch.state === 'cancelled') say(t.rematchCancelled)
      else if (rematch.state === 'unavailable') say(t.rematchUnavailable)
    }
    if (room.phase === 'playing' && (!before || before.phase === 'waiting' || before.turn !== room.turn)) {
      say(room.turn === room.you ? t.yourTurn : t.turnOf(who))
    }
  }, [room, t, cardNames])

  useEffect(() => {
    const startedInactivity = countdown?.kind === 'inactivity' && kind.current !== 'inactivity'
    kind.current = countdown?.kind ?? null
    if (!countdown) {
      counted.current = null
      return
    }
    if (startedInactivity && room) pending.current.push(room.turn === room.you ? t.inactivityYou : t.inactivityOther(nicknameOf(room, room.turn)))
    const before = counted.current?.key === countdown.key ? counted.current.seconds : null
    counted.current = countdown
    const crossed = MILESTONES.filter(m => (before === null ? countdown.seconds === m : before > m && countdown.seconds <= m))
    const mark = crossed[crossed.length - 1]
    if (mark === undefined) return
    // The absent challenger's last mark says what the player can do now, not just that time is up.
    pending.current.push(mark === 0 && countdown.kind === 'challenger' ? t.challengerStillAway : t.secondsLeft(mark))
  }, [countdown, t, room])

  useEffect(() => {
    if (pending.current.length === 0) return
    const text = pending.current.join(' ')
    setMessage(current => ({ text, seq: current.seq + 1 }))
    pending.current = []
  })

  return message
}
