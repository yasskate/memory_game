import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { translations, type Language } from '../../i18n/translations'
import { IdentityError, type Identity } from '../../identity/identityClient'
import type { IdentityResult } from '../../identity/useIdentity'
import NicknameForm from './NicknameForm'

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
      random={options.random ?? sequence([0, 0, 0.42])}
      onReload={options.onReload}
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
    const { user } = setup({ language: 'en', random: sequence([0, 0, 0.42, 0.5, 0.5, 0.07]) })
    const input = screen.getByLabelText('Nickname')
    expect(input).toHaveValue('SwiftFox42')
    await user.click(screen.getByRole('button', { name: 'Generate another' }))
    expect(input).not.toHaveValue('SwiftFox42')
    expect((input as HTMLInputElement).value).toMatch(/^[A-Za-z]+\d{2}$/)
  })

  it('regenerates in Spanish', async () => {
    const { user } = setup({ random: sequence([0, 0, 0.42, 0.5, 0.5, 0.07]) })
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

  it('tells a newer client the server is updating', async () => {
    const { user } = setup({ onSubmit: async () => fail('version-unsupported', 'new'), language: 'en' })
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("We're updating, try again in a minute.")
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
      expect(checkAvailability).not.toHaveBeenCalled()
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
})
