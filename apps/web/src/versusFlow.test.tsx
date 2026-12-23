import type { RoomView } from '@memory-game/game'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import VersusRoom from './components/versus/VersusRoom'
import { translations } from './i18n/translations'
import { FakeSocket } from './test/fakeSocket'
import { CODE, mountRoom, NEXT_ID, OFFER_ID, roomView, SERVER_NOW, withCards } from './test/versusRoom'
import type { FeedbackPlayer } from './utils/feedback'

/**
 * Whole-room flows with the fake socket and a controlled clock: the transitions the unit tests cover one by one,
 * played together, and what disconnects, cancellations, language changes and unmounts do to them.
 */
const SUCCESSOR = { matchId: NEXT_ID, code: 'zzzzzzzzzz' }
const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()
const silent = (): FeedbackPlayer => ({ play: vi.fn(), unlock: vi.fn(), stop: vi.fn(), dispose: vi.fn() })

const done = { result: { kind: 'win' as const, winner: 0 as const, reason: 'completed' as const }, summary: { durationMs: 65_000, totalMoves: 21 } }
const finished = (version: number, rematch: RoomView['rematch'] = { state: 'none' }, deadlines = {}) =>
  roomView({ version, phase: 'finished', ...done, rematch, deadlines })
const incomingOffer = (version: number) => finished(version, { state: 'offered', offeredBy: 1, offerId: OFFER_ID }, { rematchExpiresAt: at(30) })
const accepted = (version: number) => finished(version, { state: 'accepted', next: SUCCESSOR })
const successor = (version: number, overrides: Partial<RoomView> = {}) => roomView({ ...SUCCESSOR, version, ...overrides })
const away: RoomView['players'] = [
  { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
  { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
]

const mount = async (view: RoomView, language: 'es' | 'en' = 'es') => {
  const feedbackPlayer = silent()
  const result = await mountRoom(language, view, undefined, { feedbackPlayer })
  return { ...result, feedbackPlayer }
}
const escape = () => {
  const dialog = screen.getByRole('dialog') as HTMLDialogElement
  act(() => {
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    if (!cancel.defaultPrevented) dialog.close()
  })
}
const reconnect = async (socket: FakeSocket) => {
  act(() => socket.drop())
  act(() => socket.open())
  await act(async () => {})
  socket.emitsOf('room:join').at(-1)!.ack!({ ok: true, seat: 0 })
  await act(async () => {})
}
const regions = (container: HTMLElement) => [...container.querySelectorAll('[aria-live="polite"]')].map(region => region.textContent ?? '').join(' | ')

/** Timers set and not cleared, not counting jsdom's own (every `focus()` leaves a 0 ms one for its selection events). */
const live = new Map<unknown, string>()
const originals = { st: globalThis.setTimeout, si: globalThis.setInterval, ct: globalThis.clearTimeout, ci: globalThis.clearInterval }
const callerOf = () => (new Error().stack ?? '').split('\n').slice(3, 6).join(' <- ')
const trackTimers = () => {
  const { st, si, ct, ci } = { st: globalThis.setTimeout, si: globalThis.setInterval, ct: globalThis.clearTimeout, ci: globalThis.clearInterval }
  Object.assign(globalThis, {
    setTimeout: (fn: () => void, ms?: number) => {
      const id = st(fn, ms)
      live.set(id, callerOf())
      return id
    },
    setInterval: (fn: () => void, ms?: number) => {
      const id = si(fn, ms)
      live.set(id, callerOf())
      return id
    },
    clearTimeout: (id: never) => {
      live.delete(id)
      ct(id)
    },
    clearInterval: (id: never) => {
      live.delete(id)
      ci(id)
    },
  })
}
const appTimers = () => [...live.values()].filter(caller => !caller.includes('node_modules/.pnpm/jsdom')).length

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(Date.parse(SERVER_NOW))
  live.clear()
  trackTimers()
})
afterEach(() => {
  Object.assign(globalThis, { setTimeout: originals.st, setInterval: originals.si, clearTimeout: originals.ct, clearInterval: originals.ci })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A medium board where only cards 0 and 1 (pair 4) are still face down; every other pair is already found. */
const nearlyDone = (overrides: Record<number, RoomView['board'][number]> = {}) =>
  Array.from({ length: 24 }, (_, index): RoomView['board'][number] => overrides[index] ?? (index < 2 ? { state: 'down' } : { state: 'matched', pairId: 5 + Math.floor((index - 2) / 2), by: 0 }))
const lastPairFound = nearlyDone({ 0: { state: 'matched', pairId: 4, by: 0 }, 1: { state: 'matched', pairId: 4, by: 0 } })

describe('the main flow', () => {
  it('one unbroken flow: last pair through the UI, delay, result, bar, reopening offer, accept, successor, intro and first flip', async () => {
    const { container, push, socket } = await mount(roomView({ turn: 0, board: nearlyDone() }))
    const cards = () => container.querySelectorAll<HTMLElement>('[data-state]')
    fireEvent.click(cards()[0]!)
    act(() => socket.emitsOf('card:flip')[0]!.ack!({ ok: true }))
    push(roomView({ version: 2, turn: 0, board: nearlyDone({ 0: { state: 'up', pairId: 4 } }) }))
    fireEvent.click(cards()[1]!)
    expect(socket.emitsOf('card:flip').map(entry => (entry.payload as { cardIndex: number }).cardIndex)).toEqual([0, 1])
    act(() => socket.emitsOf('card:flip')[1]!.ack!({ ok: true }))

    push(roomView({ version: 3, phase: 'finished', ...done, board: lastPairFound }))
    // The result waits, and meanwhile both cards of the last pair are seen found, with their faces.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(container.querySelectorAll('[data-state="matched"]')).toHaveLength(24)
    for (const card of [...cards()].slice(0, 2)) expect(card.querySelector('.card-face--front img')).not.toBeNull()
    act(() => vi.advanceTimersByTime(799))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1))
    expect(within(screen.getByRole('dialog', { name: '¡Ganaste!' })).getByRole('button', { name: 'Pedir revancha' })).toHaveFocus()

    escape()
    expect(screen.getByRole('group', { name: 'Resultado' })).toBeInTheDocument()

    push(incomingOffer(4))
    expect(screen.getByRole('dialog')).toHaveTextContent('Zorro quiere la revancha.')
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar revancha' }))
    expect(socket.emitsOf('rematch:respond')[0]?.payload).toMatchObject({ offerId: OFFER_ID, accept: true })

    push(accepted(5))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Resultado' })).not.toBeInTheDocument()

    push(successor(1, { turn: 0 }))
    expect(container.querySelector('[data-rematch-intro]')).toHaveTextContent('¡Revancha! Empiezas tú')
    const card = container.querySelector<HTMLElement>('[data-state]')!
    fireEvent.click(card) // the intro never blocks the first flip
    expect(socket.emitsOf('card:flip')).toHaveLength(3)
    expect(socket.emitsOf('card:flip')[2]?.payload).toMatchObject({ matchId: NEXT_ID })
    push(successor(2, { turn: 0, board: withCards({ 0: { state: 'up', pairId: 4 } }) }))
    expect(container.querySelector('[data-rematch-intro]')).toBeNull()
  })
})

