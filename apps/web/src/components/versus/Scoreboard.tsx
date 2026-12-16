import type { RoomView } from '@memory-game/game'
import type { VersusStrings } from '../../i18n/translations'
import { isActivePhase } from './roomLogic'

interface ScoreboardProps {
  room: RoomView
  t: VersusStrings
}

/** A panel per player. The player on turn is told by text ("En turno") as well as by the border color. */
const Scoreboard = ({ room, t }: ScoreboardProps) => {
  const showTurn = isActivePhase(room)
  return (
    <div className='scoreboard' role='group' aria-label={t.scoreboard}>
      {[...room.players]
        .sort(player => (player.seat === room.you ? -1 : 1))
        .map(player => {
          const isYou = player.seat === room.you
          const active = showTurn && room.turn === player.seat
          return (
            <div
              key={player.seat}
              className='score-panel'
              role='group'
              aria-label={isYou ? `${player.nickname} (${t.youSuffix})` : player.nickname}
              data-player={isYou ? 'you' : 'rival'}
              data-active={active}
            >
              <span className='initial' aria-hidden='true'>
                {[...player.nickname][0]?.toUpperCase()}
              </span>
              <span className='name'>{player.nickname}</span>
              <span className='turn'>{!player.connected ? t.offline : showTurn ? (active ? t.turnNow : t.turnWaiting) : ''}</span>
              <span className='figures'>
                <span>{t.pairs(player.pairs)}</span>
                <span>{t.moves(player.moves)}</span>
              </span>
            </div>
          )
        })}
    </div>
  )
}

export default Scoreboard
