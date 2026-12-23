import type { RoomView } from '@memory-game/game'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountRoom, NEXT_ID, OFFER_ID, roomView, SERVER_NOW } from './test/versusRoom'

const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()
const fakeClock = () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(Date.parse(SERVER_NOW))
}
const summary = { durationMs: 65_000, totalMoves: 21 }
const scored: RoomView['players'] = [
  { seat: 0, nickname: 'Ana', isGuest: true, moves: 11, pairs: 8, connected: true },
  { seat: 1, nickname: 'Zorro', isGuest: true, moves: 10, pairs: 5, connected: true },
]
const finished = (overrides: Partial<RoomView> = {}) =>
  roomView({ phase: 'finished', players: scored, result: { kind: 'win', winner: 0, reason: 'completed' }, summary, ...overrides })
const offer = (by: 0 | 1, offerId = OFFER_ID, version = 2) =>
  finished({ version, rematch: { state: 'offered', offeredBy: by, offerId }, deadlines: { rematchExpiresAt: at(30) } })
const escape = () => {
  const dialog = screen.getByRole('dialog') as HTMLDialogElement
  const cancel = new Event('cancel', { cancelable: true })
  act(() => {
    dialog.dispatchEvent(cancel)
    if (!cancel.defaultPrevented) dialog.close()
  })
}

afterEach(() => vi.useRealTimers())

