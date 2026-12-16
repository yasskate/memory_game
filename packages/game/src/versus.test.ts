import { describe, expect, it } from 'vitest'
import type { GameCard } from './types'
import { createVersusGame, toBoardView, totalMoves, versusReducer, type Seat, type VersusState } from './versus'

const card = (pairId: number, copy: number): GameCard => ({
  id: `card-${pairId}-${copy}`,
  pairId,
  isFaceUp: false,
  isMatched: false,
})

/** Deck layout by index: 0:A 1:B 2:A 3:B 4:C 5:C */
const deck = () => [card(1, 0), card(2, 0), card(1, 1), card(2, 1), card(3, 0), card(3, 1)]

const flip = (state: VersusState, seat: Seat, ...cardIndices: number[]) =>
  cardIndices.reduce((current, cardIndex) => versusReducer(current, { type: 'flip', seat, cardIndex }), state)

const miss = (state: VersusState, seat: Seat) => versusReducer(flip(state, seat, 0, 1), { type: 'resolve-mismatch' })

describe('createVersusGame', () => {
  it('starts with face-down cards, empty scores, and the given first turn', () => {
    const state = createVersusGame([{ ...card(1, 0), isFaceUp: true }, card(1, 1)], 1)

    expect(state.turn).toBe(1)
    expect(state.status).toBe('playing')
    expect(state.result).toBeNull()
    expect(state.players).toEqual([
      { moves: 0, pairs: 0 },
      { moves: 0, pairs: 0 },
    ])
    expect(state.cards.every(current => !current.isFaceUp && !current.isMatched)).toBe(true)
  })
})

describe('versusReducer', () => {
  it('keeps the turn after a match and scores the pair and the move', () => {
    const state = flip(createVersusGame(deck(), 0), 0, 0, 2)

    expect(state.turn).toBe(0)
    expect(state.status).toBe('playing')
    expect(state.players[0]).toEqual({ moves: 1, pairs: 1 })
    expect(state.players[1]).toEqual({ moves: 0, pairs: 0 })
    expect(state.cards[0].isMatched && state.cards[2].isMatched).toBe(true)
    expect(state.selected).toEqual([])
  })

  it('locks a mismatch until it resolves, then covers the cards and passes the turn', () => {
    const initial = createVersusGame(deck(), 0)
    let state = flip(initial, 0, 0, 1)

    expect(state.status).toBe('resolving')
    expect(state.turn).toBe(0)
    expect(state.players[0]).toEqual({ moves: 1, pairs: 0 })
    expect(initial.cards.every(current => !current.isFaceUp)).toBe(true)

    state = versusReducer(state, { type: 'resolve-mismatch' })

    expect(state.status).toBe('playing')
    expect(state.turn).toBe(1)
    expect(state.selected).toEqual([])
    expect(state.cards.every(current => !current.isFaceUp)).toBe(true)
  })

  it('ignores flips from the player who is not in turn', () => {
    const state = createVersusGame(deck(), 0)

    expect(versusReducer(state, { type: 'flip', seat: 1, cardIndex: 0 })).toBe(state)
  })

  it('ignores flips while a mismatch is resolving', () => {
    const state = flip(createVersusGame(deck(), 0), 0, 0, 1)

    expect(versusReducer(state, { type: 'flip', seat: 0, cardIndex: 4 })).toBe(state)
    expect(versusReducer(state, { type: 'flip', seat: 1, cardIndex: 4 })).toBe(state)
  })

  it.each([-1, 6, 1.5, Number.NaN])('ignores the invalid card index %s', cardIndex => {
    const state = createVersusGame(deck(), 0)

    expect(versusReducer(state, { type: 'flip', seat: 0, cardIndex })).toBe(state)
  })

  it('ignores flipping a card that is already face up or matched', () => {
    const oneUp = flip(createVersusGame(deck(), 0), 0, 0)
    expect(versusReducer(oneUp, { type: 'flip', seat: 0, cardIndex: 0 })).toBe(oneUp)

    const matched = flip(createVersusGame(deck(), 0), 0, 0, 2)
    expect(versusReducer(matched, { type: 'flip', seat: 0, cardIndex: 2 })).toBe(matched)
  })

  it('ignores resolve-mismatch when nothing is resolving', () => {
    const state = createVersusGame(deck(), 0)

    expect(versusReducer(state, { type: 'resolve-mismatch' })).toBe(state)
  })

  it('counts moves per player and in total', () => {
    let state = createVersusGame(deck(), 0)
    state = miss(state, 0) // seat 0: 1 move, turn passes
    state = miss(state, 1) // seat 1: 1 move, turn passes
    state = flip(state, 0, 4, 5) // seat 0 matches C and keeps the turn

    expect(state.players[0].moves).toBe(2)
    expect(state.players[1].moves).toBe(1)
    expect(totalMoves(state)).toBe(3)
  })

  it('declares the player with more pairs the winner when the board is complete', () => {
    let state = createVersusGame(deck(), 0)
    state = miss(state, 0)
    state = flip(state, 1, 0, 2, 1, 3) // seat 1 takes A and B
    state = flip(state, 1, 4, 5) // and C

    expect(state.status).toBe('finished')
    expect(state.result).toEqual({ kind: 'win', winner: 1, reason: 'completed' })
    expect(state.players[1]).toEqual({ moves: 3, pairs: 3 })
    expect(totalMoves(state)).toBe(4)
  })

  it('declares a draw when both players have the same pairs', () => {
    const fourPairs = [card(1, 0), card(1, 1), card(2, 0), card(2, 1), card(3, 0), card(4, 0), card(3, 1), card(4, 1)]
    let state = createVersusGame(fourPairs, 0)
    state = flip(state, 0, 0, 1, 2, 3) // seat 0 takes two pairs
    state = versusReducer(flip(state, 0, 4, 5), { type: 'resolve-mismatch' }) // then misses
    state = flip(state, 1, 4, 6, 5, 7) // seat 1 takes the last two

    expect(state.status).toBe('finished')
    expect(state.result).toEqual({ kind: 'draw' })
  })

  it('ignores flips once the game is finished', () => {
    const state = flip(createVersusGame([card(1, 0), card(1, 1)], 0), 0, 0, 1)

    expect(state.status).toBe('finished')
    expect(versusReducer(state, { type: 'flip', seat: 0, cardIndex: 0 })).toBe(state)
  })

  it('gives the win to the opponent on forfeit and covers an unfinished turn', () => {
    const midTurn = flip(createVersusGame(deck(), 0), 0, 0)
    const state = versusReducer(midTurn, { type: 'forfeit', seat: 0 })

    expect(state.status).toBe('finished')
    expect(state.result).toEqual({ kind: 'win', winner: 1, reason: 'forfeit' })
    expect(state.selected).toEqual([])
    expect(state.cards[0].isFaceUp).toBe(false)
  })

  it('lets the player who is not in turn forfeit, even during a mismatch', () => {
    const resolving = flip(createVersusGame(deck(), 0), 0, 0, 1)
    const state = versusReducer(resolving, { type: 'forfeit', seat: 1 })

    expect(state.result).toEqual({ kind: 'win', winner: 0, reason: 'forfeit' })
    expect(versusReducer(state, { type: 'resolve-mismatch' })).toBe(state)
  })

  it('ignores a forfeit after the game is finished', () => {
    const state = flip(createVersusGame([card(1, 0), card(1, 1)], 0), 0, 0, 1)

    expect(versusReducer(state, { type: 'forfeit', seat: 1 })).toBe(state)
  })
})

