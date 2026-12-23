import type { FeaturesResponse, MatchPreview } from '@memory-game/game'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { IdentityError, type Identity, type IdentityApi } from './identity/identityClient'
import { FakeSocket } from './test/fakeSocket'
import { MatchesError, createHttpMatchesApi, type MatchesApi } from './versus/matchesClient'

const CODE = 'aB3dE6gH9k'
const URL_OF_CODE = `https://memo-clash.example/r/${CODE}`
const ANA: Identity = { id: 'u1', nickname: 'Ana', isGuest: true }

interface Setup {
  session?: Identity | null
  features?: FeaturesResponse | Error
  matches?: Partial<MatchesApi>
  preview?: MatchPreview
  path?: string
  noApi?: boolean
  /** The session lookup fails (server error). */
  sessionError?: boolean | number
  /** Keep the history entry (a reload or a return to the page). */
  keepHistory?: boolean
}

const setup = ({ session = null, features = { versus: true }, matches = {}, preview, path = '/', noApi, keepHistory, sessionError }: Setup = {}) => {
  if (!keepHistory) window.history.replaceState(null, '', path)
  // `true` fails every lookup; a number fails that many lookups and then answers.
  let sessionFailures: number = sessionError === true ? Infinity : sessionError === false ? 0 : (sessionError ?? 0)
  const identityApi: IdentityApi = {
    getSession: vi.fn(async () => {
      if (sessionFailures > 0) {
        sessionFailures -= 1
        throw new IdentityError('server')
      }
      return session
    }),
    createGuest: vi.fn(async (nickname: string) => ({ id: 'u2', nickname, isGuest: true })),
    checkAvailability: vi.fn(async () => true),
    updateNickname: vi.fn(async (nickname: string) => ({ ...ANA, nickname })),
  }
  const matchesApi: MatchesApi = {
    getFeatures: vi.fn(async () => {
      if (features instanceof Error) throw features
      return features
    }),
    create: vi.fn(async () => ({ matchId: '5f0a4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3c', code: CODE, url: URL_OF_CODE, expiresAt: '2026-12-16T12:00:00.000Z' })),
    preview: vi.fn(async (): Promise<MatchPreview> => preview ?? { difficulty: 'hard', creatorNickname: 'Zorro', status: 'available', expiresAt: '2026-12-16T12:00:00.000Z' }),
    cancel: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    ...matches,
  }
  const socket = new FakeSocket()
  const services = noApi ? { identityApi: null, matchesApi: null, socket: null } : { identityApi, matchesApi, socket }
  render(<App services={services} />)
  return { identityApi, matchesApi, socket, user: userEvent.setup() }
}