describe('result dialog', () => {
  it('opens at once on a room that is already finished, with the win headline, description and focus on the main action', async () => {
    await mountRoom('es', finished())
    const dialog = screen.getByRole('dialog', { name: '¡Ganaste!' })
    expect(dialog).toHaveAccessibleDescription(/Duración 1:05 · 21 movimientos en total/)
    expect(within(dialog).getByRole('button', { name: 'Pedir revancha' })).toHaveFocus()
  })

  it.each([
    ['es', { kind: 'win', winner: 1, reason: 'completed' }, 'Ganó Zorro: ¡la próxima es tuya!'],
    ['es', { kind: 'draw' }, 'Empate'],
    ['en', { kind: 'win', winner: 1, reason: 'completed' }, 'Zorro won: the next one is yours!'],
    ['en', { kind: 'draw' }, 'Draw'],
  ] as const)('says the outcome in %s: %s', async (language, result, headline) => {
    await mountRoom(language, finished({ result }))
    expect(screen.getByRole('dialog', { name: headline })).toBeInTheDocument()
  })

  it('shows the big score in player colors, names with initials, and per-player pairs and moves', async () => {
    await mountRoom('es', finished())
    const dialog = screen.getByRole('dialog')
    const score = dialog.querySelector('[data-score]')!
    expect(score).toHaveTextContent('8 – 5')
    expect(score.querySelector('[data-player="you"]')).toHaveTextContent('8')
    expect(score.querySelector('[data-player="rival"]')).toHaveTextContent('5')
    const you = within(dialog).getByRole('group', { name: 'Ana (tú)' })
    expect(you).toHaveTextContent('A')
    expect(you).toHaveTextContent('8 parejas')
    expect(you).toHaveTextContent('11 movimientos')
    expect(within(dialog).getByRole('group', { name: 'Zorro' })).toHaveTextContent('5 parejas')
  })

  it('says why a forfeit happened', async () => {
    await mountRoom('es', finished({ forfeitCause: 'disconnect', result: { kind: 'win', winner: 0, reason: 'forfeit' } }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Zorro se desconectó y abandonó la partida.')
  })
})

describe('result delay', () => {
  it('waits 800 ms after the last pair is observed', async () => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(finished({ version: 2 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(799))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
  })

  it('opens at once after a forfeit', async () => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(finished({ version: 2, forfeitCause: 'leave', result: { kind: 'win', winner: 0, reason: 'forfeit' } }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('opens at once when the result has no board', async () => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(finished({ version: 2, board: [] }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('never opens if the room moved to another match during the delay', async () => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(finished({ version: 2 }))
    push(roomView({ matchId: NEXT_ID, version: 1 }))
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not leave its timer behind when the room unmounts', async () => {
    fakeClock()
    // Mounting leaves some timers of the socket behind; the delay of the result must add none.
    const left = async (next: RoomView) => {
      const before = vi.getTimerCount()
      const { push, unmount } = await mountRoom('es', roomView())
      push(next)
      unmount()
      return vi.getTimerCount() - before
    }
    const baseline = await left(roomView({ version: 2 }))
    expect(await left(finished({ version: 2 }))).toBe(baseline)
  })

  it('does not announce the headline in the live region: the dialog title says it', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView())
    push(finished({ version: 2 }))
    expect(container.querySelector('[aria-live]')).not.toHaveTextContent('Ganaste')
  })
})

describe('closing the result', () => {
  it('Escape and "Ver tablero" leave a result bar with the score and the main action, and "Ver resultado" reopens', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', finished())
    escape()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const bar = screen.getByRole('group', { name: 'Resultado' })
    expect(bar).toHaveTextContent('¡Ganaste!')
    expect(bar).toHaveTextContent('8 – 5')
    expect(screen.getByRole('region', { name: 'Tablero 1 contra 1' })).toBeInTheDocument()
    await user.click(within(bar).getByRole('button', { name: 'Pedir revancha' }))
    expect(socket.emitsOf('rematch:request')).toHaveLength(1)
    await user.click(within(bar).getByRole('button', { name: 'Ver resultado' }))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver tablero' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Resultado' })).toBeInTheDocument()
  })

  it('returns the focus to the bar when there is no board', async () => {
    await mountRoom('es', finished({ board: [], rematch: { state: 'unavailable' } }))
    escape()
    expect(screen.getByRole('group', { name: 'Resultado' })).toHaveFocus()
  })

  it('"Volver al inicio" leaves the room', async () => {
    const user = userEvent.setup()
    const { onLeave } = await mountRoom('es', finished())
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Volver al inicio' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
  })
})

describe('rematch offer in the dialog', () => {
  it('shows the incoming offer with a draining bar and answers it', async () => {
    fakeClock()
    const { socket } = await mountRoom('es', offer(1, OFFER_ID, 1))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Zorro quiere la revancha.')
    const bar = dialog.querySelector('[data-progress]')!
    expect(bar).toHaveAttribute('data-progress', '1')
    act(() => vi.advanceTimersByTime(15_000))
    expect(bar).toHaveAttribute('data-progress', '0.5')
    expect(within(dialog).getByRole('button', { name: 'Aceptar revancha' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rechazar' }))
    expect(socket.emitsOf('rematch:respond')[0]?.payload).toMatchObject({ offerId: OFFER_ID, accept: false })
  })

  it('shows the requester waiting for the answer with the same bar', async () => {
    fakeClock()
    await mountRoom('es', offer(0, OFFER_ID, 1))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Esperando la respuesta de Zorro…')
    expect(dialog.querySelector('[data-progress]')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Aceptar revancha' })).not.toBeInTheDocument()
  })

  it('reopens a closed result once per offer, not again for the same offer', async () => {
    const { push } = await mountRoom('es', finished({ version: 1 }))
    escape()
    push(offer(1, OFFER_ID, 2))
    expect(screen.getByRole('dialog')).toHaveTextContent('Zorro quiere la revancha.')
    escape()
    push(offer(1, OFFER_ID, 3))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    push(offer(1, '11111111-3c1c-4d52-8d5f-0c8e9b1a2b3e', 4))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('does not reopen for my own offer', async () => {
    const { push } = await mountRoom('es', finished({ version: 1 }))
    escape()
    push(offer(0))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes without waiting when the rematch is accepted', async () => {
    const { push } = await mountRoom('es', offer(1, OFFER_ID, 1))
    push(finished({ version: 2, rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } } }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Resultado' })).not.toBeInTheDocument()
    expect(screen.getAllByText('Empezando la revancha…').length).toBeGreaterThan(0)
  })

  it('speaks a new rematch state once, inside the open dialog', async () => {
    const { container, push } = await mountRoom('es', finished({ version: 1 }))
    push(offer(1, OFFER_ID, 2))
    const inside = screen.getByRole('dialog').querySelector('[aria-live="polite"]')!
    expect(inside).toHaveTextContent('Zorro quiere la revancha.')
    const room = [...container.querySelectorAll('[aria-live="polite"]')].find(region => !region.closest('dialog'))!
    expect(room.textContent).toBe('')
  })
})

describe('states with no open offer', () => {
  it.each(['rejected', 'expired'] as const)('offers the request again after %s', async state => {
    await mountRoom('es', finished({ rematch: { state } }))
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez' })).toBeInTheDocument()
  })

  it('explains an unavailable rematch without a request', async () => {
    await mountRoom('es', finished({ rematch: { state: 'unavailable' } }))
    expect(screen.getByRole('dialog')).toHaveTextContent('La revancha ya no está disponible. Puedes crear un reto nuevo.')
    expect(screen.queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
  })
})

describe('review fixes', () => {
  it('a reopened offer is conveyed by the dialog description and not sent to its live region', async () => {
    const { container, push } = await mountRoom('es', finished({ version: 1 }))
    escape()
    push(offer(1, OFFER_ID, 2))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(/Zorro quiere la revancha\./)
    const regions = [...container.querySelectorAll('[aria-live="polite"]')]
    expect(regions.map(region => region.textContent)).toEqual(['', ''])
  })

  it('entering a room with an incoming offer: the description has it and the live regions stay quiet', async () => {
    const { container } = await mountRoom('es', offer(1, OFFER_ID, 1))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/Zorro quiere la revancha\./)
    expect([...container.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent)).toEqual(['', ''])
  })

  it('an offer that arrives while the dialog is open is spoken once, inside it', async () => {
    const { container, push } = await mountRoom('es', finished({ version: 1 }))
    push(offer(1, OFFER_ID, 2))
    const regions = [...container.querySelectorAll('[aria-live="polite"]')]
    expect(regions.filter(region => region.textContent?.includes('Zorro quiere la revancha.'))).toEqual([screen.getByRole('dialog').querySelector('[aria-live]')])
  })

  it('the bar shows the rematch state after requesting with the dialog closed', async () => {
    const user = userEvent.setup()
    const { push } = await mountRoom('es', finished({ version: 1 }))
    escape()
    const bar = () => screen.getByRole('group', { name: 'Resultado' })
    await user.click(within(bar()).getByRole('button', { name: 'Pedir revancha' }))
    push(offer(0, OFFER_ID, 2))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(bar()).toHaveTextContent('Esperando la respuesta de Zorro…')
    expect(within(bar()).queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
    push(finished({ version: 3, rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } } }))
    expect(bar()).toHaveTextContent('Empezando la revancha…')
  })

  it('an offer that reopens the closed result is said once across the description and the live regions', async () => {
    const { container, push } = await mountRoom('es', finished({ version: 1 }))
    escape()
    expect(screen.getByRole('group', { name: 'Resultado' })).toBeInTheDocument()
    push(offer(1, OFFER_ID, 2))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAccessibleDescription(/Zorro quiere la revancha\./)
    const spoken = [...container.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent).join('|')
    expect(spoken).not.toContain('quiere la revancha')
  })
})