describe('toBoardView', () => {
  it('hides the pair of face-down cards and reveals face-up and matched ones', () => {
    let state = flip(createVersusGame(deck(), 0), 0, 0, 2) // A matched
    state = flip(state, 0, 1) // B face up

    expect(toBoardView(state)).toEqual([
      { state: 'matched', pairId: 1, by: 0 },
      { state: 'up', pairId: 2 },
      { state: 'matched', pairId: 1, by: 0 },
      { state: 'down' },
      { state: 'down' },
      { state: 'down' },
    ])
  })

  it('records who found each pair, across turns and seats', () => {
    let state = createVersusGame(deck(), 0)
    expect(state.matchedBy).toEqual([null, null, null, null, null, null])
    state = flip(state, 0, 0, 2) // seat 0 finds A and keeps the turn
    state = versusReducer(flip(state, 0, 1, 4), { type: 'resolve-mismatch' }) // seat 0 misses
    state = flip(state, 1, 4, 5) // seat 1 finds C
    expect(state.matchedBy).toEqual([0, null, 0, null, 1, 1])
    expect(toBoardView(state).filter(view => view.state === 'matched')).toEqual([
      { state: 'matched', pairId: 1, by: 0 },
      { state: 'matched', pairId: 1, by: 0 },
      { state: 'matched', pairId: 3, by: 1 },
      { state: 'matched', pairId: 3, by: 1 },
    ])
  })

  it('keeps the finder of earlier pairs after a forfeit', () => {
    const state = versusReducer(flip(createVersusGame(deck(), 0), 0, 0, 2), { type: 'forfeit', seat: 1 })
    expect(state.matchedBy[0]).toBe(0)
  })
})