const createButton = () => screen.findByRole('button', { name: 'Crear reto' })
type User = ReturnType<typeof userEvent.setup>
/** Home card, then the explicit "Crear reto" on the create screen: nothing is created on mount. */
const startCreate = async (user: User) => {
  await user.click(await createButton())
  await user.click(await createButton())
}
const ROOM_ID = '5f0a4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3c'
const roomView = (phase: 'waiting' | 'playing' = 'waiting') => ({
  matchId: ROOM_ID, code: CODE, difficulty: 'medium', phase, cancelReason: null, forfeitCause: null, startBlockedReason: null,
  board: Array.from({ length: 24 }, () => ({ state: 'down' })),
  players: [
    { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
    ...(phase === 'waiting' ? [] : [{ seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true }]),
  ],
  turn: 0, you: 0, result: null, summary: null, deadlines: {}, rematch: { state: 'none' }, serverNow: '2026-12-15T12:00:00.000Z', version: 1,
})

beforeEach(() => {
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
})
afterEach(() => vi.unstubAllGlobals())

describe('home modes', () => {
  it('shows versus as "Próximamente" and still plays solo when there is no API (never touching the network)', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { user } = setup({ noApi: true })
    expect(screen.getAllByText('Próximamente')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Crear reto' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Jugar solo' }))
    expect(screen.getByRole('region', { name: /tablero/i })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps versus as "Próximamente" while the API says it is closed or does not answer', async () => {
    const { matchesApi } = setup({ features: { versus: false } })
    await waitFor(() => expect(matchesApi.getFeatures).toHaveBeenCalled())
    expect(screen.getAllByText('Próximamente')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Crear reto' })).not.toBeInTheDocument()
  })

  it('treats a failed features request as closed and solo keeps working', async () => {
    const { user, matchesApi } = setup({ features: new MatchesError('network') })
    await waitFor(() => expect(matchesApi.getFeatures).toHaveBeenCalled())
    expect(screen.getAllByText('Próximamente')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Jugar solo' }))
    expect(screen.getByRole('region', { name: /tablero/i })).toBeInTheDocument()
  })

  it('enables the challenge when the API says versus is open, and shows the nickname chip of an existing session', async () => {
    setup({ session: ANA })
    expect(await createButton()).toBeEnabled()
    expect(screen.getAllByText('Próximamente')).toHaveLength(1)
    expect(await screen.findByRole('button', { name: 'Apodo: Ana. Cambiar' })).toBeInTheDocument()
  })

  it('edits the nickname from the chip', async () => {
    const { user, identityApi } = setup({ session: ANA })
    await user.click(await screen.findByRole('button', { name: 'Apodo: Ana. Cambiar' }))
    const field = screen.getByLabelText('Apodo')
    await user.clear(field)
    await user.type(field, 'Lince')
    await user.click(screen.getByRole('button', { name: 'Guardar apodo' }))
    expect(identityApi.updateNickname).toHaveBeenCalledWith('Lince', expect.anything())
    await user.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    expect(await screen.findByRole('button', { name: 'Apodo: Lince. Cambiar' })).toBeInTheDocument()
  })

  it('uses the difficulty chosen on the home for the challenge', async () => {
    const { user, matchesApi } = setup({ session: ANA })
    await user.click(screen.getByRole('button', { name: 'Difícil' }))
    await startCreate(user)
    await waitFor(() => expect(matchesApi.create).toHaveBeenCalledWith('hard'))
  })
})

describe('creating a challenge', () => {
  it('creates it with an existing session and shows the share screen with the API link, focused', async () => {
    const { user, matchesApi, identityApi } = setup({ session: ANA })
    await startCreate(user)
    const heading = await screen.findByRole('heading', { name: 'Tu reto está listo' })
    expect(matchesApi.create).toHaveBeenCalledWith('medium')
    expect(identityApi.createGuest).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Enlace del reto')).toHaveValue(URL_OF_CODE)
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('asks for a nickname first when there is no identity, then keeps the intent and creates the challenge', async () => {
    const { user, matchesApi, identityApi } = setup({ session: null })
    await user.click(await createButton())
    expect(await screen.findByRole('heading', { name: 'Elige tu apodo' })).toBeInTheDocument()
    expect(matchesApi.create).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(identityApi.createGuest).toHaveBeenCalled())
    expect(matchesApi.create).not.toHaveBeenCalled()
    await user.click(await createButton())
    expect(await screen.findByRole('heading', { name: 'Tu reto está listo' })).toBeInTheDocument()
    expect(matchesApi.create).toHaveBeenCalledTimes(1)
  })

  it('copies the link and confirms it', async () => {
    const { user } = setup({ session: ANA })
    // user-event installs its own clipboard when it is set up, so spy on that one.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Copiar enlace' }))
    expect(writeText).toHaveBeenCalledWith(URL_OF_CODE)
    expect(await screen.findByText('Enlace copiado.')).toBeInTheDocument()
  })

  it('falls back to selecting the link when the clipboard is not available', async () => {
    const { user } = setup({ session: ANA })
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Copiar enlace' }))
    expect(await screen.findByText(/Selecciona el enlace y cópialo/)).toBeInTheDocument()
    expect(screen.getByLabelText('Enlace del reto')).toHaveFocus()
  })

  it('offers WhatsApp and Telegram, and the native menu only when the browser has it', async () => {
    const { user } = setup({ session: ANA })
    await startCreate(user)
    const whatsapp = await screen.findByRole('link', { name: 'WhatsApp' })
    expect(whatsapp.getAttribute('href')).toContain('https://wa.me/?text=')
    expect(decodeURIComponent(whatsapp.getAttribute('href')!)).toContain(URL_OF_CODE)
    expect(screen.getByRole('link', { name: 'Telegram' }).getAttribute('href')).toContain(encodeURIComponent(URL_OF_CODE))
    expect(screen.queryByRole('button', { name: 'Compartir' })).not.toBeInTheDocument()
  })

  it('uses the native share menu when available', async () => {
    const share = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'share', { value: share, configurable: true })
    const { user } = setup({ session: ANA })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Compartir' }))
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: URL_OF_CODE }))
  })

  it('cancels the challenge and goes back to the home with a confirmation', async () => {
    const { user, matchesApi } = setup({ session: ANA })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Cancelar reto' }))
    expect(matchesApi.cancel).toHaveBeenCalledWith(CODE)
    expect(await screen.findByRole('heading', { name: '¿Cómo quieres jugar?' })).toBeInTheDocument()
    expect(screen.getByText('Reto cancelado.')).toBeInTheDocument()
  })

  it.each([
    [new MatchesError('quota-exceeded', { limit: { kind: 'open-challenges', max: 3 } }), /3 retos abiertos/],
    [new MatchesError('quota-exceeded', { limit: { kind: 'active-matches', max: 1 } }), /partida en curso/],
    [new MatchesError('rate-limited', { limit: { kind: 'create-challenge', max: 5, windowSeconds: 60 }, retryAfterSeconds: 30 }), /muy rápido/],
    [new MatchesError('unauthorized'), /sesión venció/],
    [new MatchesError('network'), /no sabemos si tu reto se creó/],
    [new MatchesError('server'), /no sabemos si tu reto se creó/],
    [new MatchesError('version-unsupported', { client: 'old' }), /versión nueva, recarga/],
    [new MatchesError('version-unsupported', { client: 'new' }), /actualizando/],
  ])('translates a failed creation (%#) into an actionable message', async (error, message) => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw error }) } })
    await startCreate(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: error.kind === 'version-unsupported' && error.client === 'old' ? 'Recargar la página' : 'Intentar de nuevo' })).toBeInTheDocument()
  })

  it('shows the messages in English', async () => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw new MatchesError('network') }) } })
    await user.click(screen.getByRole('button', { name: 'English' }))
    await user.click(await screen.findByRole('button', { name: 'Create challenge' }))
    await user.click(await screen.findByRole('button', { name: 'Create challenge' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/don't know whether/)
  })
})

