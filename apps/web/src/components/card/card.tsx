import { memo } from 'react'
import type { GameCard } from '@memory-game/game'
import { images } from '../../utils/images'
import CardView from './CardView'

interface CardProps {
  card: GameCard
  disabled: boolean
  /** Presentation only: the card is one of the two face-up cards of a failed pair (computed by Board). */
  isMismatch: boolean
  hiddenLabel: string
  /** Includes the card's name, e.g. "Carta descubierta: Zorro". */
  revealedLabel: string
  onSelect: (cardId: string) => void
}

const Card = ({ card, disabled, isMismatch, hiddenLabel, revealedLabel, onSelect }: CardProps) => {
  const isFaceUp = card.isFaceUp || card.isMatched
  const state = card.isMatched ? 'matched' : isFaceUp && isMismatch ? 'mismatch' : isFaceUp ? 'revealed' : 'hidden'

  return (
    <CardView
      label={isFaceUp ? revealedLabel : hiddenLabel}
      state={state}
      disabled={disabled || card.isMatched}
      faceSrc={images[card.pairId]}
      onClick={() => onSelect(card.id)}
    />
  )
}

export default memo(Card)
