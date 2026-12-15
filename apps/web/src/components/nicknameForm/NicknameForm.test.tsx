import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translations, type Language } from '../../i18n/translations'
import { IdentityError, type Identity } from '../../identity/identityClient'
import type { IdentityResult } from '../../identity/useIdentity'
import NicknameForm, { MAX_SUGGESTION_CHECKS } from './NicknameForm'
import { RETRY_INTERVAL_MS, useIdentity } from '../../identity/useIdentity'

const ok = (nickname: string): IdentityResult => ({
  ok: true,
  identity: { id: 'u1', nickname, isGuest: true } satisfies Identity,
})
const fail = (kind: ConstructorParameters<typeof IdentityError>[0], client?: 'old' | 'new'): IdentityResult => ({
  ok: false,
  error: new IdentityError(kind, client),
})

const sequence = (values: number[]) => {
  let i = 0
  return () => values[i++ % values.length]
}

interface Options {
  language?: Language
  mode?: 'create' | 'edit'
  initialNickname?: string
  onSubmit?: (nickname: string) => Promise<IdentityResult>
  checkAvailability?: (nickname: string) => Promise<boolean>
  random?: () => number
  onReload?: () => void
  retrying?: boolean
}

const setup = ({ language = 'es', ...options }: Options = {}) => {
  const onSubmit = options.onSubmit ?? vi.fn(async (nickname: string) => ok(nickname))
  const utils = render(
    <NicknameForm
      strings={translations[language].nickname}
      language={language}
      mode={options.mode ?? 'create'}
      initialNickname={options.initialNickname}
      onSubmit={onSubmit}
      checkAvailability={options.checkAvailability}
      random={options.random ?? sequence([0.2, 0, 0.42])}
      onReload={options.onReload}
      retrying={options.retrying}
    />,
  )
  return { onSubmit, user: userEvent.setup(), ...utils }
}