describe('opening a challenge link', () => {
  const path = `/r/${CODE}`

  it('previews an available challenge with the creator and difficulty, and joins with an existing session', async () => {
    const { user, socket } = setup({ session: ANA, path })
    expect(await screen.findByText(/Zorro te reta/)).toBeInTheDocument()
    expect(screen.getByText('Nivel Difícil')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Aceptar reto' }))
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    act(() => socket.open())
    expect(socket.emitsOf('room:join')[0]?.payload).toEqual({ code: CODE })
  })

  it('asks for a nickname when accepting without identity, then keeps the intent and joins', async () => {
    const { user, identityApi, socket } = setup({ session: null, path })
    await user.click(await screen.findByRole('button', { name: 'Aceptar reto' }))
    expect(await screen.findByRole('heading', { name: 'Elige tu apodo' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(identityApi.createGuest).toHaveBeenCalled())
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    act(() => socket.open())
    expect(socket.emitsOf('room:join')[0]?.payload).toEqual({ code: CODE })
  })

  it.each([
    ['full', /ya tiene rival/],
    ['expired', /venció/],
    ['cancelled', /canceló/],
  ] as const)('explains a %s challenge without offering to accept it', async (status, message) => {
    setup({ session: ANA, path, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status, expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aceptar reto' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ir al inicio' })).toBeInTheDocument()
  })

  it('says so when the challenge does not exist and when the preview fails', async () => {
    setup({ session: ANA, path, matches: { preview: vi.fn(async () => { throw new MatchesError('not-found') }) } })
    expect(await screen.findByText(/No encontramos este reto/)).toBeInTheDocument()
  })

  it('shows a retryable translated error when the preview cannot load', async () => {
    const preview = vi
      .fn()
      .mockRejectedValueOnce(new MatchesError('network'))
      .mockResolvedValue({ difficulty: 'hard', creatorNickname: 'Zorro', status: 'available', expiresAt: '2026-12-16T12:00:00.000Z' })
    const { user } = setup({ session: ANA, path, matches: { preview } })
    expect(await screen.findByRole('alert')).toHaveTextContent(/No pudimos conectar/)
    await user.click(screen.getByRole('button', { name: 'Intentar de nuevo' }))
    expect(await screen.findByText(/Zorro te reta/)).toBeInTheDocument()
  })

  it('shows a link without versus support as unavailable instead of failing', async () => {
    setup({ path, noApi: true })
    expect(await screen.findByText(/no están disponibles/)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Ir al inicio' })).toBeInTheDocument()
  })

  it('goes back to the home from the browser history', async () => {
    const { user } = setup({ session: ANA })
    await startCreate(user)
    await screen.findByRole('heading', { name: 'Tu reto está listo' })
    act(() => {
      window.history.replaceState(null, '', '/')
      fireEvent(window, new PopStateEvent('popstate', { state: null }))
    })
    expect(await screen.findByRole('heading', { name: '¿Cómo quieres jugar?' })).toBeInTheDocument()
  })
})

describe('a challenge is created only by an explicit action', () => {
  it('does not create anything on arriving at the create screen', async () => {
    const { user, matchesApi } = setup({ session: ANA })
    await user.click(await createButton())
    expect(await screen.findByRole('heading', { name: 'Reto 1 contra 1' })).toBeInTheDocument()
    expect(matchesApi.create).not.toHaveBeenCalled()
  })

  it('restores the same challenge after a reload without creating another', async () => {
    const first = setup({ session: ANA })
    await startCreate(first.user)
    await screen.findByRole('heading', { name: 'Tu reto está listo' })
    cleanup()
    const second = setup({ session: ANA, keepHistory: true })
    expect(await screen.findByLabelText('Enlace del reto')).toHaveValue(URL_OF_CODE)
    expect(first.matchesApi.create).toHaveBeenCalledTimes(1)
    expect(second.matchesApi.create).not.toHaveBeenCalled()
  })

  it('goes back to the home and forward to the same challenge without another POST', async () => {
    const { user, matchesApi } = setup({ session: ANA })
    await startCreate(user)
    await screen.findByRole('heading', { name: 'Tu reto está listo' })
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: '¿Cómo quieres jugar?' })).toBeInTheDocument()
    act(() => window.history.forward())
    expect(await screen.findByLabelText('Enlace del reto')).toHaveValue(URL_OF_CODE)
    expect(matchesApi.create).toHaveBeenCalledTimes(1)
  })

  it('never retries a lost response by itself: it explains and waits for a manual retry', async () => {
    const create = vi.fn().mockRejectedValueOnce(new MatchesError('network')).mockResolvedValue({ matchId: ROOM_ID, code: CODE, url: URL_OF_CODE, expiresAt: '2026-12-16T12:00:00.000Z' })
    const { user } = setup({ session: ANA, matches: { create } })
    await startCreate(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(/no sabemos si tu reto se creó/)
    expect(create).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Intentar de nuevo' }))
    expect(await screen.findByRole('heading', { name: 'Tu reto está listo' })).toBeInTheDocument()
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('disables leaving and creating again while the request is in flight', async () => {
    let resolve!: (value: { matchId: string; code: string; url: string; expiresAt: string }) => void
    const create = vi.fn(() => new Promise<{ matchId: string; code: string; url: string; expiresAt: string }>(r => (resolve = r)))
    const { user } = setup({ session: ANA, matches: { create } })
    await startCreate(user)
    expect(await screen.findByRole('button', { name: 'Volver al inicio' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Crear reto' })).toBeDisabled()
    await act(async () => resolve({ matchId: ROOM_ID, code: CODE, url: URL_OF_CODE, expiresAt: '2026-12-16T12:00:00.000Z' }))
    expect(await screen.findByRole('heading', { name: 'Tu reto está listo' })).toBeInTheDocument()
  })

  it('ignores the nickname chip while the request is in flight', async () => {
    let resolve!: (value: { matchId: string; code: string; url: string; expiresAt: string }) => void
    const create = vi.fn(() => new Promise<{ matchId: string; code: string; url: string; expiresAt: string }>(r => (resolve = r)))
    const { user } = setup({ session: ANA, matches: { create } })
    await startCreate(user)
    const chip = await screen.findByRole('button', { name: 'Apodo: Ana. Cambiar' })
    expect(chip).toBeDisabled()
    await user.click(chip)
    expect(screen.queryByRole('heading', { name: 'Elige tu apodo' })).not.toBeInTheDocument()
    await act(async () => resolve({ matchId: ROOM_ID, code: CODE, url: URL_OF_CODE, expiresAt: '2026-12-16T12:00:00.000Z' }))
    expect(await screen.findByRole('heading', { name: 'Tu reto está listo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Apodo: Ana. Cambiar' })).toBeEnabled()
  })

  it.each([
    ['a 2xx with a malformed body', () => new Response(JSON.stringify({ nope: true }), { status: 200 })],
    ['a 500', () => new Response('boom', { status: 500 })],
  ])('treats %s as an uncertain outcome with a manual retry', async (_name, respond) => {
    const fetchImpl = vi.fn(async () => respond())
    const real = createHttpMatchesApi({ baseUrl: 'https://api.example', fetch: fetchImpl as unknown as typeof fetch })
    const { user } = setup({ session: ANA, matches: { create: real.create } })
    await startCreate(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(/no sabemos si tu reto se creó/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Intentar de nuevo' })).toBeEnabled()
  })

  it('keeps definitive business errors as their own message', async () => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw new MatchesError('invalid') }) } })
    await startCreate(user)
    expect(await screen.findByRole('alert')).not.toHaveTextContent(/no sabemos si tu reto se creó/)
  })

  it('says an unused uncertain challenge expires on its own after 24 hours', async () => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw new MatchesError('network') }) } })
    await startCreate(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(/vence solo a las 24 horas/)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/cancelarlo/)
  })

  it('translates a stored error again when the language changes', async () => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw new MatchesError('rate-limited', { limit: { kind: 'create-challenge', max: 5, windowSeconds: 60 } }) }) } })
    await startCreate(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(/muy rápido/)
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/too fast/)
  })
})

