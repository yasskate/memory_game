import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MATCH_ID, mountRoom, NEXT_ID, OFFER_ID, roomView, SERVER_NOW } from './test/versusRoom'

const finished = (rematch: ReturnType<typeof roomView>['rematch'], deadlines = {}) =>
  roomView({ phase: 'finished', result: { kind: 'win', winner: 1, reason: 'completed' }, summary: { durationMs: 90_000, totalMoves: 30 }, rematch, deadlines })
const expires = { rematchExpiresAt: new Date(Date.parse(SERVER_NOW) + 30_000).toISOString() }

afterEach(() => vi.useRealTimers())

describe('rematch', () => {
  it('requests a rematch', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', finished({ state: 'none' }))
    await user.click(screen.getByRole('button', { name: 'Pedir revancha' }))
    expect(socket.emitsOf('rematch:request')[0]?.payload).toEqual({ matchId: MATCH_ID })
  })

  it('waits for the rival after my own offer, without accept buttons', async () => {
    await mountRoom('es', finished({ state: 'offered', offeredBy: 0, offerId: OFFER_ID }, expires))
    expect(screen.getByText('Esperando la respuesta de tu rival…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aceptar revancha' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
  })

  it.each([
    ['Aceptar revancha', true],
    ['Rechazar', false],
  ])('answers the rival offer with "%s"', async (name, accept) => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', finished({ state: 'offered', offeredBy: 1, offerId: OFFER_ID }, expires))
    expect(screen.getByText('Zorro quiere la revancha.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name }))
    expect(socket.emitsOf('rematch:respond')[0]?.payload).toEqual({ matchId: MATCH_ID, offerId: OFFER_ID, accept })
  })

  it('announces the offer and counts its 30 seconds down', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(Date.parse(SERVER_NOW))
    const { container } = await mountRoom('en', finished({ state: 'offered', offeredBy: 1, offerId: OFFER_ID }, expires))
    expect(container.querySelector('[data-countdown]')).toHaveTextContent('30')
    // Opening the dialog says the state by its description; the first mark spoken is the 10 second one.
    expect(container.querySelector('[aria-live]')).not.toHaveTextContent('30 seconds')
    act(() => vi.advanceTimersByTime(21_000))
    expect(container.querySelector('[aria-live]')).toHaveTextContent('10 seconds')
  })

  it.each([
    [{ state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } }, 'Empezando la revancha…'],
    [{ state: 'rejected' }, 'La revancha fue rechazada.'],
    [{ state: 'expired' }, 'La oferta de revancha venció.'],
    [{ state: 'cancelled' }, 'La revancha se canceló porque alguien salió.'],
  ] as const)('explains the %j state without offering another request', async (rematch, message) => {
    await mountRoom('es', finished(rematch))
    expect(screen.getAllByText(message)[0]).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
  })

  it.each([
    [{ state: 'rejected' }, 'La revancha fue rechazada.'],
    [{ state: 'expired' }, 'La oferta de revancha venció.'],
    [{ state: 'cancelled' }, 'La revancha se canceló porque alguien salió.'],
  ] as const)('after the %j state the request can be made again, from the keyboard', async (rematch, message) => {
    const user = userEvent.setup()
    const { socket, push } = await mountRoom('es', finished(rematch))
    expect(screen.getAllByText(message)[0]).toBeInTheDocument()
    await user.tab()
    // The action is a real button that takes the focus and answers Enter.
    const again = screen.getByRole('button', { name: 'Pedir la revancha otra vez' })
    again.focus()
    expect(again).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(socket.emitsOf('rematch:request')[0]?.payload).toEqual({ matchId: MATCH_ID })
    // The server answers with a new offer: the panel switches to waiting for the rival.
    await act(async () => socket.emitsOf('rematch:request')[0]?.ack?.({ ok: true, next: null }))
    push({ ...finished({ state: 'offered', offeredBy: 0, offerId: OFFER_ID }, { rematchExpiresAt: new Date(Date.parse(SERVER_NOW) + 30_000).toISOString() }), version: 2 })
    expect(await screen.findByText('Esperando la respuesta de tu rival…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pedir la revancha otra vez' })).not.toBeInTheDocument()
  })

  it('hides the request and says a new challenge is the way when the rematch is unavailable', async () => {
    await mountRoom('es', finished({ state: 'unavailable' }))
    expect(screen.queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pedir la revancha otra vez' })).not.toBeInTheDocument()
    expect(screen.getAllByText('La revancha ya no está disponible. Puedes crear un reto nuevo.')[0]).toBeInTheDocument()
  })

  it('conveys that the rematch is unavailable through the dialog description', async () => {
    await mountRoom('es', finished({ state: 'unavailable' }))
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/La revancha ya no está disponible\. Puedes crear un reto nuevo\./)
  })

  it('says it in English too', async () => {
    await mountRoom('en', finished({ state: 'unavailable' }))
    expect(screen.getAllByText('The rematch is no longer available. You can create a new challenge.')[0]).toBeInTheDocument()
  })

  it('offers the request again in English too', async () => {
    await mountRoom('en', finished({ state: 'expired' }))
    expect(screen.getByRole('button', { name: 'Ask for the rematch again' })).toBeInTheDocument()
  })

  it('shows the rematch states in English', async () => {
    await mountRoom('en', finished({ state: 'rejected' }))
    expect(screen.getAllByText('The rematch was declined.')[0]).toBeInTheDocument()
  })
})