describe('NicknameForm', () => {
  it('has a labelled input pre-filled with a suggestion in the UI language order', () => {
    setup()
    expect(screen.getByLabelText('Apodo')).toHaveValue('ZorroVeloz42')
  })

  it('suggests in English order and regenerates in both languages', async () => {
    const { user } = setup({ language: 'en', random: sequence([0.2, 0, 0.42, 0.5, 0.5, 0.07]) })
    const input = screen.getByLabelText('Nickname')
    expect(input).toHaveValue('SwiftFox42')
    await user.click(screen.getByRole('button', { name: 'Generate another' }))
    expect(input).not.toHaveValue('SwiftFox42')
    expect((input as HTMLInputElement).value).toMatch(/^[A-Za-z]+\d{2}$/)
  })

  describe('field state', () => {
    const input = () => screen.getByLabelText('Apodo')

    it('is neutral at rest and keeps the rules and status related to the input', async () => {
      setup({ checkAvailability: async () => true })
      await screen.findByText('Este apodo parece disponible.')
      const described = input().getAttribute('aria-describedby')!.split(' ')
      expect(described).toHaveLength(2)
      expect(document.getElementById(described[0])).toHaveTextContent(translations.es.nickname.rules)
      expect(document.getElementById(described[1])).toHaveTextContent('Este apodo parece disponible.')
    })

    it('shows checking while the advisory check is pending', async () => {
      setup({ checkAvailability: () => new Promise<boolean>(() => {}) })
      await waitFor(() => expect(input()).toHaveAttribute('data-field-state', 'checking'))
      expect(input()).not.toHaveAttribute('aria-invalid')
    })

    it('shows available once the nickname looks free', async () => {
      setup({ checkAvailability: async () => true })
      await waitFor(() => expect(input()).toHaveAttribute('data-field-state', 'available'))
      expect(input()).not.toHaveAttribute('aria-invalid')
    })

    it('shows a taken hint with the danger border but without aria-invalid (advisory)', async () => {
      const { user } = setup({ checkAvailability: async () => false })
      await user.click(input())
      await user.tab()
      await screen.findByText('Este apodo ya está en uso.')
      expect(input()).toHaveAttribute('data-field-state', 'taken')
      expect(input()).not.toHaveAttribute('aria-invalid')
    })

    it('clears the taken state when the authoritative save succeeds', async () => {
      const { user } = setup({ mode: 'edit', initialNickname: 'ZorroVeloz42', checkAvailability: async () => false })
      await user.click(input())
      await user.tab()
      await screen.findByText('Este apodo ya está en uso.')
      expect(input()).toHaveAttribute('data-field-state', 'taken')
      await user.click(screen.getByRole('button', { name: 'Guardar apodo' }))
      await screen.findByText(translations.es.nickname.saved)
      expect(input()).not.toHaveAttribute('data-field-state', 'taken')
    })

    it('ignores a blur during a pending save, so a late taken answer cannot override the saved nickname', async () => {
      let finishSave!: (result: IdentityResult) => void
      const onSubmit = vi.fn(() => new Promise<IdentityResult>(resolve => (finishSave = resolve)))
      let answerCheck!: (available: boolean) => void
      const checkAvailability = vi.fn(() => new Promise<boolean>(resolve => (answerCheck = resolve)))
      const { user } = setup({ mode: 'edit', initialNickname: 'ZorroVeloz42', onSubmit, checkAvailability })
      await user.click(input())
      await user.keyboard('{Enter}')
      await user.tab() // blur while the save is pending
      await act(async () => finishSave(ok('ZorroVeloz42')))
      await screen.findByText(translations.es.nickname.saved)
      await act(async () => answerCheck?.(false))
      expect(screen.queryByText('Este apodo ya está en uso.')).not.toBeInTheDocument()
      expect(input()).not.toHaveAttribute('data-field-state', 'taken')
      expect(checkAvailability).not.toHaveBeenCalled()
    })

    it('does not re-check the saved nickname on a later blur until it is edited', async () => {
      const checkAvailability = vi.fn(async () => true)
      const { user } = setup({ mode: 'edit', initialNickname: 'ZorroVeloz42', checkAvailability })
      await user.click(screen.getByRole('button', { name: 'Guardar apodo' }))
      await screen.findByText(translations.es.nickname.saved)
      await user.click(input())
      await user.tab()
      expect(checkAvailability).not.toHaveBeenCalled()
      await user.type(input(), '7')
      await user.tab()
      expect(checkAvailability).toHaveBeenCalledWith('ZorroVeloz427')
    })

    it('shows error with aria-invalid and the message linked by aria-describedby', async () => {
      const { user } = setup()
      await user.clear(input())
      await user.type(input(), 'a')
      await user.click(screen.getByRole('button', { name: 'Continuar' }))
      const alert = await screen.findByRole('alert')
      expect(input()).toHaveAttribute('data-field-state', 'error')
      expect(input()).toHaveAttribute('aria-invalid', 'true')
      expect(input().getAttribute('aria-describedby')!.split(' ')).toContain(alert.id)
    })

    it('leaves the error state when the user edits the value', async () => {
      const { user } = setup()
      await user.clear(input())
      await user.type(input(), 'a')
      await user.click(screen.getByRole('button', { name: 'Continuar' }))
      await screen.findByRole('alert')
      await user.type(input(), 'b')
      expect(input()).toHaveAttribute('data-field-state', 'default')
      expect(input()).not.toHaveAttribute('aria-invalid')
    })
  })

  it('regenerates in Spanish', async () => {
    const { user } = setup({ random: sequence([0.2, 0, 0.42, 0.5, 0.5, 0.07]) })
    await user.click(screen.getByRole('button', { name: 'Generar otro' }))
    expect(screen.getByLabelText('Apodo')).not.toHaveValue('ZorroVeloz42')
  })

  it('shows translated client-side validation errors in an alert and does not submit', async () => {
    const { user, onSubmit } = setup()
    const input = screen.getByLabelText('Apodo')
    await user.clear(input)
    await user.type(input, 'ab')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(screen.getByRole('alert')).toHaveTextContent('El apodo debe tener al menos 3 caracteres.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveFocus()
    expect(onSubmit).not.toHaveBeenCalled()

    await user.clear(input)
    await user.type(input, 'admin')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Ese apodo está reservado. Elige otro.')
  })

  it('maps every validation code to a string in both languages', () => {
    for (const language of ['es', 'en'] as const) {
      for (const message of Object.values(translations[language].nickname.validation)) expect(message).not.toBe('')
    }
  })

  it('submits with the keyboard only (Enter in the input)', async () => {
    const { user, onSubmit } = setup()
    await user.tab()
    expect(screen.getByLabelText('Apodo')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onSubmit).toHaveBeenCalledWith('ZorroVeloz42')
  })

  it('reaches the buttons in order with Tab', async () => {
    const { user } = setup()
    await user.tab()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Generar otro' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Continuar' })).toHaveFocus()
  })

  it('lets the user recover from a taken nickname', async () => {
    const onSubmit = vi
      .fn<(n: string) => Promise<IdentityResult>>()
      .mockResolvedValueOnce(fail('taken'))
      .mockImplementation(async n => ok(n))
    const { user } = setup({ onSubmit })
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese apodo ya está en uso. Elige otro.')
    expect(screen.getByLabelText('Apodo')).toHaveFocus()
    await user.type(screen.getByLabelText('Apodo'), '7')
    expect(screen.getByRole('alert', { hidden: true })).toBeEmptyDOMElement()
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(onSubmit).toHaveBeenLastCalledWith('ZorroVeloz427')
  })

  it('lets the user retry after a network failure with the same nickname', async () => {
    const onSubmit = vi
      .fn<(n: string) => Promise<IdentityResult>>()
      .mockResolvedValueOnce(fail('network'))
      .mockImplementation(async n => ok(n))
    const { user } = setup({ onSubmit, language: 'en' })
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't connect.")
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('alert', { hidden: true })).toBeEmptyDOMElement()
  })

  it('prevents a double submit while the request is pending', async () => {
    let resolve: (value: IdentityResult) => void = () => {}
    const onSubmit = vi.fn(() => new Promise<IdentityResult>(r => (resolve = r)))
    const { user } = setup({ onSubmit })
    const button = screen.getByRole('button', { name: 'Continuar' })
    await user.click(button)
    await user.click(screen.getByRole('button', { name: 'Guardando…' }))
    await user.keyboard('{Enter}')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Guardando…' })).toBeDisabled()
    resolve(ok('ZorroVeloz42'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled())
  })

  it('shows version-unsupported messages and a reload button for an old client', async () => {
    const onReload = vi.fn()
    const { user } = setup({ onSubmit: async () => fail('version-unsupported', 'old'), onReload })
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Hay una versión nueva, recarga la página.')
    await user.click(screen.getByRole('button', { name: 'Recargar la página' }))
    expect(onReload).toHaveBeenCalled()
  })

  it('tells a newer client the server is updating while it retries, and gives up with a final message', async () => {
    const { user } = setup({ onSubmit: async () => fail('version-unsupported', 'new'), language: 'en' })
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't connect. Try again later.")
  })

  it.each([
    ['success', ok('ZorroVeloz42'), null],
    ['taken', fail('taken'), 'ya está en uso'],
    ['network', fail('network'), 'No pudimos conectar'],
  ])('a manual retry after the retries ran out shows the new %s outcome', async (_label, outcome, message) => {
    const onSubmit = vi
      .fn<(n: string) => Promise<IdentityResult>>()
      .mockResolvedValueOnce(fail('version-unsupported', 'new'))
      .mockResolvedValue(outcome)
    const { user } = setup({ onSubmit })
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos conectar. Intenta más tarde.')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2))
    if (message) expect(await screen.findByRole('alert')).toHaveTextContent(message)
    else await waitFor(() => expect(screen.getByRole('alert', { hidden: true })).toBeEmptyDOMElement())
  })

  describe('availability hint', () => {
    it('is polite and informative on blur', async () => {
      const checkAvailability = vi.fn(async () => true)
      const { user } = setup({ checkAvailability })
      await user.click(screen.getByLabelText('Apodo'))
      await user.tab()
      expect(await screen.findByRole('status')).toHaveTextContent('Este apodo parece disponible.')
      expect(checkAvailability).toHaveBeenCalledWith('ZorroVeloz42')
    })

    it('does not block submitting when the nickname looks taken', async () => {
      const { user, onSubmit } = setup({ checkAvailability: async () => false })
      await user.click(screen.getByLabelText('Apodo'))
      await user.tab()
      expect(await screen.findByRole('status')).toHaveTextContent('Este apodo ya está en uso.')
      await user.click(screen.getByRole('button', { name: 'Continuar' }))
      expect(onSubmit).toHaveBeenCalledTimes(1)
    })

    it('still allows submitting when the check fails', async () => {
      const { user, onSubmit } = setup({
        checkAvailability: async () => {
          throw new IdentityError('network')
        },
      })
      await user.click(screen.getByLabelText('Apodo'))
      await user.tab()
      expect(await screen.findByRole('status')).toHaveTextContent('No pudimos comprobar la disponibilidad')
      await user.click(screen.getByRole('button', { name: 'Continuar' }))
      expect(onSubmit).toHaveBeenCalledTimes(1)
    })

    it('does not check an invalid nickname', async () => {
      const checkAvailability = vi.fn(async () => true)
      const { user } = setup({ checkAvailability })
      const input = screen.getByLabelText('Apodo')
      await user.clear(input)
      await user.type(input, 'a b')
      await user.tab()
      expect(checkAvailability).toHaveBeenCalledTimes(1) // only the initial suggestion
    })
  })

  it('edit mode starts from the current nickname and announces the saved value', async () => {
    const { user, onSubmit } = setup({ mode: 'edit', initialNickname: 'Actual01' })
    expect(screen.getByLabelText('Apodo')).toHaveValue('Actual01')
    const input = screen.getByLabelText('Apodo')
    await user.clear(input)
    await user.type(input, 'Nuevo02')
    await user.click(screen.getByRole('button', { name: 'Guardar apodo' }))
    expect(onSubmit).toHaveBeenCalledWith('Nuevo02')
    expect(await screen.findByRole('status')).toHaveTextContent('Apodo guardado.')
  })

  it('does not touch web storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(setItem).not.toHaveBeenCalled()
    setItem.mockRestore()
  })

  it('makes the input read-only while saving, so the result matches the submitted value', async () => {
    let resolve: (value: IdentityResult) => void = () => {}
    const onSubmit = vi.fn(() => new Promise<IdentityResult>(r => (resolve = r)))
    const { user } = setup({ onSubmit })
    const input = screen.getByLabelText('Apodo')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(input).toHaveAttribute('readonly')
    expect(screen.getByRole('status')).toHaveTextContent('Guardando…')
    input.focus()
    expect(input).toHaveFocus()
    await user.type(input, 'XYZ')
    expect(input).toHaveValue('ZorroVeloz42')
    resolve(ok('ZorroVeloz42'))
    await waitFor(() => expect(input).not.toHaveAttribute('readonly'))
    expect(onSubmit).toHaveBeenCalledWith('ZorroVeloz42')
  })

  it('clears the checking state when submitting during a pending availability check', async () => {
    let resolve: (value: boolean) => void = () => {}
    const checkAvailability = vi.fn(() => new Promise<boolean>(r => (resolve = r)))
    const { user, onSubmit } = setup({ checkAvailability })
    expect(screen.getByRole('status')).toHaveTextContent('Comprobando disponibilidad…')
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status', { hidden: true })).not.toHaveTextContent('Comprobando')
    await act(async () => resolve(true))
    expect(screen.getByRole('status', { hidden: true })).not.toHaveTextContent('disponible')
  })

  describe('suggestion collisions', () => {
    // Each suggestion consumes 3 random values: animal, adjective, number.
    const randoms = () => sequence([0.2, 0, 0.42, 0.1, 0.1, 0.11, 0.2, 0.2, 0.12, 0.3, 0.3, 0.13, 0.4, 0.4, 0.14, 0.5, 0.5, 0.15])

    it('regenerates an unavailable initial suggestion until a free one is found', async () => {
      const taken = new Set<string>()
      const checkAvailability = vi.fn(async (nickname: string) => {
        const free = taken.size >= 2
        taken.add(nickname)
        return free
      })
      setup({ checkAvailability, random: randoms() })
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('parece disponible'))
      expect(checkAvailability).toHaveBeenCalledTimes(3)
      const checked = checkAvailability.mock.calls.map(([n]) => n)
      expect(new Set(checked).size).toBe(3)
      expect(screen.getByLabelText('Apodo')).toHaveValue(checked[2])
    })

    it('stops after a bounded number of attempts and keeps the last suggestion with a hint', async () => {
      const checkAvailability = vi.fn(async () => false)
      const { user, onSubmit } = setup({ checkAvailability, random: randoms() })
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ya está en uso'))
      expect(checkAvailability).toHaveBeenCalledTimes(MAX_SUGGESTION_CHECKS)
      await user.click(screen.getByRole('button', { name: 'Continuar' }))
      expect(onSubmit).toHaveBeenCalledTimes(1)
    })

    it('keeps the suggestion and allows submitting when the check fails', async () => {
      const checkAvailability = vi.fn(async () => {
        throw new IdentityError('network')
      })
      const { user, onSubmit } = setup({ checkAvailability })
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No pudimos comprobar'))
      expect(checkAvailability).toHaveBeenCalledTimes(1)
      expect(screen.getByLabelText('Apodo')).toHaveValue('ZorroVeloz42')
      await user.click(screen.getByRole('button', { name: 'Continuar' }))
      expect(onSubmit).toHaveBeenCalledWith('ZorroVeloz42')
    })

    it('checks and replaces regenerated suggestions too, but only hints at typed values', async () => {
      const checkAvailability = vi.fn(async (nickname: string) => nickname !== 'Escrito01')
      const { user } = setup({ checkAvailability, random: randoms() })
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('parece disponible'))
      const input = screen.getByLabelText('Apodo')
      await user.clear(input)
      await user.type(input, 'Escrito01')
      await user.tab()
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ya está en uso'))
      expect(input).toHaveValue('Escrito01')
    })
  })
})

