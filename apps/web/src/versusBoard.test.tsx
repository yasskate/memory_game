import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { RoomView } from '@memory-game/game'
import { translations } from './i18n/translations'
import { MATCH_ID, mountRoom, roomView, withCards } from './test/versusRoom'

const card = (n: number) => screen.getByRole('button', { name: new RegExp(`^(Carta|Card) ${n}[,:]`) })
const pair = (pairId: number, by: 0 | 1) => ({ state: 'matched' as const, pairId, by })

describe('the 1v1 board', () => {
  it('labels hidden cards by position and carries no face information', async () => {
    const { container } = await mountRoom('es', roomView({ board: withCards({ 1: { state: 'up', pairId: 4 } }) }))
    expect(screen.getByRole('button', { name: 'Carta 1, boca abajo' })).toHaveAttribute('data-state', 'hidden')
    expect(screen.getByRole('button', { name: 'Carta 2, boca arriba: Zorro' })).toHaveAttribute('data-state', 'revealed')
    for (const hidden of container.querySelectorAll('[data-state="hidden"]')) {
      expect(hidden.querySelectorAll('img')).toHaveLength(1) // only the cover
      expect(hidden.getAttribute('aria-label')).not.toMatch(/Zorro|Caribú/)
    }
  })

  it('uses English labels and card names', async () => {
    await mountRoom('en', roomView({ board: withCards({ 0: { state: 'up', pairId: 4 } }) }))
    expect(screen.getByRole('button', { name: 'Card 1, face up: Fox' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Card 2, face down' })).toBeInTheDocument()
  })

  it('shows a panel per player with initial, turn text and pairs, and highlights who is on turn', async () => {
    await mountRoom('es', roomView({ turn: 1, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 3, pairs: 2, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 4, pairs: 1, connected: true },
    ] }))
    const mine = screen.getByRole('group', { name: /Ana/ })
    const rival = screen.getByRole('group', { name: /Zorro/ })
    expect(mine).toHaveAttribute('data-player', 'you')
    expect(rival).toHaveAttribute('data-player', 'rival')
    expect(rival).toHaveAttribute('data-active', 'true')
    expect(mine).toHaveAttribute('data-active', 'false')
    expect(within(rival).getByText('En turno')).toBeInTheDocument()
    expect(within(mine).getByText('Esperando')).toBeInTheDocument()
    expect(within(mine).getByText('A')).toBeInTheDocument()
    expect(within(mine).getByText(/2 parejas/)).toBeInTheDocument()
    expect(within(mine).getByText(/3 movimientos/)).toBeInTheDocument()
  })

  it('colors each matched pair by the seat the server says found it, even on a first view after missed updates', async () => {
    const players: RoomView['players'] = [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 1, pairs: 1, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 2, pairs: 2, connected: true },
    ]
    // Reload: the very first view already has pairs of both players.
    const { push } = await mountRoom('es', roomView({ players, board: withCards({ 0: pair(4, 0), 5: pair(4, 0), 2: pair(7, 1), 9: pair(7, 1), 3: pair(8, 1), 4: pair(8, 1) }) }))
    expect(card(1)).toHaveAttribute('data-owner', 'you')
    expect(card(1)).toHaveAccessibleName('Carta 1: Zorro, pareja de Ana')
    expect(card(3)).toHaveAttribute('data-owner', 'rival')
    expect(card(3)).toHaveAccessibleName('Carta 3: Foca, pareja de Zorro')
    // Several pairs found by both players between two views.
    push(roomView({ version: 2, players, board: withCards({ 0: pair(4, 0), 5: pair(4, 0), 2: pair(7, 1), 9: pair(7, 1), 3: pair(8, 1), 4: pair(8, 1), 6: pair(9, 0), 7: pair(9, 0) }) }))
    expect(card(7)).toHaveAttribute('data-owner', 'you')
    expect(card(4)).toHaveAttribute('data-owner', 'rival')
  })

  it('marks the two face-up cards of a failed pair while the room resolves it', async () => {
    await mountRoom('es', roomView({ phase: 'resolving', board: withCards({ 0: { state: 'up', pairId: 1 }, 1: { state: 'up', pairId: 2 } }) }))
    expect(card(1)).toHaveAttribute('data-state', 'mismatch')
    expect(card(2)).toHaveAttribute('data-state', 'mismatch')
  })

  it('flips a hidden card on click and with the keyboard on my turn', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom()
    await user.click(card(3))
    expect(socket.emitsOf('card:flip')[0]?.payload).toEqual({ matchId: MATCH_ID, cardIndex: 2 })
    act(() => socket.emitsOf('card:flip')[0]!.ack!({ ok: true }))
    await user.tab()
    const first = screen.getAllByRole('button', { name: /boca abajo/ })[0]!
    first.focus()
    await user.keyboard('{Enter}')
    expect(socket.emitsOf('card:flip')[1]?.payload).toEqual({ matchId: MATCH_ID, cardIndex: 0 })
  })

  it('is aria-disabled and never sends a flip when it is not my turn', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', roomView({ turn: 1 }))
    expect(card(1)).toHaveAttribute('aria-disabled', 'true')
    await user.click(card(1))
    card(1).focus()
    await user.keyboard('{Enter}')
    expect(socket.emitsOf('card:flip')).toHaveLength(0)
  })

  it('does not flip already revealed cards', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', roomView({ board: withCards({ 0: { state: 'up', pairId: 4 } }) }))
    expect(card(1)).toHaveAttribute('aria-disabled', 'true')
    await user.click(card(1))
    expect(socket.emitsOf('card:flip')).toHaveLength(0)
  })

  it('shows duration and total moves on the result screen', async () => {
    await mountRoom('es', roomView({
      phase: 'finished', result: { kind: 'win', winner: 0, reason: 'completed' }, summary: { durationMs: 65_000, totalMoves: 21 },
    }))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    expect(screen.getByText(/1:05/)).toBeInTheDocument()
    expect(screen.getByText(/21 movimientos/)).toBeInTheDocument()
  })

  it('names the winner when the rival wins and says draw on a tie', async () => {
    const { push } = await mountRoom('es', roomView({ phase: 'finished', result: { kind: 'win', winner: 1, reason: 'completed' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(screen.getByRole('heading', { name: 'Ganó Zorro: ¡la próxima es tuya!' })).toBeInTheDocument()
    push(roomView({ version: 2, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(screen.getByRole('heading', { name: 'Empate' })).toBeInTheDocument()
  })

  it('has every versus string in both languages', () => {
    expect(Object.keys(translations.es.versus).sort()).toEqual(Object.keys(translations.en.versus).sort())
  })

  it('shows only the result when a finished room comes back without a board (rebuilt after retention or on another process)', async () => {
    const { container } = await mountRoom('es', roomView({ phase: 'finished', board: [], result: { kind: 'win', winner: 0, reason: 'completed' }, summary: { durationMs: 60_000, totalMoves: 20 }, rematch: { state: 'unavailable' } }))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    expect(screen.queryByLabelText(translations.es.versus.boardLabel)).not.toBeInTheDocument()
    expect(container.querySelector('.deck-wrapper')).toBeNull()
  })
})
