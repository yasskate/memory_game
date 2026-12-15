import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { GameCard, GameStatus } from '@memory-game/game'
import Board from './board'

const cardLabels = { hidden: 'Hidden card', revealed: (name: string) => `Revealed card: ${name}` }
const cardNames = { 1: 'Caribou', 2: 'Fox', 3: 'Owl' }

const makeCards = (overrides: Record<string, Partial<GameCard>> = {}): GameCard[] =>
  [
    { id: 'a', pairId: 1 },
    { id: 'b', pairId: 1 },
    { id: 'c', pairId: 2 },
    { id: 'd', pairId: 2 },
    { id: 'e', pairId: 3 },
    { id: 'f', pairId: 3 },
  ].map(card => ({ ...card, isFaceUp: false, isMatched: false, ...overrides[card.id] }))

const renderBoard = (cards: GameCard[], status: GameStatus, onSelectCard = vi.fn()) =>
  render(
    <Board
      cards={cards}
      difficulty='easy'
      label='Board'
      onSelectCard={onSelectCard}
      status={status}
      cardLabels={cardLabels}
      cardNames={cardNames}
    />,
  )

const states = () => screen.getAllByRole('button').map(button => button.getAttribute('data-state'))

describe('Board', () => {
  it('flags only the two face-up unmatched cards as mismatch while resolving', () => {
    renderBoard(makeCards({ a: { isFaceUp: true }, c: { isFaceUp: true }, e: { isMatched: true, isFaceUp: true }, f: { isMatched: true, isFaceUp: true } }), 'resolving')

    expect(states()).toEqual(['mismatch', 'hidden', 'mismatch', 'hidden', 'matched', 'matched'])
  })

  it('clears the mismatch once the turn is resolved', () => {
    const { rerender } = renderBoard(makeCards({ a: { isFaceUp: true }, c: { isFaceUp: true } }), 'resolving')
    expect(states().filter(state => state === 'mismatch')).toHaveLength(2)

    rerender(
      <Board cards={makeCards()} difficulty='easy' label='Board' onSelectCard={vi.fn()} status='playing' cardLabels={cardLabels} cardNames={cardNames} />,
    )
    expect(states()).toEqual(Array(6).fill('hidden'))
  })

  it('does not flag a single revealed card while playing', () => {
    renderBoard(makeCards({ a: { isFaceUp: true } }), 'playing')
    expect(states()).toEqual(['revealed', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden'])
  })

  it('keeps matched pairs matched during and after resolving', () => {
    const matched = { a: { isMatched: true, isFaceUp: true }, b: { isMatched: true, isFaceUp: true } }
    const { rerender } = renderBoard(makeCards({ ...matched, c: { isFaceUp: true }, e: { isFaceUp: true } }), 'resolving')
    expect(states().slice(0, 2)).toEqual(['matched', 'matched'])

    rerender(
      <Board cards={makeCards(matched)} difficulty='easy' label='Board' onSelectCard={vi.fn()} status='playing' cardLabels={cardLabels} cardNames={cardNames} />,
    )
    expect(states().slice(0, 2)).toEqual(['matched', 'matched'])
  })

  it('selects a card while playing and disables every card while resolving', async () => {
    const user = userEvent.setup()
    const onSelectCard = vi.fn()
    const { rerender } = renderBoard(makeCards(), 'playing', onSelectCard)

    await user.click(screen.getAllByRole('button', { name: 'Hidden card' })[1])
    expect(onSelectCard).toHaveBeenCalledWith('b')

    rerender(
      <Board cards={makeCards({ a: { isFaceUp: true }, c: { isFaceUp: true } })} difficulty='easy' label='Board' onSelectCard={onSelectCard} status='resolving' cardLabels={cardLabels} cardNames={cardNames} />,
    )
    screen.getAllByRole('button').forEach(button => expect(button).toBeDisabled())
  })
})
