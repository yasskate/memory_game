import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveRegion, mountRoom, roomView, SERVER_NOW, withCards } from './test/versusRoom'

const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()

afterEach(() => vi.useRealTimers())

describe('announcements', () => {
  it('announces turn changes, flips, pairs and pauses in one polite live region', async () => {
    const { container, push } = await mountRoom('es', roomView())
    const live = liveRegion(container)
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1)
    expect(live).toHaveTextContent('Tu turno')
    push(roomView({ version: 2, board: withCards({ 3: { state: 'up', pairId: 4 } }) }))
    expect(live).toHaveTextContent('Ana volteó la carta 4: Zorro')
    push(roomView({ version: 3, turn: 1 }))
    expect(live).toHaveTextContent('Turno de Zorro')
    push(roomView({ version: 4, turn: 1, phase: 'paused', deadlines: { absentSeat: 1, graceEndsAt: at(60) }, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
    ] }))
    expect(live).toHaveTextContent('Zorro se desconectó')
  })

  it('announces a found pair and the result, in English too', async () => {
    const { container, push } = await mountRoom('en', roomView())
    push(roomView({
      version: 2, board: withCards({ 0: { state: 'matched', pairId: 4 }, 1: { state: 'matched', pairId: 4 } }),
      players: [
        { seat: 0, nickname: 'Ana', isGuest: true, moves: 1, pairs: 1, connected: true },
        { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true },
      ],
    }))
    expect(liveRegion(container)).toHaveTextContent('Pair found by Ana')
    push(roomView({ version: 3, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(liveRegion(container)).toHaveTextContent('Draw')
  })

  it('announces countdowns only at 60, 30, 10 and 0 seconds, and keeps the ticking number out of live regions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(Date.parse(SERVER_NOW))
    const { container, push } = await mountRoom('es', null)
    push(roomView({ phase: 'paused', deadlines: { absentSeat: 1, graceEndsAt: at(60) }, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
    ] }))
    const seen: (number | string)[] = []
    for (let second = 0; second <= 61; second++) {
      const text = liveRegion(container).textContent ?? ''
      const key = /Quedan (\d+) segundos/.exec(text)?.[1] ?? (/plazo/.test(text) ? 'end' : null)
      if (key !== null && seen.at(-1) !== (key === 'end' ? 'end' : Number(key))) seen.push(key === 'end' ? 'end' : Number(key))
      act(() => vi.advanceTimersByTime(1000))
    }
    expect(seen).toEqual([60, 30, 10, 'end'])
    expect(container.querySelector('[data-countdown]')).toHaveAttribute('aria-hidden', 'true')
  })

  it('counts against the server clock, not the local one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(Date.parse(SERVER_NOW) + 5_000) // the local clock is 5 s ahead of the server
    const { container } = await mountRoom('es', roomView({ phase: 'paused', deadlines: { absentSeat: 1, graceEndsAt: at(60) }, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
    ] }))
    expect(container.querySelector('[data-countdown]')).toHaveTextContent('60')
  })
})

describe('focus and keyboard', () => {
  it('moves focus to the result when the match ends', async () => {
    const { push } = await mountRoom('es', roomView())
    push(roomView({ version: 2, phase: 'finished', result: { kind: 'win', winner: 0, reason: 'completed' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(screen.getByRole('heading', { name: '¡Ganaste!' })).toHaveFocus()
  })

  it('returns focus to the board when the connection comes back', async () => {
    const { socket } = await mountRoom('es', roomView())
    act(() => socket.drop())
    expect(screen.getByRole('status')).toHaveTextContent('Reconectando…')
    act(() => socket.open())
    await act(async () => {})
    socket.emitsOf('room:join').at(-1)!.ack!({ ok: true, seat: 0 })
    await act(async () => {})
    act(() => socket.serverEmit('room:state', roomView({ version: 2 })))
    expect(screen.getByRole('region', { name: 'Tablero 1 contra 1' })).toHaveFocus()
  })

  it('plays with the keyboard alone: Tab reaches a card and Enter flips it', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', roomView())
    for (let i = 0; i < 10 && !document.activeElement?.matches('[data-state]'); i++) await user.tab()
    await user.keyboard('{Enter}')
    expect(socket.emitsOf('card:flip')).toHaveLength(1)
  })

  it('warns both players of inactivity with a countdown to the forfeit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(Date.parse(SERVER_NOW))
    const deadlines = { inactivityWarningAt: at(-1), inactivityForfeitAt: at(60) }
    await mountRoom('es', roomView({ turn: 1, deadlines }))
    expect(screen.getByText(/Zorro lleva un rato sin jugar/)).toBeInTheDocument()
    await mountRoom('es', roomView({ turn: 0, deadlines }))
    expect(screen.getByText(/Llevas un rato sin jugar/)).toBeInTheDocument()
  })
})
