import { GameStatsContainer } from '../../styles/gameControls'
import { formatElapsed } from '../../utils/formatElapsed'

interface GameStatsProps {
  moves: number
  matchedPairs: number
  totalPairs: number
  elapsedSeconds: number
  bestMoves: number | null
  labels: {
    moves: string
    pairs: string
    time: string
    best: string
    noBest: string
  }
}

/** Not a live region: the ticking clock must never be announced. */
const GameStats = ({ moves, matchedPairs, totalPairs, elapsedSeconds, bestMoves, labels }: GameStatsProps) => {
  const stats = [
    [labels.moves, String(moves)],
    [labels.pairs, `${matchedPairs}/${totalPairs}`],
    [labels.time, formatElapsed(elapsedSeconds)],
    [labels.best, bestMoves === null ? labels.noBest : String(bestMoves)],
  ]

  return (
    <GameStatsContainer>
      {stats.map(([label, value]) => (
        <div className='stat' key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </GameStatsContainer>
  )
}

export default GameStats
