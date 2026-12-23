import type { RoomView } from '@memory-game/game'
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveRegion, mountRoom, NEXT_ID, roomView, SERVER_NOW } from './test/versusRoom'

const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()
const players = (rivalConnected: boolean): RoomView['players'] => [
  { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
  { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: rivalConnected },
]
const paused = (version = 2) =>
  roomView({ version, phase: 'paused', deadlines: { absentSeat: 1, graceEndsAt: at(60) }, players: players(false) })
const fakeClock = () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(Date.parse(SERVER_NOW))
}

afterEach(() => vi.useRealTimers())

describe('pause dialog', () => {
  it('opens on pause, labelled by its title and described by the existing banner text, with focus on the title', async () => {
    const { push } = await mountRoom('es', roomView())
    push(paused())
    const dialog = screen.getByRole('dialog', { name: 'Partida en pausa' })
    expect(dialog).toHaveAccessibleDescription('Zorro se desconectó. Si no vuelve a tiempo, perderá por abandono.')
    expect(screen.getByRole('heading', { name: 'Partida en pausa' })).toHaveFocus()
    expect(within(dialog).getAllByRole('button')).toHaveLength(1)
    expect(within(dialog).getByRole('button', { name: 'Abandonar la partida' })).toBeInTheDocument()
  })

  it('is in English too', async () => {
    const { push } = await mountRoom('en', roomView())
    push(paused())
    expect(screen.getByRole('dialog', { name: 'Match paused' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave the match' })).toBeInTheDocument()
  })

  it('shows the grace seconds from the server deadline inside a ring', async () => {
    fakeClock()
    const { container } = await mountRoom('es', paused(1))
    const number = container.querySelector('[data-countdown]')!
    expect(number).toHaveTextContent('60')
    expect(number).toHaveAttribute('aria-hidden', 'true')
    act(() => vi.advanceTimersByTime(5000))
    expect(number).toHaveTextContent('55')
  })

  it('cannot be dismissed with Escape', async () => {
    const { push } = await mountRoom('es', roomView())
    push(paused())
    const cancel = new Event('cancel', { cancelable: true })
    screen.getByRole('dialog').dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Partida en pausa' })).toBeInTheDocument()
  })

  it('asks for confirmation before leaving, and only the confirmation sends room:leave', async () => {
    const user = userEvent.setup()
    const { push, socket, onLeave } = await mountRoom('es', roomView())
    push(paused())
    await user.click(screen.getByRole('button', { name: 'Abandonar la partida' }))
    expect(screen.getByText('Si sales, pierdes la partida.')).toBeInTheDocument()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Seguir esperando' }))
    expect(screen.queryByText('Si sales, pierdes la partida.')).not.toBeInTheDocument()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Abandonar la partida' }))
    await user.click(screen.getByRole('button', { name: 'Abandonar' }))
    expect(socket.emitsOf('room:leave')).toHaveLength(1)
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('closes by itself when the rival returns, shows a brief notice and focuses the board', async () => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(paused())
    push(roomView({ version: 3 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('¡Zorro volvió!')
    expect(screen.getByRole('region', { name: 'Tablero 1 contra 1' })).toHaveFocus()
    act(() => vi.advanceTimersByTime(3000))
    expect(screen.queryByText('¡Zorro volvió!')).not.toBeInTheDocument()
  })

  it('does not repeat the pause text in the live region, but keeps the 60 second mark once', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView())
    push(paused())
    const live = liveRegion(container)
    expect(live).not.toHaveTextContent('se desconectó')
    expect(live).toHaveTextContent('Quedan 60 segundos.')
    push(roomView({ version: 3 }))
    expect(live).not.toHaveTextContent('La partida continúa')
  })
})

describe('leaving an active match', () => {
  it('asks the same confirmation from the header while playing, and leaves only when confirmed', async () => {
    const user = userEvent.setup()
    const { socket, onLeave } = await mountRoom('es', roomView())
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    const dialog = screen.getByRole('dialog', { name: '¿Abandonar la partida?' })
    expect(dialog).toHaveTextContent('Si sales, pierdes la partida.')
    expect(onLeave).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Seguir jugando' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abandonar' }))
    expect(socket.emitsOf('room:leave')).toHaveLength(1)
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('leaves at once outside an active match', async () => {
    const user = userEvent.setup()
    const { onLeave } = await mountRoom('es', roomView({ phase: 'waiting' }))
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('never emits room:leave when the room unmounts, the connection drops or the tab is reloaded away', async () => {
    const { socket, unmount, push } = await mountRoom('es', roomView())
    act(() => socket.drop())
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
    act(() => socket.open())
    push(paused(2))
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(new Event('beforeunload'))
    unmount()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
  })
})

describe('closure dialog', () => {
  it.each([
    ['cancelled', 'Partida cancelada', /se actualizó/],
    ['expired', 'Reto vencido', /El reto venció/],
  ] as const)('shows a %s room in a dialog with the reason and a way home', async (phase, title, reason) => {
    const user = userEvent.setup()
    const { socket, onLeave } = await mountRoom('es', roomView({ phase }))
    const dialog = screen.getByRole('dialog', { name: title })
    expect(dialog).toHaveAccessibleDescription(reason)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const home = within(dialog).getByRole('button', { name: 'Volver al inicio' })
    expect(home).toHaveFocus()
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    await user.click(home)
    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(socket.emitsOf('room:leave').length).toBeLessThanOrEqual(1)
  })

  it('does not repeat the reason in the live region', async () => {
    const { container } = await mountRoom('es', roomView({ phase: 'cancelled' }))
    expect(liveRegion(container)).not.toHaveTextContent('se actualizó')
  })

  it('wins over a pause when both could apply', async () => {
    const { push } = await mountRoom('es', roomView())
    push(paused())
    push(roomView({ version: 3, phase: 'cancelled', cancelReason: 'both-absent' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
  })
})

describe('own reconnection', () => {
  it('covers the board with a veil that says "Reconectando…" and keeps flips blocked', async () => {
    const { socket } = await mountRoom('es', roomView())
    act(() => socket.drop())
    expect(screen.getByRole('status')).toHaveTextContent('Reconectando…')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.click(document.querySelector('[data-state]')!)
    expect(socket.emitsOf('card:flip')).toHaveLength(0)
  })

  it('keeps a readable status when there is no board', async () => {
    const { socket } = await mountRoom('es', roomView({ phase: 'waiting' }))
    act(() => socket.drop())
    expect(screen.getByRole('status')).toHaveTextContent('Reconectando…')
  })
})

describe('live announcements while a dialog is open', () => {
  const roomLevelRegions = (container: HTMLElement) =>
    [...container.querySelectorAll('[aria-live="polite"]')].filter(region => !region.closest('dialog'))

  it('speaks inside the open dialog, not in the inert room-level region, and keeps the 60 second mark once', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView())
    push(paused())
    const dialog = screen.getByRole('dialog')
    const inside = dialog.querySelector('[aria-live="polite"]')!
    expect(inside).toHaveTextContent('Quedan 60 segundos.')
    expect(roomLevelRegions(container).map(region => region.textContent)).toEqual([''])
    act(() => vi.advanceTimersByTime(30_000))
    expect(inside).toHaveTextContent('Quedan 30 segundos.')
    expect(inside.textContent).not.toContain('Quedan 60')
  })

  it('goes back to the room-level region once the dialog closes', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView())
    push(paused())
    push(roomView({ version: 3, turn: 1 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(roomLevelRegions(container)[0]).toHaveTextContent('Turno de Zorro')
  })
})

describe('the header leave confirmation does not outlive its moment', () => {
  it('does not come back after a pause that replaced it, and the board gets the focus on resume', async () => {
    const user = userEvent.setup()
    const { push } = await mountRoom('es', roomView())
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    expect(screen.getByRole('dialog', { name: '¿Abandonar la partida?' })).toBeInTheDocument()
    push(paused())
    expect(screen.getByRole('dialog', { name: 'Partida en pausa' })).toBeInTheDocument()
    push(roomView({ version: 3 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Tablero 1 contra 1' })).toHaveFocus()
  })

  it('does not come back for the next match after the match ended', async () => {
    const user = userEvent.setup()
    const { push } = await mountRoom('es', roomView())
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    push(roomView({ version: 2, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    push(roomView({ matchId: NEXT_ID, version: 1 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('stays open while the turn passes inside the same active phase', async () => {
    const user = userEvent.setup()
    const { push } = await mountRoom('es', roomView())
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    push(roomView({ version: 2, phase: 'resolving' }))
    expect(screen.getByRole('dialog', { name: '¿Abandonar la partida?' })).toBeInTheDocument()
  })
})

describe('the return notice', () => {
  it('is dropped when the match changes before it expires', async () => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(paused())
    push(roomView({ version: 3 }))
    expect(screen.getByText('¡Zorro volvió!')).toBeInTheDocument()
    push(roomView({ matchId: NEXT_ID, version: 1 }))
    expect(screen.queryByText('¡Zorro volvió!')).not.toBeInTheDocument()
  })
})

describe('announcements are spoken once, where they happened', () => {
  const regions = (container: HTMLElement) => ({
    room: [...container.querySelectorAll('[aria-live="polite"]')].find(region => !region.closest('dialog')),
    dialog: container.querySelector('dialog [aria-live="polite"]'),
  })

  it('does not re-speak a pause milestone in the room region when the pause ends', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView())
    push(paused())
    expect(regions(container).dialog).toHaveTextContent('Quedan 60 segundos.')
    push(roomView({ version: 3 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(regions(container).room!.textContent).toBe('')
  })

  it('does not hand an earlier message to a dialog that opens with no new event', async () => {
    const user = userEvent.setup()
    const { container } = await mountRoom('es', roomView())
    expect(regions(container).room).toHaveTextContent('Tu turno')
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    expect(regions(container).dialog!.textContent).toBe('')
    expect(regions(container).room!.textContent).toBe('')
    await user.click(screen.getByRole('button', { name: 'Seguir jugando' }))
    expect(regions(container).room!.textContent).toBe('')
  })
})

describe('the leave confirmation belongs to one match', () => {
  it('is dropped by a direct change to another active match', async () => {
    const user = userEvent.setup()
    const { push } = await mountRoom('es', roomView())
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    expect(screen.getByRole('dialog', { name: '¿Abandonar la partida?' })).toBeInTheDocument()
    push(roomView({ matchId: NEXT_ID, version: 1 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('the return notice ends with the match', () => {
  it.each([
    ['finished', { phase: 'finished' as const, result: { kind: 'draw' as const }, summary: { durationMs: 1000, totalMoves: 2 } }],
    ['cancelled', { phase: 'cancelled' as const, cancelReason: 'both-absent' as const }],
    ['expired', { phase: 'expired' as const }],
  ])('is dropped when the room becomes %s right after the resume', async (_name, ending) => {
    fakeClock()
    const { push } = await mountRoom('es', roomView())
    push(paused())
    push(roomView({ version: 3 }))
    expect(screen.getByText('¡Zorro volvió!')).toBeInTheDocument()
    push(roomView({ version: 4, ...ending }))
    expect(screen.queryByText('¡Zorro volvió!')).not.toBeInTheDocument()
  })
})
