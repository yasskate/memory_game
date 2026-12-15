import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import GameStats from './GameStats'

const labels = { moves: 'Movimientos', pairs: 'Parejas', time: 'Tiempo', best: 'Récord', noBest: '—' }

const renderStats = (overrides: Partial<React.ComponentProps<typeof GameStats>> = {}) =>
  render(<GameStats moves={0} matchedPairs={0} totalPairs={12} elapsedSeconds={0} bestMoves={null} labels={labels} {...overrides} />)

/** The tile that holds a label: its term and its figure share a parent. */
const tile = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!

describe('GameStats', () => {
  it('shows the four stats with their labels', () => {
    renderStats()

    expect(tile('Movimientos')).toHaveTextContent('0')
    expect(tile('Parejas')).toHaveTextContent('0/12')
    expect(tile('Tiempo')).toHaveTextContent('0:00')
    expect(tile('Récord')).toHaveTextContent('—')
  })

  it('formats pairs as x/n, time as m:ss and the best result in moves', () => {
    renderStats({ moves: 9, matchedPairs: 5, totalPairs: 8, elapsedSeconds: 125, bestMoves: 11 })

    expect(tile('Movimientos')).toHaveTextContent('9')
    expect(tile('Parejas')).toHaveTextContent('5/8')
    expect(tile('Tiempo')).toHaveTextContent('2:05')
    expect(tile('Récord')).toHaveTextContent('11')
  })

  it('keeps the clock out of any live region', () => {
    const { container } = renderStats({ elapsedSeconds: 7 })

    expect(container.querySelector('[aria-live], [role="status"], [role="timer"], [role="alert"]')).toBeNull()
  })
})
