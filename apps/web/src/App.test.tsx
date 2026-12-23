import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import App from './App'
import { PROGRESS_STORAGE_KEY } from './utils/progressStorage'

type User = ReturnType<typeof userEvent.setup>

/** The app opens on the home; these tests play the solo game, so they enter it first. */
const renderSolo = () => {
  const view = render(<App />)
  fireEvent.click(screen.getByRole('button', { name: /^(Jugar solo|Play solo)$/ }))
  return view
}

const storedProgress = () => JSON.parse(window.localStorage.getItem(PROGRESS_STORAGE_KEY) ?? 'null')

/** The stat tile with the given label: its term and its figure share a parent. */
const stat = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!

const hiddenCards = () => screen.getAllByRole('button', { name: /^(Carta oculta|Hidden card)$/ })
const faceOf = (button: HTMLElement) => button.querySelector('.card-face--front img')?.getAttribute('src')

/** Hidden cards grouped by face: [matching pair, matching pair, ...]. */
const pairsOnBoard = () => {
  const byFace = new Map<string | null | undefined, HTMLElement[]>()
  hiddenCards().forEach(button => byFace.set(faceOf(button), [...(byFace.get(faceOf(button)) ?? []), button]))
  return [...byFace.values()]
}

/** Finds every pair through each card's face image and matches them all without a miss. */
const winGame = async (user: User, beforeLastPair?: () => void) => {
  const board = screen.getByRole('region', { name: /tablero|board/i })
  const buttons = within(board).getAllByRole('button')
  const pairs = new Map<string, HTMLElement[]>()

  buttons.forEach(button => {
    const face = button.querySelector('.card-face--front img')?.getAttribute('src') ?? ''
    pairs.set(face, [...(pairs.get(face) ?? []), button])
  })

  const all = [...pairs.values()]
  for (const [index, [first, second]] of all.entries()) {
    if (index === all.length - 1) beforeLastPair?.()
    await user.click(first)
    await user.click(second)
  }

  return pairs.size
}

