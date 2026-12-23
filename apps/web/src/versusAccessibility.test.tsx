import type { RoomView } from '@memory-game/game'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { liveRegion, mountRoom, roomView, SERVER_NOW, withCards } from './test/versusRoom'

const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()

afterEach(() => vi.useRealTimers())

describe('announcements', () => {
  it('announces turn changes, flips and pairs in one polite live region, and leaves the pause to its dialog', async () => {
    const { container, push } = await mountRoom('es', roomView())
    const live = liveRegion(container)
    expect(container.querySelectorAll('[aria-live]')).toHaveLength(1)
    expect(live).toHaveTextContent('Tu turno')
    push(roomView({ version: 2, board: withCards({ 3: { state: 'up', pairId: 4 } }) }))
    expect(live).not.toHaveTextContent('volteó') // my own flip: the focused card already says it
    push(roomView({ version: 3, turn: 1 }))
    expect(live).toHaveTextContent('Turno de Zorro')
    push(roomView({ version: 4, turn: 1, board: withCards({ 5: { state: 'up', pairId: 7 } }) }))
    expect(live).toHaveTextContent('Zorro volteó la carta 6: Foca')
    push(roomView({ version: 5, turn: 1 }))
    push(roomView({ version: 6, turn: 1, phase: 'paused', deadlines: { absentSeat: 1, graceEndsAt: at(60) }, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
    ] }))
    expect(live).not.toHaveTextContent('se desconectó') // the pause dialog says it
    expect(screen.getByRole('dialog', { name: 'Partida en pausa' })).toBeInTheDocument()
  })

  it('announces a found pair and the result, in English too', async () => {
    const { container, push } = await mountRoom('en', roomView())
    push(roomView({
      version: 2, board: withCards({ 0: { state: 'matched', pairId: 4, by: 0 }, 1: { state: 'matched', pairId: 4, by: 0 } }),
      players: [
        { seat: 0, nickname: 'Ana', isGuest: true, moves: 1, pairs: 1, connected: true },
        { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true },
      ],
    }))
    expect(liveRegion(container)).toHaveTextContent('Pair found by Ana')
    push(roomView({ version: 3, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    // The result dialog says the headline by its title, so the live region stays quiet.
    expect(liveRegion(container)).not.toHaveTextContent('Draw')
    expect(await screen.findByRole('dialog', { name: 'Draw' }, { timeout: 3000 })).toBeInTheDocument()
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

describe('announcements after mount', () => {
  const opponentWithWarning = { inactivityWarningAt: at(-1), inactivityForfeitAt: at(60) }

  it('announces the inactivity warning when it begins', async () => {
    const { container, push } = await mountRoom('es', roomView({ turn: 1 }))
    push(roomView({ version: 2, turn: 1, deadlines: opponentWithWarning }))
    expect(liveRegion(container)).toHaveTextContent('Zorro lleva un rato sin jugar')
  })

  it('announces a rematch offer and each later rematch state when it begins', async () => {
    const finished = (version: number, rematch: RoomView['rematch'], deadlines = {}) =>
      roomView({ version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 }, rematch, deadlines })
    const { container, push } = await mountRoom('es', finished(1, { state: 'none' }))
    const live = liveRegion(container)
    push(finished(2, { state: 'offered', offeredBy: 1, offerId: '9c2d4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3e' }, { rematchExpiresAt: at(30) }))
    expect(live).toHaveTextContent('Zorro quiere la revancha.')
    push(finished(3, { state: 'expired' }))
    expect(live).toHaveTextContent('La oferta de revancha venció.')
    push(finished(4, { state: 'cancelled' }))
    expect(live).toHaveTextContent('La revancha se canceló porque alguien salió.')
  })

  it('announces my own rematch offer as waiting, and a rejection', async () => {
    const finished = (version: number, rematch: RoomView['rematch'], deadlines = {}) =>
      roomView({ version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 }, rematch, deadlines })
    const { container, push } = await mountRoom('en', finished(1, { state: 'none' }))
    push(finished(2, { state: 'offered', offeredBy: 0, offerId: '9c2d4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3e' }, { rematchExpiresAt: at(30) }))
    expect(liveRegion(container)).toHaveTextContent('Waiting for Zorro to answer')
    push(finished(3, { state: 'rejected' }))
    expect(liveRegion(container)).toHaveTextContent('The rematch was declined.')
  })
})

describe('focus and keyboard', () => {
  it('moves focus to the main action of the result when the match ends', async () => {
    const { push } = await mountRoom('es', roomView())
    push(roomView({ version: 2, phase: 'finished', result: { kind: 'win', winner: 0, reason: 'completed' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(await screen.findByRole('button', { name: 'Pedir revancha' }, { timeout: 3000 })).toHaveFocus()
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
    const other = await mountRoom('es', roomView({ turn: 1, deadlines }))
    expect(within(other.container.querySelector<HTMLElement>('[data-inactivity]')!).getByText(/Zorro lleva un rato sin jugar/)).toBeInTheDocument()
    const mine = await mountRoom('es', roomView({ turn: 0, deadlines }))
    expect(within(mine.container.querySelector<HTMLElement>('[data-inactivity]')!).getByText(/Llevas un rato sin jugar/)).toBeInTheDocument()
  })
})

describe('announcement audit: each change is spoken once, by the dialog or by the live region, never both', () => {
  const liveTexts = (container: HTMLElement) => [...container.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent ?? '').join(' | ')
  const finishedWith = (version: number, rematch: RoomView['rematch'], deadlines = {}) =>
    roomView({ version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1000, totalMoves: 2 }, rematch, deadlines })

  it('a pause is in the dialog, not in the live regions', async () => {
    const { container, push } = await mountRoom('es', roomView({ turn: 1 }))
    push(roomView({ version: 2, turn: 1, phase: 'paused', deadlines: { absentSeat: 1, graceEndsAt: at(120) }, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
    ] }))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/Zorro se desconectó/)
    expect(liveTexts(container)).not.toContain('se desconectó')
  })

  it('the result is in the dialog name, and a later offer is spoken once, only inside the dialog', async () => {
    const { container, push } = await mountRoom('es', finishedWith(1, { state: 'none' }))
    expect(screen.getByRole('dialog', { name: 'Empate' })).toBeInTheDocument()
    expect(liveTexts(container)).not.toContain('Empate')
    push(finishedWith(2, { state: 'offered', offeredBy: 1, offerId: '9c2d4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3e' }, { rematchExpiresAt: at(30) }))
    expect(liveTexts(container).match(/Zorro quiere la revancha/g)).toHaveLength(1)
  })

  it('flips and turns are still spoken, and a face-down card never reveals its face', async () => {
    const { container, push } = await mountRoom('es', roomView({ turn: 1 }))
    push(roomView({ version: 2, turn: 1, board: withCards({ 5: { state: 'up', pairId: 7 } }) }))
    expect(liveTexts(container)).toContain('Zorro volteó la carta 6: Foca')
    expect(liveTexts(container)).not.toMatch(/carta (?!6)\d+:/)
  })

  it('a new offer replacing an expired one in the same batch is announced once, inside the open dialog', async () => {
    const offered = (version: number, offerId: string) => finishedWith(version, { state: 'offered', offeredBy: 1, offerId }, { rematchExpiresAt: at(30) })
    const { container, socket } = await mountRoom('es', offered(1, '9c2d4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3e'))
    act(() => {
      socket.serverEmit('room:state', finishedWith(2, { state: 'expired' }))
      socket.serverEmit('room:state', offered(3, '11111111-3c1c-4d52-8d5f-0c8e9b1a2b3e'))
    })
    expect(liveTexts(container).match(/Zorro quiere la revancha/g)).toHaveLength(1)
  })
})
