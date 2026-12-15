import { DIFFICULTIES, type Difficulty } from '@memory-game/game'
import type { ReactNode } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { HomeStrings } from '../../i18n/translations'
import { ScreenContainer } from '../../styles/screens'

interface HomeProps {
  strings: HomeStrings
  difficultyLabel: string
  difficulties: Record<Difficulty, string>
  difficulty: Difficulty
  /** The API answered `versus: true` (and `VITE_API_URL` is set). Solo never depends on it. */
  versusAvailable: boolean
  /** Move focus to the heading: true after a navigation, false on the first load. */
  focusHeading: boolean
  notice?: ReactNode
  onChangeDifficulty: (difficulty: Difficulty) => void
  onSolo: () => void
  onChallenge: () => void
}

const Home = ({ strings, difficultyLabel, difficulties, difficulty, versusAvailable, focusHeading, notice, onChangeDifficulty, onSolo, onChallenge }: HomeProps) => {
  const headingRef = useScreenFocus(true, focusHeading)
  return (
    <ScreenContainer aria-labelledby='home-heading'>
      <h2 id='home-heading' ref={headingRef} tabIndex={-1}>
        {strings.heading}
      </h2>
      <p role='status' className='banner' data-tone='success'>
        {notice}
      </p>
      <div className='difficulty-switch' role='group' aria-label={difficultyLabel}>
        {DIFFICULTIES.map(option => (
          <button key={option} type='button' aria-pressed={difficulty === option} onClick={() => onChangeDifficulty(option)}>
            {difficulties[option]}
          </button>
        ))}
      </div>
      <div className='mode-grid'>
        <article className='mode-card'>
          <h3>{strings.solo.title}</h3>
          <p>{strings.solo.description}</p>
          <button type='button' className='primary' onClick={onSolo}>
            {strings.solo.action}
          </button>
        </article>
        <article className='mode-card'>
          <h3>{strings.versus.title}</h3>
          <p>{strings.versus.description}</p>
          {versusAvailable ? (
            <button type='button' className='secondary' onClick={onChallenge}>
              {strings.versus.action}
            </button>
          ) : (
            <span className='badge'>{strings.comingSoon}</span>
          )}
        </article>
        <article className='mode-card'>
          <h3>{strings.rooms.title}</h3>
          <p>{strings.rooms.description}</p>
          <span className='badge'>{strings.comingSoon}</span>
        </article>
      </div>
    </ScreenContainer>
  )
}

export default Home
