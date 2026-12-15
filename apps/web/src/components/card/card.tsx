import { memo } from 'react'
import type { GameCard } from '@memory-game/game'
import coverImage from '../../assets/cards/cover.webp'
import { CardContainer } from '../../styles/card'
import { images } from '../../utils/images'

interface CardProps {
  card: GameCard
  disabled: boolean
  hiddenLabel: string
  /** Includes the card's name, e.g. "Carta descubierta: Zorro". */
  revealedLabel: string
  onSelect: (cardId: string) => void
}

const Card = ({ card, disabled, hiddenLabel, revealedLabel, onSelect }: CardProps) => {
  const isFaceUp = card.isFaceUp || card.isMatched
  const isDisabled = disabled || card.isMatched
  const label = isFaceUp ? revealedLabel : hiddenLabel

  return (
    <CardContainer>
      <button
        aria-label={label}
        aria-pressed={isFaceUp}
        disabled={isDisabled}
        onClick={() => onSelect(card.id)}
        className='card-button'
      >
        {/* Both faces stay mounted so the rotation can animate in either direction. */}
        <span className='card-inner' data-face-up={isFaceUp}>
          <span className='card-face card-face--back'>
            <img className='card-image' src={coverImage} alt='' />
          </span>
          <span className='card-face card-face--front'>
            <img className='card-image' src={images[card.pairId]} alt='' />
          </span>
        </span>
      </button>
    </CardContainer>
  )
}

export default memo(Card)
