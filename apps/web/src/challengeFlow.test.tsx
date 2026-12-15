import type { FeaturesResponse, MatchPreview } from '@memory-game/game'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { IdentityError, type Identity, type IdentityApi } from './identity/identityClient'
import { FakeSocket } from './test/fakeSocket'
import { MatchesError, type MatchesApi } from './versus/matchesClient'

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
}

const setup = ({ session = null, features = { versus: true }, matches = {}, preview, path = '/', noApi }: Setup = {}) => {
  window.history.replaceState(null, '', path)
  const identityApi: IdentityApi = {
    getSession: vi.fn(async () => session),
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
    await user.click(await createButton())
    await waitFor(() => expect(matchesApi.create).toHaveBeenCalledWith('hard', expect.anything()))
  })
})

describe('creating a challenge', () => {
  it('creates it with an existing session and shows the share screen with the API link, focused', async () => {
    const { user, matchesApi, identityApi } = setup({ session: ANA })
    await user.click(await createButton())
    const heading = await screen.findByRole('heading', { name: 'Tu reto está listo' })
    expect(matchesApi.create).toHaveBeenCalledWith('medium', expect.anything())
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
    expect(await screen.findByRole('heading', { name: 'Tu reto está listo' })).toBeInTheDocument()
    expect(matchesApi.create).toHaveBeenCalledTimes(1)
  })

  it('copies the link and confirms it', async () => {
    const { user } = setup({ session: ANA })
    // user-event installs its own clipboard when it is set up, so spy on that one.
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    await user.click(await createButton())
    await user.click(await screen.findByRole('button', { name: 'Copiar enlace' }))
    expect(writeText).toHaveBeenCalledWith(URL_OF_CODE)
    expect(await screen.findByText('Enlace copiado.')).toBeInTheDocument()
  })

  it('falls back to selecting the link when the clipboard is not available', async () => {
    const { user } = setup({ session: ANA })
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    await user.click(await createButton())
    await user.click(await screen.findByRole('button', { name: 'Copiar enlace' }))
    expect(await screen.findByText(/Selecciona el enlace y cópialo/)).toBeInTheDocument()
    expect(screen.getByLabelText('Enlace del reto')).toHaveFocus()
  })

  it('offers WhatsApp and Telegram, and the native menu only when the browser has it', async () => {
    const { user } = setup({ session: ANA })
    await user.click(await createButton())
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
    await user.click(await createButton())
    await user.click(await screen.findByRole('button', { name: 'Compartir' }))
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: URL_OF_CODE }))
  })

  it('cancels the challenge and goes back to the home with a confirmation', async () => {
    const { user, matchesApi } = setup({ session: ANA })
    await user.click(await createButton())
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
    [new MatchesError('network'), /No pudimos conectar/],
    [new MatchesError('server'), /Algo falló/],
    [new MatchesError('version-unsupported', { client: 'old' }), /versión nueva, recarga/],
    [new MatchesError('version-unsupported', { client: 'new' }), /actualizando/],
  ])('translates a failed creation (%#) into an actionable message', async (error, message) => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw error }) } })
    await user.click(await createButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: error.kind === 'version-unsupported' && error.client === 'old' ? 'Recargar la página' : 'Reintentar' })).toBeInTheDocument()
  })

  it('shows the messages in English', async () => {
    const { user } = setup({ session: ANA, matches: { create: vi.fn(async () => { throw new MatchesError('network') }) } })
    await user.click(screen.getByRole('button', { name: 'English' }))
    await user.click(await screen.findByRole('button', { name: 'Create challenge' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not connect/)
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
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText(/Zorro te reta/)).toBeInTheDocument()
  })

  it('shows a link without versus support as unavailable instead of failing', async () => {
    setup({ path, noApi: true })
    expect(await screen.findByText(/no están disponibles/)).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Ir al inicio' })).toBeInTheDocument()
  })

  it('goes back to the home from the browser history', async () => {
    const { user } = setup({ session: ANA })
    await user.click(await createButton())
    await screen.findByRole('heading', { name: 'Tu reto está listo' })
    act(() => {
      window.history.replaceState(null, '', '/')
      fireEvent(window, new PopStateEvent('popstate', { state: null }))
    })
    expect(await screen.findByRole('heading', { name: '¿Cómo quieres jugar?' })).toBeInTheDocument()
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