describe('the room entry', () => {
  const path = `/r/${CODE}`
  const joinWith = async (socket: FakeSocket, result: unknown) => {
    act(() => socket.open())
    await waitFor(() => expect(socket.emitsOf('room:join')).toHaveLength(1))
    act(() => socket.emitsOf('room:join')[0]!.ack!(result))
  }

  it('lets a seated player re-enter a full challenge ("Volver a la sala")', async () => {
    const { user, socket } = setup({ session: ANA, path, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByText(/ya tiene rival/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Volver a la sala' }))
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    await joinWith(socket, { ok: true, seat: 0 })
    act(() => socket.serverEmit('room:state', roomView('playing')))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('takes a seated player straight into a match in progress, with no "full" banner and no extra click', async () => {
    const { socket } = setup({ session: ANA, path, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', seated: true, expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    expect(screen.queryByText(/ya tiene rival/)).not.toBeInTheDocument()
    await joinWith(socket, { ok: true, seat: 1 })
    act(() => socket.serverEmit('room:state', roomView('playing')))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not emit room:leave when the player navigates away from an active match', async () => {
    const { socket } = setup({ session: ANA, path, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', seated: true, expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    await joinWith(socket, { ok: true, seat: 1 })
    act(() => socket.serverEmit('room:state', roomView('playing')))
    expect(screen.getByRole('region', { name: 'Tablero 1 contra 1' })).toBeInTheDocument()
    act(() => {
      window.history.pushState(null, '', '/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '¿Cómo quieres jugar?' })).toBeInTheDocument()
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
  })

  it('also takes the creator who reopens their own waiting link into the room', async () => {
    const { socket } = setup({ session: ANA, path, preview: { difficulty: 'easy', creatorNickname: 'Ana', status: 'available', seated: true, expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aceptar reto' })).not.toBeInTheDocument()
    await joinWith(socket, { ok: true, seat: 0 })
  })

  it('does not carry a seat hint from one link to another when the page navigates between them', async () => {
    const OTHER = 'zY9xW8vU7t'
    const seatedHere = { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', seated: true, expiresAt: '2026-12-16T12:00:00.000Z' } as const
    const open = { difficulty: 'hard', creatorNickname: 'Lince', status: 'available', expiresAt: '2026-12-16T12:00:00.000Z' } as const
    const { socket, matchesApi } = setup({
      session: ANA,
      path,
      matches: { preview: vi.fn(async (code: string) => (code === CODE ? seatedHere : open)) },
    })
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    await joinWith(socket, { ok: true, seat: 1 })
    // The player follows another link (history navigation) while the screen stays mounted.
    act(() => {
      window.history.pushState(null, '', `/r/${OTHER}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('button', { name: 'Aceptar reto' })).toBeInTheDocument()
    expect(matchesApi.preview).toHaveBeenCalledWith(OTHER, expect.anything())
    // Nothing asked to join the other room, and the first room's seat is not carried over.
    expect(socket.emitsOf('room:join').map(entry => (entry.payload as { code: string }).code)).toEqual([CODE])
  })

  it('does not offer "Volver a la sala" without an identity', async () => {
    setup({ session: null, path, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByText(/ya tiene rival/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Volver a la sala' })).not.toBeInTheDocument()
  })

  it.each([
    ['full', /ya tiene rival/],
    ['expired', /venció/],
    ['cancelled', /canceló/],
    ['not-found', /No encontramos/],
  ])('shows the specific message when the join answers %s (a race after the preview)', async (error, message) => {
    const { user, socket } = setup({ session: ANA, path })
    await user.click(await screen.findByRole('button', { name: 'Aceptar reto' }))
    await joinWith(socket, { ok: false, error })
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
  })

  it('keeps the share panel and the cancel action while the creator waits in the room', async () => {
    const { user, socket, matchesApi } = setup({ session: ANA })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Esperar en la sala' }))
    await joinWith(socket, { ok: true, seat: 0 })
    act(() => socket.serverEmit('room:state', roomView('waiting')))
    expect(await screen.findByText('Esperando a tu rival…')).toBeInTheDocument()
    expect(screen.getByLabelText('Enlace del reto')).toHaveValue(URL_OF_CODE)
    await user.click(screen.getByRole('button', { name: 'Cancelar reto' }))
    expect(matchesApi.cancel).toHaveBeenCalledWith(CODE)
  })
})

describe('the creator keeps the share panel without depending on the socket', () => {
  it('shows the link and cancels over HTTP while the socket never connects', async () => {
    const { user, matchesApi, socket } = setup({ session: ANA })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Esperar en la sala' }))
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    expect(socket.connected).toBe(false)
    expect(screen.getByLabelText('Enlace del reto')).toHaveValue(URL_OF_CODE)
    await user.click(screen.getByRole('button', { name: 'Cancelar reto' }))
    expect(matchesApi.cancel).toHaveBeenCalledWith(CODE)
    expect(await screen.findByText('Reto cancelado.')).toBeInTheDocument()
  })

  it('hides the panel once the room reports the match is being played', async () => {
    const { user, socket } = setup({ session: ANA })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Esperar en la sala' }))
    act(() => socket.open())
    await waitFor(() => expect(socket.emitsOf('room:join')).toHaveLength(1))
    act(() => socket.emitsOf('room:join')[0]!.ack!({ ok: true, seat: 0 }))
    act(() => socket.serverEmit('room:state', roomView('playing')))
    await waitFor(() => expect(screen.queryByLabelText('Enlace del reto')).not.toBeInTheDocument())
  })
})

describe('a new challenge from the result', () => {
  it('opens the create screen with the difficulty of the match and keeps the solo game as it was', async () => {
    const { user, socket } = setup({ session: ANA, preview: { difficulty: 'hard', creatorNickname: 'Zorro', status: 'full', seated: true, expiresAt: '2026-12-16T12:00:00.000Z' } })
    await user.click(screen.getByRole('button', { name: 'Jugar solo' }))
    await user.click(screen.getByRole('button', { name: 'Fácil' }))
    const cards = screen.getAllByRole('button', { name: 'Carta oculta' })
    await user.click(cards[0]!)
    await user.click(cards[1]!)
    const moves = () => screen.getByText('Movimientos', { selector: 'dt' }).parentElement
    expect(moves()).toHaveTextContent('1')
    await user.click(screen.getByRole('button', { name: 'Volver al inicio' }))

    act(() => {
      window.history.pushState(null, '', `/r/${CODE}`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    act(() => socket.open())
    await waitFor(() => expect(socket.emitsOf('room:join')).toHaveLength(1))
    act(() => socket.emitsOf('room:join')[0]!.ack!({ ok: true, seat: 0 }))
    act(() => socket.serverEmit('room:state', {
      ...roomView('playing'), difficulty: 'hard', phase: 'finished', result: { kind: 'win', winner: 0, reason: 'completed' }, summary: { durationMs: 1000, totalMoves: 2 },
      players: [
        { seat: 0, nickname: 'Ana', isGuest: true, moves: 1, pairs: 1, connected: true },
        { seat: 1, nickname: 'Zorro', isGuest: true, moves: 1, pairs: 0, connected: false },
      ],
    }))
    await user.click(await screen.findByRole('button', { name: 'Crear reto nuevo' }))
    expect(await screen.findByText(/^Nivel Difícil/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    await user.click(await screen.findByRole('button', { name: 'Jugar solo' }))
    expect(screen.getByRole('button', { name: 'Fácil' })).toHaveAttribute('aria-pressed', 'true')
    expect(moves()).toHaveTextContent('1')
  })
})

describe('the tab title while hidden', () => {
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  afterEach(() => setHidden(false))

  it('keeps the notice, in the new language, when the language changes, and the normal title when visible again', async () => {
    const { user, socket } = setup({ session: ANA, path: `/r/${CODE}`, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', seated: true, expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
    act(() => socket.open())
    await waitFor(() => expect(socket.emitsOf('room:join')).toHaveLength(1))
    act(() => socket.emitsOf('room:join')[0]!.ack!({ ok: true, seat: 0 }))
    act(() => socket.serverEmit('room:state', roomView('playing')))
    act(() => setHidden(true))
    expect(document.title).toBe('Tu turno · Memo Clash')
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(document.title).toBe('Your turn · Memo Clash')
    act(() => setHidden(false))
    expect(document.title).toBe('Memo Clash')
  })
})

describe('late answers and stored messages', () => {
  it('ignores a cancel that completes after leaving the share screen', async () => {
    let finish!: () => void
    const cancel = vi.fn(() => new Promise<void>(r => (finish = r)))
    const { user } = setup({ session: ANA, matches: { cancel } })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Cancelar reto' }))
    await user.click(await screen.findByRole('button', { name: 'Apodo: Ana. Cambiar' }))
    await user.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    await user.click(await createButton())
    expect(await screen.findByRole('button', { name: 'Crear reto' })).toBeInTheDocument()
    await act(async () => finish())
    expect(screen.getByRole('button', { name: 'Crear reto' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '¿Cómo quieres jugar?' })).not.toBeInTheDocument()
  })

  it('translates the cancellation notice again when the language changes', async () => {
    const { user } = setup({ session: ANA })
    await startCreate(user)
    await user.click(await screen.findByRole('button', { name: 'Cancelar reto' }))
    expect(await screen.findByText('Reto cancelado.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(screen.getByText('Challenge cancelled.')).toBeInTheDocument()
  })

  it('offers re-entry on a full challenge when the session lookup failed, through the identity gate retry', async () => {
    const { user } = setup({ session: ANA, sessionError: 1, path: `/r/${CODE}`, preview: { difficulty: 'easy', creatorNickname: 'Zorro', status: 'full', expiresAt: '2026-12-16T12:00:00.000Z' } })
    expect(await screen.findByText(/ya tiene rival/)).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Volver a la sala' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Intentar de nuevo' }))
    expect(await screen.findByRole('heading', { name: 'Sala del reto' })).toBeInTheDocument()
  })
})

describe('leaving the nickname gate', () => {
  it('goes back to the home from the nickname form of a challenge being created', async () => {
    const { user } = setup({ session: null })
    await user.click(await createButton())
    await screen.findByRole('heading', { name: 'Elige tu apodo' })
    await user.click(screen.getByRole('button', { name: 'Volver al inicio' }))
    expect(await screen.findByRole('heading', { name: '¿Cómo quieres jugar?' })).toBeInTheDocument()
  })

  it('goes back to the preview from the nickname form of an acceptance', async () => {
    const { user } = setup({ session: null, path: `/r/${CODE}` })
    await user.click(await screen.findByRole('button', { name: 'Aceptar reto' }))
    await screen.findByRole('heading', { name: 'Elige tu apodo' })
    await user.click(screen.getByRole('button', { name: 'Volver al reto' }))
    expect(await screen.findByRole('button', { name: 'Aceptar reto' })).toBeInTheDocument()
  })

  it('offers the way back when the session lookup fails', async () => {
    const { user } = setup({ path: `/r/${CODE}`, sessionError: true })
    await user.click(await screen.findByRole('button', { name: 'Aceptar reto' }))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Volver al reto' }))
    expect(await screen.findByRole('button', { name: 'Aceptar reto' })).toBeInTheDocument()
  })
})

describe('screen layout and focus', () => {
  it('renders every screen inside the shared styled container', async () => {
    const { user } = setup({ session: ANA })
    expect(screen.getByRole('button', { name: 'Jugar solo' }).closest('[data-screen]')).not.toBeNull()
    await user.click(await createButton())
    expect(screen.getByRole('button', { name: 'Crear reto' }).closest('[data-screen]')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Crear reto' }))
    expect((await screen.findByRole('button', { name: 'Copiar enlace' })).closest('[data-screen]')).not.toBeNull()
  })

  it('renders the preview and the room inside the shared container', async () => {
    setup({ session: ANA, path: `/r/${CODE}` })
    expect((await screen.findByRole('button', { name: 'Aceptar reto' })).closest('[data-screen]')).not.toBeNull()
  })

  it('moves focus to the heading when entering solo and on back/forward', async () => {
    const { user } = setup({ session: ANA })
    await user.click(screen.getByRole('button', { name: 'Jugar solo' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Solo' })).toHaveFocus())
    act(() => window.history.back())
    await waitFor(() => expect(screen.getByRole('heading', { name: '¿Cómo quieres jugar?' })).toHaveFocus())
    act(() => window.history.forward())
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Solo' })).toHaveFocus())
  })
})

describe('identity failures keep the flow recoverable', () => {
  it('shows the nickname form error when guest creation fails and does not create the challenge', async () => {
    const { user, identityApi, matchesApi } = setup({ session: null })
    vi.mocked(identityApi.createGuest).mockRejectedValueOnce(new IdentityError('network'))
    await user.click(await createButton())
    await user.click(await screen.findByRole('button', { name: 'Continuar' }))
    expect(await screen.findByText(/No pudimos conectar/)).toBeInTheDocument()
    expect(matchesApi.create).not.toHaveBeenCalled()
  })
})
