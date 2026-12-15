import { memo } from 'react'
import Card from '../card/card'
import type { Difficulty, GameCard, GameStatus } from '@memory-game/game'
import { BoardContainer } from '../../styles/board'

interface BoardProps {
  cards: GameCard[]
  difficulty: Difficulty
  label: string
  onSelectCard: (cardId: string) => void
  status: GameStatus
  cardLabels: { hidden: string; revealed: (name: string) => string }
  cardNames: Record<number, string>
}

const Board = ({ cards, difficulty, label, onSelectCard, status, cardLabels, cardNames }: BoardProps) => {
  const isResolvingTurn = status === 'resolving'

  return (
    <BoardContainer aria-label={label}>
      <div className='deck-wrapper' data-difficulty={difficulty}>
        {cards.map(card => (
          <Card
            key={card.id}
            card={card}
            hiddenLabel={cardLabels.hidden}
            revealedLabel={cardLabels.revealed(cardNames[card.pairId] ?? '')}
            disabled={isResolvingTurn}
            isMismatch={isResolvingTurn && card.isFaceUp && !card.isMatched}
            onSelect={onSelectCard}
          />
        ))}
      </div>
    </BoardContainer>
  )
}

export default memo(Board)

