import { DIFFICULTIES, type Difficulty } from '@memory-game/game'
import { BoardControllersContainer } from '../../styles/gameControls'

interface BoardControllersProps {
  difficulty: Difficulty
  labels: {
    newGame: string
    difficulty: string
    difficulties: Record<Difficulty, string>
  }
  onChangeDifficulty: (difficulty: Difficulty) => void
  onRestart: () => void
}

const BoardControllers = ({ difficulty, labels, onChangeDifficulty, onRestart }: BoardControllersProps) => {
  return (
    <BoardControllersContainer>
      <div className='difficulty-switch' role='group' aria-label={labels.difficulty}>
        {DIFFICULTIES.map(option => (
          <button
            key={option}
            type='button'
            aria-pressed={difficulty === option}
            onClick={() => onChangeDifficulty(option)}
          >
            {labels.difficulties[option]}
          </button>
        ))}
      </div>
      <button type='button' className='reset-board-button' onClick={onRestart}>
        {labels.newGame}
      </button>
    </BoardControllersContainer>
  )
}

export default BoardControllers