describe('disconnects and cancellations during each transition', () => {
  it('the delay still ends in the result if the connection drops meanwhile, and a cancellation cancels it', async () => {
    const dropped = await mount(roomView())
    dropped.push(finished(2))
    act(() => dropped.socket.drop())
    act(() => vi.advanceTimersByTime(800))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    expect(dropped.socket.emitsOf('room:leave')).toHaveLength(0)
    dropped.unmount()

    const cancelled = await mount(roomView())
    cancelled.push(finished(2))
    cancelled.push(roomView({ version: 3, phase: 'cancelled', cancelReason: 'server-update' }))
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
  })

  it('the pending result never opens for a match that was replaced during the delay, and its timer is gone', async () => {
    const { push } = await mount(roomView())
    const before = appTimers()
    push(finished(2))
    expect(appTimers()).toBe(before + 1)
    // A different match arrives before the 800 ms (no closure involved): the old delay must not outlive it.
    push(roomView({ matchId: NEXT_ID, version: 1 }))
    expect(appTimers()).toBe(before)
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('an open result survives a disconnection and a reconnection snapshot; a cancellation replaces it', async () => {
    const { socket, push } = await mount(finished(1))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    act(() => socket.drop())
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    await reconnect(socket)
    push(finished(2))
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    push(roomView({ version: 3, phase: 'cancelled', cancelReason: 'both-absent' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
  })

  it('an open offer survives a disconnection, and its expiry after reconnecting is told once', async () => {
    const { container, socket, push } = await mount(incomingOffer(1))
    act(() => socket.drop())
    expect(screen.getByRole('dialog')).toHaveTextContent('Zorro quiere la revancha.')
    await reconnect(socket)
    push(finished(2, { state: 'expired' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('La oferta de revancha venció.')
    expect(regions(container).match(/La oferta de revancha venció/g)).toHaveLength(1)
  })

  it('a cancellation while an offer is open closes the offer for the closure dialog', async () => {
    const { push } = await mount(incomingOffer(1))
    push(roomView({ version: 2, phase: 'cancelled', cancelReason: 'server-update' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
  })

  it('a disconnection while "accept" awaits its ack settles it, starts no second successor and recovers on reconnect', async () => {
    const { socket, push } = await mount(incomingOffer(1))
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar revancha' }))
    expect(socket.emitsOf('rematch:respond')).toHaveLength(1)
    act(() => socket.drop())
    await act(async () => {})
    expect(screen.getByRole('button', { name: 'Aceptar revancha' })).toBeEnabled()
    await reconnect(socket)
    push(incomingOffer(2))
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar revancha' }))
    expect(socket.emitsOf('rematch:respond')).toHaveLength(2)
    push(accepted(3))
    push(accepted(4))
    expect(socket.emitsOf('room:join').filter(entry => (entry.payload as { code: string }).code === SUCCESSOR.code)).toHaveLength(1)
  })

  it('a cancellation while "accept" awaits its ack stays a closure: a late ok ack restores nothing, joins nothing and leaves nothing', async () => {
    const { socket, push } = await mount(incomingOffer(1))
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar revancha' }))
    push(roomView({ version: 2, phase: 'cancelled', cancelReason: 'server-update' }))
    await act(async () => socket.emitsOf('rematch:respond')[0]!.ack!({ ok: true, next: SUCCESSOR }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Resultado' })).not.toBeInTheDocument()
    expect(socket.emitsOf('room:join').filter(entry => (entry.payload as { code: string }).code === SUCCESSOR.code)).toHaveLength(0)
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
  })

  it('with the result closed (bar), a disconnection keeps the bar and a later incoming offer reopens the dialog', async () => {
    const { socket, push } = await mount(finished(1))
    escape()
    act(() => socket.drop())
    expect(screen.getByRole('group', { name: 'Resultado' })).toBeInTheDocument()
    await reconnect(socket)
    push(incomingOffer(2))
    expect(screen.getByRole('dialog')).toHaveTextContent('Zorro quiere la revancha.')
  })

  it('with the result closed (bar), a disconnection and then a cancellation replace the bar by the closure', async () => {
    const { socket, push } = await mount(finished(1))
    escape()
    act(() => socket.drop())
    await reconnect(socket)
    push(roomView({ version: 2, phase: 'cancelled', cancelReason: 'both-absent' }))
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Resultado' })).not.toBeInTheDocument()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
  })

  it('between "accepted" and the successor: a reconnection still reaches the successor and shows its intro', async () => {
    const { container, socket, push } = await mount(accepted(1))
    await reconnect(socket)
    expect(socket.emitsOf('room:join').at(-1)?.payload).toEqual({ code: SUCCESSOR.code })
    push(successor(1, { turn: 1 }))
    expect(container.querySelector('[data-rematch-intro]')).toHaveTextContent('¡Revancha! Empieza Zorro')
  })

  it('between "accepted" and the successor: a cancelled successor shows the closure and no intro', async () => {
    const { container, push } = await mount(accepted(1))
    push(successor(1, { phase: 'cancelled', cancelReason: 'both-absent' }))
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toBeInTheDocument()
    expect(container.querySelector('[data-rematch-intro]')).toBeNull()
  })
})

describe('a language switch mid-flow', () => {
  const rerenderIn = (view: ReturnType<typeof render>, language: 'es' | 'en', socket: FakeSocket) =>
    view.rerender(<VersusRoom strings={translations[language]} code={CODE} socket={socket} onLeave={() => {}} feedbackPlayer={silent()} />)

  it('updates the open dialog, the tab title and the announcements', async () => {
    const view = await mount(roomView({ turn: 0 }))
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(document.title).toBe('Tu turno · Memo Clash')
    rerenderIn(view, 'en', view.socket)
    expect(document.title).toBe('Your turn · Memo Clash')

    view.push(finished(2))
    act(() => vi.advanceTimersByTime(800))
    expect(screen.getByRole('dialog', { name: 'You won!' })).toBeInTheDocument()
    rerenderIn(view, 'es', view.socket)
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    view.push(incomingOffer(3))
    expect(regions(view.container)).toContain('Zorro quiere la revancha.')
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
  })
})

describe('unmounting with timers pending', () => {
  /** Timers of the app left right after unmounting (mounting leaves the socket's behind, whatever the room did). */
  const leftBehind = async (setup: (view: Awaited<ReturnType<typeof mount>>) => void | Promise<void>, first: RoomView) => {
    const before = appTimers()
    const view = await mount(first)
    await setup(view)
    view.unmount()
    const left = appTimers() - before
    return { left, view }
  }

  const quiet = async (setup: (view: Awaited<ReturnType<typeof mount>>) => void | Promise<void>, first: RoomView) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const control = await leftBehind(() => {}, first)
    const { left, view } = await leftBehind(setup, first)
    expect(left).toBe(control.left)
    act(() => vi.advanceTimersByTime(120_000))
    expect(errors).not.toHaveBeenCalled()
    expect(warnings).not.toHaveBeenCalled()
    expect(view.socket.emitsOf('room:leave')).toHaveLength(0)
  }

  it('the result delay', () => quiet(({ push }) => void push(finished(2)), roomView()))
  it('the "back" notice', () =>
    quiet(({ push }) => {
      push(roomView({ version: 2, phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } }))
      push(roomView({ version: 3 }))
      expect(screen.getByRole('status')).toHaveTextContent('¡Zorro volvió!')
    }, roomView()))
  it('the wait after my declined offer', () =>
    quiet(({ push }) => {
      push(finished(2, { state: 'offered', offeredBy: 0, offerId: OFFER_ID }, { rematchExpiresAt: at(30) }))
      push(finished(3, { state: 'rejected' }))
    }, finished(1)))
  it('the rematch intro', () => quiet(({ push }) => void push(successor(1, { turn: 0 })), accepted(1)))
})
