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
const players = (rivalConnected: boolean): RoomView['players'] => [
  { seat: 0, nickname: 'Ana', isGuest: true, moves: 11, pairs: 8, connected: true },
  { seat: 1, nickname: 'Zorro', isGuest: true, moves: 10, pairs: 5, connected: rivalConnected },
]
const finished = (overrides: Partial<RoomView> = {}, rivalConnected = true) =>
  roomView({
    phase: 'finished', players: players(rivalConnected), result: { kind: 'win', winner: 0, reason: 'completed' },
    summary: { durationMs: 65_000, totalMoves: 21 }, ...overrides,
  })
const offer = (by: 0 | 1, version: number) =>
  finished({ version, rematch: { state: 'offered', offeredBy: by, offerId: OFFER_ID }, deadlines: { rematchExpiresAt: at(30) } })
const escape = () => {
  const dialog = screen.getByRole('dialog') as HTMLDialogElement
  act(() => {
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    if (!cancel.defaultPrevented) dialog.close()
  })
}
const barOf = () => screen.getByRole('group', { name: 'Resultado' })

afterEach(() => vi.useRealTimers())

describe('presence after the finish', () => {
  it('says the rival left and offers a new challenge instead of a rematch, in the dialog and in the bar', async () => {
    const onCreateChallenge = vi.fn()
    await mountRoom('es', finished({}, false), undefined, { onCreateChallenge })
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Zorro salió de la sala')
    expect(within(dialog).queryByRole('button', { name: /revancha/i })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Crear reto nuevo' })).toHaveFocus()
    expect(within(dialog).getByRole('button', { name: 'Ver tablero' })).toBeInTheDocument()
    escape()
    expect(barOf()).toHaveTextContent('Zorro salió de la sala')
    expect(within(barOf()).getByRole('button', { name: 'Crear reto nuevo' })).toBeInTheDocument()
    expect(within(barOf()).queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
  })

  it.each([
    ['unavailable', true],
    ['cancelled', true],
    ['none', false],
  ] as const)('makes a new challenge the main action for rematch %s (rival present: %s)', async (state, present) => {
    await mountRoom('es', finished({ rematch: { state } }, present), undefined, { onCreateChallenge: vi.fn() })
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Crear reto nuevo' })).toHaveFocus()
    expect(within(dialog).queryByRole('button', { name: /Pedir/ })).not.toBeInTheDocument()
  })

  it('does not offer a new challenge where the app cannot create one', async () => {
    await mountRoom('es', finished({ rematch: { state: 'unavailable' } }))
    expect(screen.queryByRole('button', { name: 'Crear reto nuevo' })).not.toBeInTheDocument()
  })

  it.each(['rejected', 'expired'] as const)('after %s with the rival present: "Pedir otra vez" first, "Crear reto nuevo" second', async state => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', finished({ rematch: { state } }), undefined, { onCreateChallenge: vi.fn() })
    const dialog = screen.getByRole('dialog')
    expect(screen.queryByRole('button', { name: 'Pedir la revancha otra vez' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Pedir otra vez' })).toHaveFocus()
    expect(within(dialog).getByRole('button', { name: 'Crear reto nuevo' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Pedir otra vez' }))
    expect(socket.emitsOf('rematch:request')).toHaveLength(1)
  })

  it('creates the new challenge with the difficulty of the match, leaving the room first', async () => {
    const user = userEvent.setup()
    const onCreateChallenge = vi.fn()
    const { socket } = await mountRoom('es', finished({ difficulty: 'hard' }, false), undefined, { onCreateChallenge })
    await user.click(screen.getByRole('button', { name: 'Crear reto nuevo' }))
    expect(onCreateChallenge).toHaveBeenCalledWith('hard')
    expect(socket.emitsOf('room:leave')).toHaveLength(1)
  })

  it('says who the requester waits for, by nickname, in the dialog and in the bar', async () => {
    const { push } = await mountRoom('es', finished({ version: 1 }))
    push(offer(0, 2))
    expect(screen.getByRole('dialog')).toHaveTextContent('Esperando la respuesta de Zorro…')
    escape()
    expect(barOf()).toHaveTextContent('Esperando la respuesta de Zorro…')
  })
})

describe('local wait after my offer was rejected', () => {
  const rejectedAfterMine = async () => {
    fakeClock()
    const view = await mountRoom('es', finished({ version: 1 }), undefined, { onCreateChallenge: vi.fn() })
    view.push(offer(0, 2))
    view.push(finished({ version: 3, rematch: { state: 'rejected' } }))
    return view
  }
  const again = (name: string | RegExp) => within(screen.getByRole('dialog')).getByRole('button', { name })

  it('disables "Pedir otra vez" for 30 seconds, counting in the button', async () => {
    const { socket } = await rejectedAfterMine()
    expect(again('Pedir otra vez (30 s)')).toBeDisabled()
    act(() => vi.advanceTimersByTime(10_000))
    expect(again('Pedir otra vez (20 s)')).toBeDisabled()
    act(() => vi.advanceTimersByTime(20_000))
    expect(again('Pedir otra vez')).toBeEnabled()
    fireEvent.click(again('Pedir otra vez'))
    expect(socket.emitsOf('rematch:request')).toHaveLength(1)
  })

  it('still lets the player create a new challenge during the wait, and shows it in the bar', async () => {
    await rejectedAfterMine()
    expect(again('Crear reto nuevo')).toBeEnabled()
    escape()
    expect(within(barOf()).getByRole('button', { name: 'Pedir otra vez (30 s)' })).toBeDisabled()
  })

  it('lets an incoming offer be accepted during the wait', async () => {
    const { push } = await rejectedAfterMine()
    push(offer(1, 4))
    expect(again('Aceptar revancha')).toBeEnabled()
  })

  it('does not apply when the rival is the one whose offer I declined, nor to the next match', async () => {
    fakeClock()
    const { push } = await mountRoom('es', finished({ version: 1 }))
    push(offer(1, 2))
    push(finished({ version: 3, rematch: { state: 'rejected' } }))
    expect(again('Pedir otra vez')).toBeEnabled()
    push(finished({ matchId: NEXT_ID, version: 1, rematch: { state: 'expired' } }))
    expect(again('Pedir otra vez')).toBeEnabled()
  })
})

describe('review fixes', () => {
  it.each(['rejected', 'expired'] as const)('the bar also offers "Crear reto nuevo" after %s with the rival present', async state => {
    await mountRoom('es', finished({ rematch: { state } }), undefined, { onCreateChallenge: vi.fn() })
    escape()
    expect(within(barOf()).getByRole('button', { name: 'Crear reto nuevo' })).toBeInTheDocument()
    expect(within(barOf()).getByRole('button', { name: 'Pedir otra vez' })).toBeInTheDocument()
  })

  it('explains the wait in text outside the button, ties it to the button and focuses an enabled action', async () => {
    fakeClock()
    const { push } = await mountRoom('es', finished({ version: 1 }), undefined, { onCreateChallenge: vi.fn() })
    push(offer(0, 2))
    push(finished({ version: 3, rematch: { state: 'rejected' } }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Zorro rechazó la revancha. Puedes pedirla otra vez en 30 s.')
    const button = within(dialog).getByRole('button', { name: 'Pedir otra vez (30 s)' })
    expect(button).toHaveAccessibleDescription(/Puedes pedirla otra vez en 30 s/)
    escape()
    act(() => screen.getByRole('button', { name: 'Ver resultado' }).click())
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Crear reto nuevo' })).toHaveFocus()
    act(() => vi.advanceTimersByTime(5000))
    expect(screen.getByRole('dialog')).toHaveTextContent('Puedes pedirla otra vez en 25 s.')
    expect(screen.getByRole('dialog').querySelector('[aria-live]')).not.toHaveTextContent('25 s')
  })

  it('shows the same note in the bar', async () => {
    fakeClock()
    const { push } = await mountRoom('es', finished({ version: 1 }), undefined, { onCreateChallenge: vi.fn() })
    push(offer(0, 2))
    push(finished({ version: 3, rematch: { state: 'rejected' } }))
    escape()
    expect(barOf()).toHaveTextContent('Puedes pedirla otra vez en 30 s.')
  })

  it('starts the wait when my offer is answered in the same commit that delivers it (ack, then offered + rejected batched)', async () => {
    fakeClock()
    const { socket } = await mountRoom('es', finished({ version: 1 }))
    fireEvent.click(screen.getByRole('button', { name: 'Pedir revancha' }))
    await act(async () => socket.emitsOf('rematch:request')[0]!.ack!({ ok: true, next: null }))
    act(() => {
      socket.serverEmit('room:state', offer(0, 2))
      socket.serverEmit('room:state', finished({ version: 3, rematch: { state: 'rejected' } }))
    })
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez (30 s)' })).toBeDisabled()
  })

  it('starts the wait on the plain ack then rejected path too', async () => {
    fakeClock()
    const { socket, push } = await mountRoom('es', finished({ version: 1 }))
    fireEvent.click(screen.getByRole('button', { name: 'Pedir revancha' }))
    await act(async () => socket.emitsOf('rematch:request')[0]!.ack!({ ok: true, next: null }))
    push(finished({ version: 3, rematch: { state: 'rejected' } }))
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez (30 s)' })).toBeDisabled()
  })

  it('does not start a wait when my offer expired, the rival offered and I declined, all delivered in one batch', async () => {
    fakeClock()
    const { socket } = await mountRoom('es', finished({ version: 1 }))
    fireEvent.click(screen.getByRole('button', { name: 'Pedir revancha' }))
    await act(async () => socket.emitsOf('rematch:request')[0]!.ack!({ ok: true, next: null }))
    act(() => {
      socket.serverEmit('room:state', finished({ version: 2, rematch: { state: 'expired' } }))
      socket.serverEmit('room:state', offer(1, 3))
      socket.serverEmit('room:state', finished({ version: 4, rematch: { state: 'rejected' } }))
    })
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez' })).toBeEnabled()
  })

  it('starts the wait from my own offer seen in a state after a reconnection, with no ack in this lifetime', async () => {
    fakeClock()
    const { socket } = await mountRoom('es', finished({ version: 1 }))
    act(() => {
      socket.serverEmit('room:state', offer(0, 2))
      socket.serverEmit('room:state', finished({ version: 3, rematch: { state: 'rejected' } }))
    })
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez (30 s)' })).toBeDisabled()
  })

  it('does not carry an offer of one match into the next', async () => {
    fakeClock()
    const { socket } = await mountRoom('es', finished({ version: 1 }))
    fireEvent.click(screen.getByRole('button', { name: 'Pedir revancha' }))
    await act(async () => socket.emitsOf('rematch:request')[0]!.ack!({ ok: true, next: null }))
    act(() => {
      socket.serverEmit('room:state', finished({ matchId: NEXT_ID, version: 1 }))
      socket.serverEmit('room:state', finished({ matchId: NEXT_ID, version: 2, rematch: { state: 'rejected' } }))
    })
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez' })).toBeEnabled()
  })

  describe('a late ok ack of my request does not restore ownership', () => {
    const request = async () => {
      fakeClock()
      const view = await mountRoom('es', finished({ version: 1 }))
      fireEvent.click(screen.getByRole('button', { name: 'Pedir revancha' }))
      const ack = () => act(async () => view.socket.emitsOf('rematch:request')[0]!.ack!({ ok: true, next: null }))
      const emit = (room: RoomView) => act(() => view.socket.serverEmit('room:state', room))
      return { ack, emit }
    }
    const askAgain = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'Pedir otra vez' })

    it('after my offer was rejected', async () => {
      const { ack, emit } = await request()
      emit(offer(0, 2))
      emit(finished({ version: 3, rematch: { state: 'rejected' } }))
      act(() => vi.advanceTimersByTime(31_000))
      emit(offer(1, 4))
      await ack()
      emit(finished({ version: 5, rematch: { state: 'rejected' } }))
      expect(askAgain()).toBeEnabled()
    })

    it('after my offer expired', async () => {
      const { ack, emit } = await request()
      emit(offer(0, 2))
      emit(finished({ version: 3, rematch: { state: 'expired' } }))
      emit(offer(1, 4))
      await ack()
      emit(finished({ version: 5, rematch: { state: 'rejected' } }))
      expect(askAgain()).toBeEnabled()
    })

    it('after an incoming offer', async () => {
      const { ack, emit } = await request()
      emit(offer(1, 2))
      await ack()
      emit(finished({ version: 3, rematch: { state: 'rejected' } }))
      expect(askAgain()).toBeEnabled()
    })

    it('after a match change', async () => {
      const { ack, emit } = await request()
      emit(finished({ matchId: NEXT_ID, version: 1 }))
      await ack()
      emit(finished({ matchId: NEXT_ID, version: 2, rematch: { state: 'rejected' } }))
      expect(askAgain()).toBeEnabled()
    })
  })

  it('does not forfeit a successor whose state was received but not rendered yet when the stale result creates a new challenge', async () => {
    const onCreateChallenge = vi.fn()
    const { socket } = await mountRoom('es', finished({}, false), undefined, { onCreateChallenge })
    const button = screen.getByRole('button', { name: 'Crear reto nuevo' })
    // The successor arrives, but React has not rendered it when the click lands on the old result.
    socket.serverEmit('room:state', roomView({ matchId: NEXT_ID, version: 1 }))
    fireEvent.click(button)
    expect(onCreateChallenge).toHaveBeenCalledTimes(1)
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
  })
})
