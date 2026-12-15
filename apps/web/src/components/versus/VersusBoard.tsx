import type { Difficulty, RoomView } from '@memory-game/game'
import { memo, type Ref } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { BoardContainer } from '../../styles/board'
import { images } from '../../utils/images'
import CardView from '../card/CardView'
import { nicknameOf } from './roomLogic'

interface VersusBoardProps {
  room: RoomView
  difficulty: Difficulty
  t: VersusStrings
  cardNames: Record<number, string>
  /** Seat of whoever found each matched card, by index. */
  owners: ReadonlyMap<number, number>
  /** It is my turn, the connection is up and no flip is in flight. */
  canFlip: boolean
  boardRef: Ref<HTMLElement>
  onFlip: (cardIndex: number) => void
}

/**
 * Renders `BoardCardView` as the server sent it. A face-down card has no `pairId` here, so there is nothing
 * to look up or leak: only revealed and matched cards get a name and an image.
 */
const VersusBoard = ({ room, difficulty, t, cardNames, owners, canFlip, boardRef, onFlip }: VersusBoardProps) => (
  <BoardContainer ref={boardRef} tabIndex={-1} aria-label={t.boardLabel}>
    <div className='deck-wrapper' data-difficulty={difficulty}>
      {room.board.map((card, index) => {
        const position = index + 1
        if (card.state === 'down') {
          return <CardView key={index} label={t.hiddenCard(position)} state='hidden' ariaDisabled={!canFlip} onClick={() => canFlip && onFlip(index)} />
        }
        const name = cardNames[card.pairId] ?? ''
        const seat = card.state === 'matched' ? owners.get(index) : undefined
        const finder = seat === undefined ? null : nicknameOf(room, seat)
        return (
          <CardView
            key={index}
            label={card.state === 'matched' ? t.matchedCard(position, name, finder) : t.revealedCard(position, name)}
            state={card.state === 'matched' ? 'matched' : room.phase === 'resolving' ? 'mismatch' : 'revealed'}
            ariaDisabled
            faceSrc={images[card.pairId]}
            owner={seat === undefined ? undefined : { side: seat === room.you ? 'you' : 'rival', initial: [...(finder ?? '')][0]?.toUpperCase() ?? '' }}
            onClick={() => {}}
          />
        )
      })}
    </div>
  </BoardContainer>
)

export default memo(VersusBoard)
