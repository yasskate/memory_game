import { vi } from 'vitest'
import type { ComponentProps } from 'react'
import { act, render } from '@testing-library/react'
import type { RoomView } from '@memory-game/game'
import VersusRoom from '../components/versus/VersusRoom'
import { translations, type Language } from '../i18n/translations'
import { FakeSocket } from './fakeSocket'

export const CODE = 'abcDEF1234'
export const MATCH_ID = '5f0a4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3c'
export const NEXT_ID = '7a1b4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3d'
export const OFFER_ID = '9c2d4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3e'
export const SERVER_NOW = '2026-12-15T12:00:00.000Z'

/** A medium match (12 pairs): local player Ana (seat 0) against Zorro (seat 1), everything face down. */
export const roomView = (overrides: Partial<RoomView> = {}): RoomView => ({
  matchId: MATCH_ID, code: CODE, difficulty: 'medium', phase: 'playing', cancelReason: null, forfeitCause: null, startBlockedReason: null,
  board: Array.from({ length: 24 }, () => ({ state: 'down' as const })),
  players: [
    { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
    { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true },
  ],
  turn: 0, you: 0, result: null, summary: null, deadlines: {}, rematch: { state: 'none' }, serverNow: SERVER_NOW, version: 1,
  ...overrides,
})

/** `base` with some cards replaced: `{ 0: { state: 'up', pairId: 4 } }`. */
export const withCards = (cards: Record<number, RoomView['board'][number]>, base = roomView().board) =>
  base.map((card, index) => cards[index] ?? card)

export const mountRoom = async (
  language: Language = 'es',
  view: RoomView | null = roomView(),
  socket = new FakeSocket(),
  props: Partial<ComponentProps<typeof VersusRoom>> = {},
) => {
  socket.open()
  const onLeave = vi.fn()
  const utils = render(<VersusRoom strings={translations[language]} code={CODE} socket={socket} onLeave={onLeave} {...props} />)
  await act(async () => {})
  socket.emitsOf('room:join')[0]?.ack?.({ ok: true, seat: 0 })
  await act(async () => {})
  const push = (next: RoomView) => act(() => socket.serverEmit('room:state', next))
  if (view) push(view)
  return { ...utils, socket, onLeave, push, strings: translations[language] }
}

export const liveRegion = (container: HTMLElement) => container.querySelector<HTMLElement>('[aria-live="polite"]')!