describe('NicknameForm with the real identity hook', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
  afterEach(() => vi.useRealTimers())

  const Harness = ({ createGuest }: { createGuest: (n: string) => Promise<Identity> }) => {
    const identity = useIdentity({
      getSession: async () => null,
      createGuest,
      checkAvailability: async () => true,
      updateNickname: async nickname => ({ id: 'u1', nickname, isGuest: true }),
    })
    return (
      <>
        <NicknameForm
          strings={translations.es.nickname}
          language='es'
          mode='create'
          onSubmit={identity.createGuest}
          random={sequence([0.2, 0, 0.42])}
          retrying={identity.state.status === 'error' && identity.state.retry === 'waiting'}
        />
        <div data-testid='who'>{identity.identity?.nickname ?? ''}</div>
      </>
    )
  }

  it.each([
    ['success', 'ok'],
    ['taken', 'taken'],
    ['network', 'network'],
  ])('shows an updating message, then the final %s outcome after the retry', async (_label, outcome) => {
    const createGuest = vi
      .fn<(n: string) => Promise<Identity>>()
      .mockRejectedValueOnce(new IdentityError('version-unsupported', 'new'))
      .mockImplementation(async nickname => {
        if (outcome === 'taken') throw new IdentityError('taken')
        if (outcome === 'network') throw new IdentityError('network')
        return { id: 'u1', nickname, isGuest: true }
      })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<Harness createGuest={createGuest} />)
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Estamos actualizando'))
    expect(screen.getByRole('button', { name: 'Guardando…' })).toBeDisabled()

    await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS))
    if (outcome === 'ok') {
      await waitFor(() => expect(screen.getByTestId('who')).toHaveTextContent('ZorroVeloz42'))
    } else {
      const expected = outcome === 'taken' ? 'ya está en uso' : 'No pudimos conectar'
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(expected))
      expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled()
    }
    expect(createGuest).toHaveBeenCalledTimes(2)
  })
})
