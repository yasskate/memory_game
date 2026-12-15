import { useEffect, useState } from 'react'
import Board from './components/board/board'
import BoardControllers from './components/board/boardControllers'
import GameStats from './components/board/GameStats'
import WinDialog from './components/winDialog/winDialog'
import useGame from './hooks/useGame'
import { translations, type Language } from './i18n/translations'
import { formatElapsed } from './utils/formatElapsed'
import { AppContainer } from './styles/app'
import { StatusLine } from './styles/gameControls'
import { colors } from './styles/tokens'

function App() {
  const {
    bestMoves,
    cards,
    changeDifficulty,
    difficulty,
    elapsedSeconds,
    isNewRecord,
    moves,
    restart,
    selectCard,
    status,
    turnFeedback,
  } = useGame()
  const [language, setLanguage] = useState<Language>('es')
  const [isWinDialogDismissed, setWinDialogDismissed] = useState(false)
  const strings = translations[language]
  const bestForDifficulty = bestMoves[difficulty]
  const matchedPairs = cards.filter(card => card.isMatched).length / 2
  // The dialog announces the result when the game is won, so the status line stays empty then.
  const statusMessage =
    turnFeedback === 'initial' ? strings.intro
    : turnFeedback === 'match' ? strings.matchMessage
    : turnFeedback === 'mismatch' ? strings.mismatchMessage
    : ''
  const statusTone = turnFeedback === 'match' ? 'success' : turnFeedback === 'mismatch' ? 'danger' : 'hint'

  useEffect(() => {
    document.documentElement.lang = language
    document.title = strings.documentTitle
    document.querySelector('meta[name="description"]')?.setAttribute('content', strings.description)
  }, [language, strings])

  // Each new game can show its own win dialog again.
  useEffect(() => {
    if (status !== 'won') setWinDialogDismissed(false)
  }, [status])

  return (
    <AppContainer lang={language}>
      <header className='app-header'>
        <div className='brand'>
          <svg className='brand-logo' viewBox='0 0 40 40' fill='none' aria-hidden='true' focusable='false'>
            <rect x='4' y='9' width='20' height='27' rx='4' stroke={colors.accent} strokeWidth='2.5' />
            <rect x='16' y='4' width='20' height='27' rx='4' fill={colors.bg} stroke={colors.text} strokeWidth='2.5' />
            <path d='M21.5 18l4.5 4.5 7-8' stroke={colors.success} strokeWidth='2.5' strokeLinecap='round' strokeLinejoin='round' />
          </svg>
          <h1>
            Memo <span>Clash</span>
          </h1>
        </div>
        <div className='language-switch' role='group' aria-label={strings.languageLabel}>
          {(['es', 'en'] as const).map(option => (
            <button
              key={option}
              type='button'
              lang={option}
              aria-label={option === 'es' ? 'Español' : 'English'}
              aria-pressed={language === option}
              onClick={() => setLanguage(option)}
            >
              {option.toUpperCase()}
            </button>
          ))}
        </div>
      </header>

      <BoardControllers
        difficulty={difficulty}
        labels={{
          newGame: strings.newGame,
          difficulty: strings.difficultyLabel,
          difficulties: strings.difficulties,
        }}
        onChangeDifficulty={changeDifficulty}
        onRestart={restart}
      />

      <GameStats
        moves={moves}
        matchedPairs={matchedPairs}
        totalPairs={cards.length / 2}
        elapsedSeconds={elapsedSeconds}
        bestMoves={bestForDifficulty}
        labels={{
          moves: strings.movesLabel,
          pairs: strings.pairsLabel,
          time: strings.timeLabel,
          best: strings.bestLabel,
          noBest: strings.noBest,
        }}
      />
      <StatusLine role='status' $tone={statusTone}>
        {statusMessage}
      </StatusLine>

      <Board
        cards={cards}
        difficulty={difficulty}
        label={strings.boardLabel}
        onSelectCard={selectCard}
        status={status}
        cardLabels={{ hidden: strings.hiddenCard, revealed: strings.revealedCard }}
        cardNames={strings.cardNames}
      />

      <WinDialog
        open={status === 'won' && !isWinDialogDismissed}
        title={strings.winTitle}
        message={strings.winMessage(moves)}
        difficulty={strings.winDifficulty(strings.difficulties[difficulty])}
        timeResult={strings.winTime(formatElapsed(elapsedSeconds))}
        bestResult={strings.bestResult(bestForDifficulty ?? moves)}
        newRecordLabel={isNewRecord ? strings.newRecord : null}
        playAgainLabel={strings.playAgain}
        viewBoardLabel={strings.viewBoard}
        onPlayAgain={restart}
        onClose={() => setWinDialogDismissed(true)}
      />
    </AppContainer>
  )
}

export default App
