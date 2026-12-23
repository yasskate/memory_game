import type { RoomView } from '@memory-game/game'
import type { VersusStrings } from '../../i18n/translations'

export const MILESTONES = [60, 30, 10, 0] as const

export type CountdownKind = 'challenger' | 'grace' | 'inactivity' | 'rematch'
export interface Countdown {
  kind: CountdownKind
  endsAt: number
}

export const nicknameOf = (room: RoomView, seat: number) => room.players.find(player => player.seat === seat)?.nickname ?? ''

export const isActivePhase = (room: RoomView) => room.phase === 'playing' || room.phase === 'resolving' || room.phase === 'paused'

/** The one countdown the room is showing now, from absolute server deadlines. `nowMs` is on the server clock. */
export function pickCountdown(room: RoomView, nowMs: number): Countdown | null {
  const { deadlines } = room
  const at = (iso: string | undefined) => (iso === undefined ? null : Date.parse(iso))
  if (room.phase === 'waiting' && deadlines.absentSeat !== undefined && deadlines.absentSeat !== room.you) {
    const endsAt = at(deadlines.waitingEndsAt)
    if (endsAt !== null) return { kind: 'challenger', endsAt }
  }
  if (room.phase === 'paused') {
    const endsAt = at(deadlines.graceEndsAt)
    if (endsAt !== null) return { kind: 'grace', endsAt }
  }
  if (room.phase === 'playing' || room.phase === 'resolving') {
    const warningAt = at(deadlines.inactivityWarningAt)
    const endsAt = at(deadlines.inactivityForfeitAt)
    if (warningAt !== null && endsAt !== null && nowMs >= warningAt) return { kind: 'inactivity', endsAt }
  }
  if (room.phase === 'finished' && room.rematch.state === 'offered') {
    const endsAt = at(deadlines.rematchExpiresAt)
    if (endsAt !== null) return { kind: 'rematch', endsAt }
  }
  return null
}

export const secondsUntil = (endsAt: number, nowMs: number) => Math.max(0, Math.ceil((endsAt - nowMs) / 1000))

/** Headline of a finished match from the point of view of the player. */
export function resultHeadline(room: RoomView, t: VersusStrings): string | null {
  if (!room.result) return null
  if (room.result.kind === 'draw') return t.resultDraw
  return room.result.winner === room.you ? t.resultWin : t.resultWinner(nicknameOf(room, room.result.winner))
}

export type Outcome = 'win' | 'lose' | 'draw'

export const outcomeOf = (room: RoomView): Outcome =>
  room.result?.kind === 'win' ? (room.result.winner === room.you ? 'win' : 'lose') : 'draw'

/** The rematch request the result offers: first time or again once an offer ended. `null` when none can be made. */
export function rematchRequestLabel(room: RoomView, t: VersusStrings): string | null {
  const { state } = room.rematch
  if (state === 'none') return t.rematchRequest
  return state === 'rejected' || state === 'expired' || state === 'cancelled' ? t.rematchAskAgain : null
}

/** Why a forfeit happened, said to whoever is reading. */
export function forfeitLine(room: RoomView, t: VersusStrings): string | null {
  if (room.result?.kind !== 'win' || room.result.reason !== 'forfeit') return null
  const cause = room.forfeitCause ?? 'disconnect'
  const loser = room.result.winner === 0 ? 1 : 0
  return loser === room.you ? t.forfeitSelf[cause] : t.forfeitRival[cause](nicknameOf(room, loser))
}
