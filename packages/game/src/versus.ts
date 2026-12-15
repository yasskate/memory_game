import type { GameCard } from './types'

/** A player's position in a two-player game. Seat 0 created the match. */
export type Seat = 0 | 1

export interface PlayerScore {
  /** Turns played: a move is counted when the second card of a turn is flipped. */
  moves: number
  pairs: number
}

export type VersusStatus = 'playing' | 'resolving' | 'finished'

export type VersusResult =
  | { kind: 'win'; winner: Seat; reason: 'completed' | 'forfeit' }
  | { kind: 'draw' }

export interface VersusState {
  cards: GameCard[]
  /** Per deck index, the seat that found the pair; `null` while the card is not matched. */
  matchedBy: (Seat | null)[]
  /** Deck indices flipped during the current turn. */
  selected: number[]
  players: [PlayerScore, PlayerScore]
  turn: Seat
  status: VersusStatus
  result: VersusResult | null
}

export type VersusAction =
  // Ignored unless it is `seat`'s turn and the card can be flipped.
  | { type: 'flip'; seat: Seat; cardIndex: number }
  // Covers a mismatched pair again and passes the turn.
  | { type: 'resolve-mismatch' }
  | { type: 'forfeit'; seat: Seat }

export const otherSeat = (seat: Seat): Seat => (seat === 0 ? 1 : 0)

/** The deck and the first turn come from the caller, so the reducer never calls `Math.random`. */
export const createVersusGame = (cards: GameCard[], firstTurn: Seat): VersusState => ({
  cards: cards.map(card => ({ ...card, isFaceUp: false, isMatched: false })),
  matchedBy: cards.map(() => null),
  selected: [],
  players: [
    { moves: 0, pairs: 0 },
    { moves: 0, pairs: 0 },
  ],
  turn: firstTurn,
  status: 'playing',
  result: null,
})

export const totalMoves = (state: VersusState): number => state.players[0].moves + state.players[1].moves

const updatePlayer = (
  players: VersusState['players'],
  seat: Seat,
  update: (score: PlayerScore) => PlayerScore,
): VersusState['players'] => (seat === 0 ? [update(players[0]), players[1]] : [players[0], update(players[1])])

const decideResult = ([first, second]: VersusState['players']): VersusResult => {
  if (first.pairs === second.pairs) return { kind: 'draw' }
  return { kind: 'win', winner: first.pairs > second.pairs ? 0 : 1, reason: 'completed' }
}

const flip = (state: VersusState, seat: Seat, cardIndex: number): VersusState => {
  if (state.status !== 'playing' || seat !== state.turn) return state
  // The index comes from the network, so anything but a valid position is ignored.
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= state.cards.length) return state

  const card = state.cards[cardIndex]
  if (card.isFaceUp || card.isMatched) return state

  const selected = [...state.selected, cardIndex]
  const cards = state.cards.map((current, index) => (index === cardIndex ? { ...current, isFaceUp: true } : current))

  if (selected.length < 2) return { ...state, cards, selected }

  const [firstIndex, secondIndex] = selected
  const players = updatePlayer(state.players, seat, score => ({ ...score, moves: score.moves + 1 }))

  if (cards[firstIndex].pairId !== cards[secondIndex].pairId) {
    return { ...state, cards, selected, players, status: 'resolving' }
  }

  const matchedCards = cards.map((current, index) => (selected.includes(index) ? { ...current, isMatched: true } : current))
  const scoredPlayers = updatePlayer(players, seat, score => ({ ...score, pairs: score.pairs + 1 }))
  const matchedBy = state.matchedBy.map((finder, index) => (selected.includes(index) ? seat : finder))

  // A match keeps the turn with the same player.
  if (!matchedCards.every(current => current.isMatched)) {
    return { ...state, cards: matchedCards, matchedBy, selected: [], players: scoredPlayers }
  }

  return {
    ...state,
    cards: matchedCards,
    matchedBy,
    selected: [],
    players: scoredPlayers,
    status: 'finished',
    result: decideResult(scoredPlayers),
  }
}

export const versusReducer = (state: VersusState, action: VersusAction): VersusState => {
  switch (action.type) {
    case 'flip':
      return flip(state, action.seat, action.cardIndex)

    case 'resolve-mismatch':
      if (state.status !== 'resolving') return state

      return {
        ...state,
        cards: state.cards.map((card, index) => (state.selected.includes(index) ? { ...card, isFaceUp: false } : card)),
        selected: [],
        status: 'playing',
        turn: otherSeat(state.turn),
      }

    case 'forfeit':
      if (state.status === 'finished') return state

      return {
        ...state,
        cards: state.cards.map((card, index) => (state.selected.includes(index) && !card.isMatched ? { ...card, isFaceUp: false } : card)),
        selected: [],
        status: 'finished',
        result: { kind: 'win', winner: otherSeat(action.seat), reason: 'forfeit' },
      }
  }
}

/**
 * What a player may see of a card. A face-down card carries no `pairId`, so the
 * board sent to clients never reveals where the pairs are.
 */
export type BoardCardView =
  | { state: 'down'; pairId?: never }
  | { state: 'up'; pairId: number }
  /** `by` is the seat that found the pair, so a client that missed updates still colors it right. */
  | { state: 'matched'; pairId: number; by: Seat }

export const toBoardView = ({ cards, matchedBy }: Pick<VersusState, 'cards' | 'matchedBy'>): BoardCardView[] =>
  cards.map((card, index) => {
    if (card.isMatched) return { state: 'matched', pairId: card.pairId, by: matchedBy[index] ?? 0 }
    if (card.isFaceUp) return { state: 'up', pairId: card.pairId }
    return { state: 'down' }
  })
