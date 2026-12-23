import type { RoomView } from '@memory-game/game'
import { useLayoutEffect, useRef, type Ref } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { BoardArea } from '../../styles/roomDialogs'
import Scoreboard from './Scoreboard'
import { nicknameOf } from './roomLogic'
import VersusBoard from './VersusBoard'

interface RoomBoardAreaProps {
  room: RoomView
  t: VersusStrings
  cardNames: Record<number, string>
  canFlip: boolean
  boardRef: Ref<HTMLElement>
  onFlip: (cardIndex: number) => void
  /** The own connection is down: a veil covers the board. */
  reconnecting: boolean
  /** The inactivity warning, with the seconds left to the forfeit. */
  inactivity: { text: string; seconds: number } | null
  /** "Rematch! X starts", for the first seconds of a rematch's successor. */
  intro: string | null
}

/**
 * Scoreboard, turn indicator, inactivity warning, rematch intro and the board with its reconnection veil. The
 * warning is sticky at the top of the area, and nothing here is modal or moves the focus.
 */
const RoomBoardArea = ({ room, t, cardNames, canFlip, boardRef, onFlip, reconnecting, inactivity, intro }: RoomBoardAreaProps) => {
  const playing = room.phase === 'playing' || room.phase === 'resolving'
  const mine = room.turn === room.you
  const areaRef = useRef<HTMLDivElement>(null)
  const bannerRef = useRef<HTMLDivElement>(null)
  const warning = inactivity !== null

  // The sticky banner can wrap on a narrow screen: its height is a variable so focused cards scroll clear of it.
  useLayoutEffect(() => {
    const area = areaRef.current
    const banner = bannerRef.current
    if (!area || !banner) return
    const update = () => area.style.setProperty('--inactivity-height', `${banner.getBoundingClientRect().height}px`)
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(banner)
    return () => {
      observer?.disconnect()
      area.style.removeProperty('--inactivity-height')
    }
  }, [warning])

  return (
    <BoardArea ref={areaRef} data-board-area data-dimmed={playing && !mine}>
      <Scoreboard room={room} t={t} />
      {inactivity && (
        <div className='inactivity' data-inactivity ref={bannerRef}>
          <span>{inactivity.text}</span>
          <span className='countdown' data-countdown aria-hidden='true'>
            {t.seconds(inactivity.seconds)}
          </span>
        </div>
      )}
      {playing && (
        <p className='turn-pill' data-turn-pill>
          <span className='dot' data-player={mine ? 'you' : 'rival'} aria-hidden='true' />
          {mine ? t.yourTurn : t.turnOf(nicknameOf(room, room.turn))}
        </p>
      )}
      {intro && (
        <p className='intro-pill' data-rematch-intro>
          {intro}
        </p>
      )}
      <div className='board-wrap'>
        <VersusBoard room={room} difficulty={room.difficulty} t={t} cardNames={cardNames} canFlip={canFlip} boardRef={boardRef} onFlip={onFlip} />
        {reconnecting && (
          <div className='veil' role='status'>
            <span>{t.reconnecting}</span>
            <span className='dots' aria-hidden='true'>
              <span />
              <span />
              <span />
            </span>
          </div>
        )}
      </div>
    </BoardArea>
  )
}

export default RoomBoardArea
