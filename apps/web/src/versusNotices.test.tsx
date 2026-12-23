import type { RoomView } from '@memory-game/game'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNormalTitle } from './utils/documentTitle'
import { mountRoom, NEXT_ID, roomView, SERVER_NOW, withCards } from './test/versusRoom'

const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()
const fakeClock = () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(Date.parse(SERVER_NOW))
}
const away: RoomView['players'] = [
  { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
  { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
]
const board = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-board-area]')!

afterEach(() => {
  vi.useRealTimers()
  setHidden(false)
  document.title = 'Memo Clash'
})

/** Controls `document.hidden` and tells the page, as a browser does. */
const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('turn indicator', () => {
  it('says "Tu turno" with my dot and keeps the board bright', async () => {
    const { container } = await mountRoom('es', roomView({ turn: 0 }))
    const pill = container.querySelector('[data-turn-pill]')!
    expect(pill).toHaveTextContent('Tu turno')
    expect(pill.querySelector('[data-player="you"]')).toBeInTheDocument()
    expect(board(container)).toHaveAttribute('data-dimmed', 'false')
  })

  it('says whose turn it is with the rival dot, dims the board and keeps cards focusable and guarded', async () => {
    const { container, socket } = await mountRoom('en', roomView({ turn: 1 }))
    const pill = container.querySelector('[data-turn-pill]')!
    expect(pill).toHaveTextContent("Zorro's turn")
    expect(pill.querySelector('[data-player="rival"]')).toBeInTheDocument()
    expect(board(container)).toHaveAttribute('data-dimmed', 'true')
    const card = container.querySelector<HTMLElement>('[data-state]')!
    expect(card).toHaveAttribute('aria-disabled', 'true')
    expect(card.tabIndex).toBeGreaterThanOrEqual(0)
    fireEvent.click(card)
    expect(socket.emitsOf('card:flip')).toHaveLength(0)
  })

  it('shows no turn pill and no dimming while paused', async () => {
    const { container } = await mountRoom('es', roomView({ turn: 1, phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } }))
    expect(container.querySelector('[data-turn-pill]')).toBeNull()
    expect(board(container)).toHaveAttribute('data-dimmed', 'false')
  })
})

describe('inactivity notice', () => {
  const deadlines = { inactivityWarningAt: at(-1), inactivityForfeitAt: at(60) }

  it.each([
    [0, /Llevas un rato sin jugar/],
    [1, /Zorro lleva un rato sin jugar/],
  ])('shows it for turn %s in a sticky banner inside the board area, outside the top panel, without taking focus', async (turn, text) => {
    fakeClock()
    const { container } = await mountRoom('es', roomView({ turn: turn as 0 | 1, deadlines }))
    const banner = within(board(container)).getByText(text).closest('[data-inactivity]')!
    expect(banner).toHaveTextContent('60')
    expect(banner.querySelector('[data-countdown]')).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelector('.panel')).not.toHaveTextContent('un rato sin jugar')
    expect(banner).not.toHaveFocus()
    expect(banner.contains(document.activeElement)).toBe(false)
  })

  it('is not shown before the warning', async () => {
    fakeClock()
    const { container } = await mountRoom('es', roomView({ deadlines: { inactivityWarningAt: at(10), inactivityForfeitAt: at(70) } }))
    expect(container.querySelector('[data-inactivity]')).toBeNull()
  })
})

describe('tab title', () => {
  const rematchOffer = (version: number) =>
    roomView({
      version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 },
      rematch: { state: 'offered', offeredBy: 1, offerId: '9c2d4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3e' }, deadlines: { rematchExpiresAt: at(30) },
    })

  it('leaves the title alone while the tab is visible', async () => {
    await mountRoom('es', roomView({ turn: 0 }))
    expect(document.title).toBe('Memo Clash')
  })

  it('shows my turn only while hidden, and restores it when the tab is visible again', async () => {
    await mountRoom('es', roomView({ turn: 0 }))
    act(() => setHidden(true))
    expect(document.title).toBe('Tu turno · Memo Clash')
    act(() => setHidden(false))
    expect(document.title).toBe('Memo Clash')
  })

  it('prefers the pause, then an incoming rematch offer, then my turn, in both languages', async () => {
    const { push } = await mountRoom('en', roomView({ turn: 0 }))
    act(() => setHidden(true))
    expect(document.title).toBe('Your turn · Memo Clash')
    push(roomView({ version: 2, phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } }))
    expect(document.title).toBe('Paused · Memo Clash')
    push(rematchOffer(3))
    expect(document.title).toBe('Rematch! · Memo Clash')
    push(roomView({ version: 4, turn: 1 }))
    expect(document.title).toBe('Memo Clash')
  })

  it('uses no emoji and the Spanish texts', async () => {
    const { push } = await mountRoom('es', roomView({ turn: 1 }))
    act(() => setHidden(true))
    push(roomView({ version: 2, turn: 1, phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } }))
    expect(document.title).toBe('En pausa · Memo Clash')
    push(rematchOffer(3))
    expect(document.title).toBe('¡Revancha! · Memo Clash')
    expect(document.title).not.toMatch(/\p{Extended_Pictographic}/u)
  })

  it('restores the normal title on leaving the room without overwriting a newer title', async () => {
    const { unmount } = await mountRoom('es', roomView({ turn: 0 }))
    act(() => setHidden(true))
    expect(document.title).toBe('Tu turno · Memo Clash')
    unmount()
    expect(document.title).toBe('Memo Clash')
    // A later screen sets its own title; a stale cleanup must not touch it.
    const second = await mountRoom('es', roomView({ turn: 0 }))
    document.title = 'Otra pantalla'
    second.unmount()
    expect(document.title).toBe('Otra pantalla')
    // The superseded notice is gone for good: a later normal title is not replaced by it.
    setNormalTitle('Memo Clash')
    expect(document.title).toBe('Memo Clash')
  })
})

