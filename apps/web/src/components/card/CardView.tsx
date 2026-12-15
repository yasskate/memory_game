import { memo } from 'react'
import coverImage from '../../assets/cards/cover.webp'
import { CardContainer } from '../../styles/card'

export type CardVisualState = 'hidden' | 'revealed' | 'matched' | 'mismatch'

interface CardViewProps {
  /** Accessible name; the caller decides what a hidden or revealed card says. */
  label: string
  state: CardVisualState
  /** Real `disabled`: solo play, where a card that cannot be used leaves the tab order. */
  disabled?: boolean
  /** Not actionable but still focusable and announced (1 vs 1, when it is not my turn). */
  ariaDisabled?: boolean
  /** Image of the front face. Left out for a card whose face the player must not know. */
  faceSrc?: string
  /** 1 vs 1: who found a matched pair. The ring takes that player's color and the badge repeats it with a letter. */
  owner?: { side: 'you' | 'rival'; initial: string }
  onClick: () => void
}

/** The look of one card (flip, hover, focus, matched ring, mismatch), shared by solo and 1 vs 1. */
const CardView = ({ label, state, disabled, ariaDisabled, faceSrc, owner, onClick }: CardViewProps) => {
  const isFaceUp = state !== 'hidden'

  return (
    <CardContainer>
      <button
        aria-label={label}
        aria-pressed={isFaceUp}
        aria-disabled={ariaDisabled || undefined}
        disabled={disabled}
        data-state={state}
        data-owner={owner?.side}
        onClick={onClick}
        className='card-button'
      >
        {/* Both faces stay mounted so the rotation can animate in either direction. */}
        <span className='card-inner' data-face-up={isFaceUp}>
          <span className='card-face card-face--back'>
            <img className='card-image' src={coverImage} alt='' />
          </span>
          <span className='card-face card-face--front'>{faceSrc && <img className='card-image' src={faceSrc} alt='' />}</span>
        </span>
        {owner && (
          <span className='owner-badge' aria-hidden='true'>
            {owner.initial}
          </span>
        )}
      </button>
    </CardContainer>
  )
}

export default memo(CardView)