describe('App header', () => {
  it('shows the Memo Clash wordmark with a gold "Clash" and a decorative logo', () => {
    renderSolo()

    const heading = screen.getByRole('heading', { level: 1, name: 'Memo Clash' })
    expect(within(heading).getByText('Clash')).toBeInTheDocument()
    expect(document.querySelector('header svg')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByText('Juego de memoria')).not.toBeInTheDocument()
    // The intro text survives only as the initial hint in the status line, not as a paragraph.
    expect(screen.getAllByText(/Encuentra todas las parejas/)).toEqual([screen.getByRole('status')])
  })

  it('switches language with ES/EN buttons that keep a full accessible name and lang', async () => {
    const user = userEvent.setup()
    renderSolo()

    const es = screen.getByRole('button', { name: 'Español' })
    const en = screen.getByRole('button', { name: 'English' })
    expect(es).toHaveTextContent('ES')
    expect(en).toHaveTextContent('EN')
    expect(es).toHaveAttribute('lang', 'es')
    expect(en).toHaveAttribute('lang', 'en')
    expect(es).toHaveAttribute('aria-pressed', 'true')
    expect(en).toHaveAttribute('aria-pressed', 'false')

    await user.click(en)

    expect(en).toHaveAttribute('aria-pressed', 'true')
    expect(es).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('App', () => {
  it('renders a complete, playable board at the default medium difficulty', () => {
    renderSolo()

    expect(screen.getByRole('heading', { name: 'Memo Clash' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Carta oculta' })).toHaveLength(24)
    expect(screen.getByRole('button', { name: 'Medio' })).toHaveAttribute('aria-pressed', 'true')
    expect(stat('Movimientos')).toHaveTextContent('0')
    expect(stat('Parejas')).toHaveTextContent('0/12')
    expect(stat('Tiempo')).toHaveTextContent('0:00')
    expect(stat('Récord')).toHaveTextContent('—')
    expect(screen.getByRole('status')).toHaveTextContent('Encuentra todas las parejas con el menor número de movimientos.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['Fácil', 16],
    ['Medio', 24],
    ['Difícil', 32],
  ])('deals the right number of cards for %s and remembers the choice', async (label, cardCount) => {
    const user = userEvent.setup()
    const { unmount } = renderSolo()

    await user.click(screen.getByRole('button', { name: label }))

    expect(screen.getAllByRole('button', { name: 'Carta oculta' })).toHaveLength(cardCount)
    expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true')

    unmount()
    // A reload keeps the screen (history state), so the game is still on.
    render(<App />)

    expect(screen.getAllByRole('button', { name: 'Carta oculta' })).toHaveLength(cardCount)
  })

  it('flips a mismatched pair back after a short delay', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup()
      renderSolo()
      const buttons = screen.getAllByRole('button', { name: 'Carta oculta' })
      const faceOf = (button: HTMLElement) => button.querySelector('.card-face--front img')?.getAttribute('src')
      const second = buttons.find(button => faceOf(button) !== faceOf(buttons[0]))!

      await user.click(buttons[0])
      await user.click(second)

      expect(screen.getAllByRole('button', { name: /^Carta descubierta: \S/ })).toHaveLength(2)
      expect(stat('Movimientos')).toHaveTextContent('1')

      await act(() => vi.advanceTimersByTimeAsync(900))

      expect(screen.queryByRole('button', { name: /^Carta descubierta: \S/ })).not.toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: 'Carta oculta' })).toHaveLength(24)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a win dialog with the moves and saves the first result as the best', async () => {
    const user = userEvent.setup()
    renderSolo()
    await user.click(screen.getByRole('button', { name: 'Fácil' }))

    const pairCount = await winGame(user)

    const dialog = screen.getByRole('dialog', { name: '¡Ganaste!' })
    expect(pairCount).toBe(8)
    expect(dialog).toHaveTextContent('Nivel Fácil')
    expect(dialog).toHaveTextContent('¡Lo lograste en 8 movimientos!')
    expect(dialog).toHaveTextContent('¡Nuevo récord!')
    expect(dialog).toHaveTextContent('Tu mejor partida: 8 movimientos')
    expect(stat('Récord')).toHaveTextContent('8')
    expect(storedProgress()).toEqual({ difficulty: 'easy', bestMoves: { easy: 8, medium: null, hard: null } })
    expect(within(dialog).getByRole('button', { name: 'Jugar de nuevo' })).toHaveFocus()
  })

  it('shows the previous best when a game does not beat it', async () => {
    window.localStorage.setItem(
      PROGRESS_STORAGE_KEY,
      JSON.stringify({ difficulty: 'easy', bestMoves: { easy: 8, medium: null, hard: null } }),
    )
    const user = userEvent.setup()
    renderSolo()

    expect(stat('Récord')).toHaveTextContent('8')

    await winGame(user)

    const dialog = screen.getByRole('dialog', { name: '¡Ganaste!' })
    expect(dialog).not.toHaveTextContent('¡Nuevo récord!')
    expect(dialog).toHaveTextContent('Tu mejor partida: 8 movimientos')
  })

  it('shows the frozen win time in the dialog and resets it on a new game', async () => {
    let now = 1000
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const user = userEvent.setup()
      renderSolo()
      await user.click(screen.getByRole('button', { name: 'Fácil' }))
      await winGame(user, () => {
        now = 84000
      })

      const dialog = screen.getByRole('dialog', { name: '¡Ganaste!' })
      expect(dialog).toHaveTextContent('Tiempo: 1:23')
      now = 500000
      await act(() => new Promise(resolve => setTimeout(resolve, 1200)))
      expect(dialog).toHaveTextContent('Tiempo: 1:23')

      await user.click(within(dialog).getByRole('button', { name: 'Jugar de nuevo' }))
      expect(stat('Tiempo')).toHaveTextContent('0:00')
      await winGame(user, () => {
        now = 500000 + 5000
      })
      expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toHaveTextContent('Tiempo: 0:05')
    } finally {
      spy.mockRestore()
    }
  })

  it('shows the win time in English', async () => {
    let now = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      const user = userEvent.setup()
      renderSolo()
      await user.click(screen.getByRole('button', { name: 'English' }))
      await user.click(screen.getByRole('button', { name: 'Easy' }))
      await winGame(user, () => {
        now = 65000
      })
      expect(screen.getByRole('dialog', { name: 'You won!' })).toHaveTextContent('Time: 1:05')
    } finally {
      spy.mockRestore()
    }
  })

  it('dismisses the win dialog on Escape when the close event arrives later, and reopens it after the next win', async () => {
    const queued: Array<() => void> = []
    const closeSpy = vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return
      this.removeAttribute('open')
      // Browsers deliver the `close` event as a later task.
      queued.push(() => this.dispatchEvent(new Event('close')))
    })
    try {
      const user = userEvent.setup()
      renderSolo()
      await user.click(screen.getByRole('button', { name: 'Fácil' }))
      await winGame(user)

      const dialog = screen.getByRole('dialog', { name: '¡Ganaste!' }) as HTMLDialogElement
      const cancel = new Event('cancel', { cancelable: true })
      dialog.dispatchEvent(cancel)
      expect(cancel.defaultPrevented).toBe(false)
      dialog.close()
      act(() => queued.splice(0).forEach(deliver => deliver()))

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: /^Carta descubierta: \S/ })).toHaveLength(16)

      await user.click(screen.getByRole('button', { name: 'Nueva partida' }))
      await winGame(user)
      expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
    } finally {
      closeSpy.mockRestore()
    }
  })

  it('lets the player view the board, then shows the dialog again after the next win', async () => {
    const user = userEvent.setup()
    renderSolo()
    await user.click(screen.getByRole('button', { name: 'Fácil' }))
    await winGame(user)

    await user.click(screen.getByRole('button', { name: 'Ver tablero' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Carta descubierta: \S/ })).toHaveLength(16)

    await user.click(screen.getByRole('button', { name: 'Nueva partida' }))
    await winGame(user)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Jugar de nuevo' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(stat('Movimientos')).toHaveTextContent('0')
    expect(screen.getAllByRole('button', { name: 'Carta oculta' })).toHaveLength(16)

    await winGame(user)
    expect(screen.getByRole('dialog', { name: '¡Ganaste!' })).toBeInTheDocument()
  })

  it('switches the game interface and document metadata to English', async () => {
    const user = userEvent.setup()
    renderSolo()

    await user.click(screen.getByRole('button', { name: 'English' }))

    // The brand name is not translated.
    expect(screen.getByRole('heading', { name: 'Memo Clash' })).toBeInTheDocument()
    expect(screen.getByText('Moves', { selector: 'dt' })).toBeInTheDocument()
    expect(screen.getByText('Pairs', { selector: 'dt' })).toBeInTheDocument()
    expect(screen.getByText('Time', { selector: 'dt' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Find every pair in as few moves as you can.')
    expect(screen.getByRole('button', { name: 'New game' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Difficulty' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hard' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Hidden card' })).toHaveLength(24)
    expect(screen.getByLabelText('Memory game board')).toBeInTheDocument()
    expect(document.documentElement.lang).toBe('en')
    expect(document.title).toBe('Memo Clash')

    await user.click(screen.getByRole('button', { name: 'Español' }))

    expect(screen.getByRole('heading', { name: 'Memo Clash' })).toBeInTheDocument()
    expect(document.documentElement.lang).toBe('es')
  })

  describe('stats and status line', () => {
    it('counts a found pair and announces it', async () => {
      const user = userEvent.setup()
      renderSolo()
      const [first, second] = pairsOnBoard()[0]

      await user.click(first)
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
      await user.click(second)

      expect(stat('Parejas')).toHaveTextContent('1/12')
      expect(stat('Movimientos')).toHaveTextContent('1')
      expect(screen.getByRole('status')).toHaveTextContent('¡Pareja!')
    })

    it('announces a mismatch and clears the message with the next flip', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        const user = userEvent.setup()
        renderSolo()
        const [a, b] = pairsOnBoard()

        await user.click(a[0])
        await user.click(b[0])

        expect(screen.getByRole('status')).toHaveTextContent('No coinciden.')
        expect(stat('Parejas')).toHaveTextContent('0/12')

        await act(() => vi.advanceTimersByTimeAsync(900))
        expect(screen.getByRole('status')).toHaveTextContent('No coinciden.')

        await user.click(hiddenCards()[0])
        expect(screen.getByRole('status')).toBeEmptyDOMElement()
      } finally {
        vi.useRealTimers()
      }
    })

    it('re-announces two equal results in a row by emptying the same status node between them', async () => {
      const user = userEvent.setup()
      renderSolo()
      const status = screen.getByRole('status')
      const [pairA, pairB] = pairsOnBoard()
      const sequence = [status.textContent]

      for (const card of [pairA[0], pairA[1], pairB[0], pairB[1]]) {
        await user.click(card)
        expect(screen.getByRole('status')).toBe(status)
        sequence.push(status.textContent)
      }

      expect(sequence).toEqual([
        'Encuentra todas las parejas con el menor número de movimientos.',
        '',
        '¡Pareja!',
        '',
        '¡Pareja!',
      ])
    })

    it('leaves the status line empty when the game is won', async () => {
      const user = userEvent.setup()
      renderSolo()
      await user.click(screen.getByRole('button', { name: 'Fácil' }))

      await winGame(user)

      expect(screen.getByRole('status', { hidden: true })).toBeEmptyDOMElement()
      expect(stat('Parejas')).toHaveTextContent('8/8')
    })

    it('resets stats and message on a new game', async () => {
      const user = userEvent.setup()
      renderSolo()
      const [first, second] = pairsOnBoard()[0]
      await user.click(first)
      await user.click(second)

      await user.click(screen.getByRole('button', { name: 'Nueva partida' }))

      expect(stat('Movimientos')).toHaveTextContent('0')
      expect(stat('Parejas')).toHaveTextContent('0/12')
      expect(stat('Tiempo')).toHaveTextContent('0:00')
      expect(screen.getByRole('status')).toHaveTextContent('Encuentra todas las parejas')
    })

    it('shows the clock and the messages in English and keeps the clock out of the live region', async () => {
      const user = userEvent.setup()
      renderSolo()
      await user.click(screen.getByRole('button', { name: 'English' }))
      const [first, second] = pairsOnBoard()[0]
      await user.click(first)
      await user.click(second)

      expect(screen.getByRole('status')).toHaveTextContent('A pair!')
      expect(stat('Pairs')).toHaveTextContent('1/12')
      expect(screen.getByRole('status')).not.toContainElement(stat('Time'))
      expect(stat('Time').closest('[aria-live], [role="status"]')).toBeNull()
    })

    it('shows the mismatch message in English', async () => {
      const user = userEvent.setup()
      renderSolo()
      await user.click(screen.getByRole('button', { name: 'English' }))
      const [a, b] = pairsOnBoard()
      await user.click(a[0])
      await user.click(b[0])

      expect(screen.getByRole('status')).toHaveTextContent('No match.')
    })
  })
})