describe('rematch intro', () => {
  const successor = (turn: 0 | 1, overrides: Partial<RoomView> = {}) => roomView({ matchId: NEXT_ID, code: 'zzzzzzzzzz', version: 1, turn, ...overrides })
  const finishedAccepted = (version = 2) =>
    roomView({
      version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 },
      rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } },
    })

  it.each([
    [1, 'es', '¡Revancha! Empieza Zorro'],
    [0, 'es', '¡Revancha! Empiezas tú'],
    [1, 'en', 'Rematch! Zorro starts'],
    [0, 'en', 'Rematch! You start'],
  ] as const)('shows who starts the successor (turn %s, %s)', async (turn, language, text) => {
    fakeClock()
    const { container, push } = await mountRoom(language, finishedAccepted(1))
    push(successor(turn))
    expect(container.querySelector('[data-rematch-intro]')).toHaveTextContent(text)
  })

  it('does not block flips or take the focus, and goes after the intro time', async () => {
    fakeClock()
    const { container, push, socket } = await mountRoom('es', finishedAccepted(1))
    push(successor(0))
    const pill = container.querySelector('[data-rematch-intro]')!
    expect(pill.contains(document.activeElement)).toBe(false)
    fireEvent.click(container.querySelector<HTMLElement>('[data-state]')!)
    expect(socket.emitsOf('card:flip')).toHaveLength(1)
    act(() => vi.advanceTimersByTime(2999))
    expect(container.querySelector('[data-rematch-intro]')).not.toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(container.querySelector('[data-rematch-intro]')).toBeNull()
  })

  it('disappears on the first flip', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', finishedAccepted(1))
    push(successor(0))
    push(successor(0, { version: 2, board: withCards({ 3: { state: 'up', pairId: 4 } }) }))
    expect(container.querySelector('[data-rematch-intro]')).toBeNull()
  })

  it('is not shown for a match that did not come from an accepted rematch', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView({ version: 1 }))
    push(successor(0))
    expect(container.querySelector('[data-rematch-intro]')).toBeNull()
  })

  it('clears its timer when the room unmounts', async () => {
    fakeClock()
    const { push, unmount } = await mountRoom('es', finishedAccepted(1))
    push(successor(0))
    const during = vi.getTimerCount()
    unmount()
    expect(vi.getTimerCount()).toBeLessThan(during)
  })
})

describe('review fixes', () => {
  it('does not bring the rematch intro back after a pause and resume within its time', async () => {
    fakeClock()
    const { container, push } = await mountRoom('es', roomView({
      version: 1, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 },
      rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } },
    }))
    const next = (version: number, overrides: Partial<RoomView> = {}) => roomView({ matchId: NEXT_ID, code: 'zzzzzzzzzz', version, ...overrides })
    push(next(1))
    expect(container.querySelector('[data-rematch-intro]')).not.toBeNull()
    push(next(2, { phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } }))
    push(next(3))
    expect(container.querySelector('[data-rematch-intro]')).toBeNull()
  })

  it('reserves room under the sticky inactivity banner: its height is a variable on the area and cards scroll clear of it', async () => {
    fakeClock()
    let height = 72
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: this.hasAttribute('data-inactivity') ? height : 0 } as DOMRect
    })
    let notify: () => void = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        notify = callback
      }
      observe() {}
      disconnect() {}
    })
    try {
      const { container, push } = await mountRoom('es', roomView({ deadlines: { inactivityWarningAt: at(-1), inactivityForfeitAt: at(60) } }))
      const area = container.querySelector<HTMLElement>('[data-board-area]')!
      expect(area.style.getPropertyValue('--inactivity-height')).toBe('72px')
      height = 96
      act(() => notify())
      expect(area.style.getPropertyValue('--inactivity-height')).toBe('96px')
      expect([...document.querySelectorAll('style')].map(style => style.textContent).join('')).toContain('scroll-margin-top:calc(var(--inactivity-height')
      push(roomView({ version: 2 }))
      expect(area.style.getPropertyValue('--inactivity-height')).toBe('')
    } finally {
      rect.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  describe('a successor published first as waiting', () => {
    const accepted = () =>
      roomView({
        version: 1, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 },
        rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } },
      })
    const next = (version: number, overrides: Partial<RoomView> = {}) => roomView({ matchId: NEXT_ID, code: 'zzzzzzzzzz', version, ...overrides })

    it('shows the intro once, when the successor first enters playing', async () => {
      fakeClock()
      const { container, push } = await mountRoom('es', accepted())
      push(next(1, { phase: 'waiting' }))
      expect(container.querySelector('[data-rematch-intro]')).toBeNull()
      push(next(2, { turn: 1 }))
      expect(container.querySelector('[data-rematch-intro]')).toHaveTextContent('¡Revancha! Empieza Zorro')
      act(() => vi.advanceTimersByTime(3000))
      expect(container.querySelector('[data-rematch-intro]')).toBeNull()
      push(next(3, { phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } }))
      push(next(4))
      expect(container.querySelector('[data-rematch-intro]')).toBeNull()
    })

    it('shows nothing if the successor is cancelled before it starts', async () => {
      fakeClock()
      const { container, push } = await mountRoom('es', accepted())
      push(next(1, { phase: 'waiting' }))
      push(next(2, { phase: 'cancelled', cancelReason: 'both-absent' }))
      push(next(3))
      expect(container.querySelector('[data-rematch-intro]')).toBeNull()
    })
  })
})