describe('room states', () => {
  it.each([
    ['disconnect', 'Zorro se desconectó y abandonó la partida.'],
    ['leave', 'Zorro salió de la partida.'],
    ['inactivity', 'Zorro dejó de jugar y perdió por abandono.'],
  ] as const)('explains a forfeit by %s', async (cause, message) => {
    await mountRoom('es', roomView({ phase: 'finished', forfeitCause: cause, result: { kind: 'win', winner: 0, reason: 'forfeit' }, summary: { durationMs: 1000, totalMoves: 2 } }))
    expect(screen.getAllByText(message)[0]).toBeInTheDocument()
  })

  it.each([
    ['server-update', /se actualizó/],
    ['both-absent', /ninguno de los dos/],
    ['owner-lost', /servidor/],
    ['persistence-failure', /no se pudo guardar/],
    ['creator-cancelled', /canceló el reto/],
  ] as const)('explains a cancellation by %s without a result', async (cancelReason, message) => {
    await mountRoom('es', roomView({ phase: 'cancelled', cancelReason }))
    expect(screen.getByRole('dialog', { name: 'Partida cancelada' })).toHaveTextContent(message)
    expect(screen.queryByRole('button', { name: 'Pedir revancha' })).not.toBeInTheDocument()
  })

  it('says the challenge expired', async () => {
    await mountRoom('es', roomView({ phase: 'expired' }))
    expect(screen.getByRole('dialog', { name: 'Reto vencido' })).toHaveTextContent('El reto venció.')
  })

  it('shows the absent challenger notice with its countdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.setSystemTime(Date.parse(SERVER_NOW))
    const { container } = await mountRoom('es', roomView({ phase: 'waiting', you: 1, turn: 0, deadlines: { absentSeat: 0, waitingEndsAt: new Date(Date.parse(SERVER_NOW) + 60_000).toISOString() }, players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: false },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true },
    ] }))
    expect(screen.getByText('El retador salió de la sala. Esperemos 1 minuto a ver si tiene el valor de enfrentarte')).toBeInTheDocument()
    expect(container.querySelector('[data-countdown]')).toHaveTextContent('60')
  })

  describe('when the absent challenger minute is over', () => {
    const absent = (waitingEndsAt: string) =>
      roomView({ phase: 'waiting', you: 1, deadlines: { absentSeat: 0, waitingEndsAt }, players: [
        { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: false },
        { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true },
      ] })
    const fakeClock = () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
      vi.setSystemTime(Date.parse(SERVER_NOW))
    }
    const endsAt = new Date(Date.parse(SERVER_NOW) + 60_000).toISOString()

    it('offers to keep waiting or create my own challenge only at zero, and "Seguir esperando" dismisses the prompt', async () => {
      fakeClock()
      await mountRoom('es', absent(endsAt))
      expect(screen.queryByRole('button', { name: 'Seguir esperando' })).not.toBeInTheDocument()
      act(() => vi.advanceTimersByTime(60_000))
      expect(screen.getAllByText(/El retador no volvió/).some(node => node.tagName === 'P')).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: 'Seguir esperando' }))
      expect(screen.queryByRole('button', { name: 'Seguir esperando' })).not.toBeInTheDocument()
      expect(screen.getByText('Esperando a tu rival…')).toBeInTheDocument()
    })

    it('announces the choices in the live region when the minute ends after mount', async () => {
      fakeClock()
      const { container } = await mountRoom('es', absent(endsAt))
      act(() => vi.advanceTimersByTime(59_000))
      expect(container.querySelector('[aria-live]')).not.toHaveTextContent('no volvió')
      act(() => vi.advanceTimersByTime(1_000))
      expect(container.querySelector('[aria-live]')).toHaveTextContent('El retador no volvió. Puedes seguir esperando')
      expect(container.querySelector('[aria-live]')).not.toHaveTextContent('Se acabó el plazo')
    })

    const deferred = () => {
      let resolve!: () => void
      let reject!: (error: unknown) => void
      const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)))
      return { promise, resolve, reject }
    }
    const pressCreate = () => act(async () => fireEvent.click(screen.getByRole('button', { name: 'Crear mi propio reto' })))

    it('releases the reservation and goes to the create screen, showing a failure instead of leaving', async () => {
      fakeClock()
      const releaseReservation = vi.fn().mockRejectedValueOnce({ kind: 'rate-limited' }).mockResolvedValue(undefined)
      const onCreateOwnChallenge = vi.fn()
      await mountRoom('es', absent(endsAt), undefined, { releaseReservation, onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      expect(screen.getByRole('alert')).toBeInTheDocument()
      expect(onCreateOwnChallenge).not.toHaveBeenCalled()
      // The generic retry would join the room again, not retry the release: the create button is the retry.
      expect(screen.queryByRole('button', { name: 'Intentar de nuevo' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Crear mi propio reto' })).toBeEnabled()
      await pressCreate()
      expect(releaseReservation).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(onCreateOwnChallenge).toHaveBeenCalledTimes(1)
    })

    it('treats not-found on the retry of an ambiguous release as already released', async () => {
      fakeClock()
      const releaseReservation = vi.fn().mockRejectedValueOnce({ kind: 'network' }).mockRejectedValueOnce({ kind: 'not-found' })
      const onCreateOwnChallenge = vi.fn()
      await mountRoom('es', absent(endsAt), undefined, { releaseReservation, onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      expect(onCreateOwnChallenge).not.toHaveBeenCalled()
      await pressCreate()
      expect(onCreateOwnChallenge).toHaveBeenCalledTimes(1)
    })

    it('keeps the ambiguity across an intervening failure: network, rate-limited, then not-found goes on', async () => {
      fakeClock()
      const releaseReservation = vi.fn().mockRejectedValueOnce({ kind: 'network' }).mockRejectedValueOnce({ kind: 'rate-limited' }).mockRejectedValueOnce({ kind: 'not-found' })
      const onCreateOwnChallenge = vi.fn()
      await mountRoom('es', absent(endsAt), undefined, { releaseReservation, onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      await pressCreate()
      expect(onCreateOwnChallenge).not.toHaveBeenCalled()
      await pressCreate()
      expect(onCreateOwnChallenge).toHaveBeenCalledTimes(1)
    })

    it('shows not-found when no earlier release was ambiguous', async () => {
      fakeClock()
      const onCreateOwnChallenge = vi.fn()
      await mountRoom('es', absent(endsAt), undefined, { releaseReservation: vi.fn().mockRejectedValue({ kind: 'not-found' }), onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      expect(onCreateOwnChallenge).not.toHaveBeenCalled()
      expect(screen.getByRole('alert')).toBeInTheDocument()
    })

    it('does not navigate when the release answers after the player left the room', async () => {
      fakeClock()
      const release = deferred()
      const onCreateOwnChallenge = vi.fn()
      const { onLeave } = await mountRoom('es', absent(endsAt), undefined, { releaseReservation: () => release.promise, onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      fireEvent.click(screen.getByRole('button', { name: 'Salir de la sala' }))
      expect(onLeave).toHaveBeenCalled()
      await act(async () => release.resolve())
      expect(onCreateOwnChallenge).not.toHaveBeenCalled()
    })

    it('keeps "Seguir esperando" disabled while the release is pending, then navigates', async () => {
      fakeClock()
      const release = deferred()
      const onCreateOwnChallenge = vi.fn()
      await mountRoom('es', absent(endsAt), undefined, { releaseReservation: () => release.promise, onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      expect(screen.getByRole('button', { name: 'Seguir esperando' })).toBeDisabled()
      await act(async () => release.resolve())
      expect(onCreateOwnChallenge).toHaveBeenCalledTimes(1)
    })

    it('does not navigate when the room moved on (the challenger came back) while the release was pending', async () => {
      fakeClock()
      const release = deferred()
      const onCreateOwnChallenge = vi.fn()
      const { push } = await mountRoom('es', absent(endsAt), undefined, { releaseReservation: () => release.promise, onCreateOwnChallenge })
      act(() => vi.advanceTimersByTime(60_000))
      await pressCreate()
      push(roomView({ version: 5, you: 1 }))
      await act(async () => release.resolve())
      expect(onCreateOwnChallenge).not.toHaveBeenCalled()
    })

    it('does not offer creating a challenge when the screen has no way to do it', async () => {
      fakeClock()
      await mountRoom('en', absent(endsAt))
      act(() => vi.advanceTimersByTime(60_000))
      expect(screen.getByRole('button', { name: 'Keep waiting' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Create my own challenge' })).not.toBeInTheDocument()
    })
  })

  it('tells the creator the rival left before the start', async () => {
    await mountRoom('es', roomView({ phase: 'waiting', players: [
      { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
      { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
    ] }))
    expect(screen.getByText('Tu rival salió de la sala. La partida empieza en cuanto vuelva.')).toBeInTheDocument()
  })

  it('says the match continues in another tab and stops accepting flips', async () => {
    const user = userEvent.setup()
    const { socket } = await mountRoom('es', roomView())
    act(() => socket.serverEmit('connection:replaced', {}))
    expect(await screen.findByRole('alert')).toHaveTextContent('La partida continúa en otra pestaña o dispositivo.')
    await user.click(screen.getAllByRole('button', { name: /boca abajo/ })[0]!)
    expect(socket.emitsOf('card:flip')).toHaveLength(0)
  })

  it('asks to reload when this web build is outdated', async () => {
    const { socket } = await mountRoom('es', null)
    act(() => socket.refuse({ error: 'version-unsupported', client: 'old' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('recarga la página')
    expect(screen.getByRole('button', { name: 'Recargar la página' })).toBeInTheDocument()
  })

  it('explains the catalog problem that blocks the start', async () => {
    await mountRoom('es', roomView({ phase: 'waiting', startBlockedReason: 'catalog-insufficient' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/no puede empezar/)
  })

  it('leaves the room at once when the match is not active', async () => {
    const user = userEvent.setup()
    const { onLeave } = await mountRoom('es', finished({ state: 'none' }))
    await user.click(screen.getByRole('button', { name: 'Salir de la sala' }))
    expect(onLeave).toHaveBeenCalled()
  })
})
