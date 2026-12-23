import { useEffect, useState } from 'react'
import Board from './components/board/board'
import BoardControllers from './components/board/boardControllers'
import GameStats from './components/board/GameStats'
import ChallengePreview from './components/challenge/ChallengePreview'
import CreateChallenge from './components/challenge/CreateChallenge'
import ShareScreen from './components/challenge/ShareScreen'
import IdentityGate from './components/challenge/IdentityGate'
import Home from './components/home/Home'
import NicknameForm from './components/nicknameForm/NicknameForm'
import WinDialog from './components/winDialog/winDialog'
import useGame from './hooks/useGame'
import { useScreenFocus } from './hooks/useScreenFocus'
import { useIdentity, type UseIdentity } from './identity/useIdentity'
import { useRoute, type Route } from './routing/route'
import { setNormalTitle } from './utils/documentTitle'
import { createServices, type AppServices } from './services'
import { translations, type Language, type TranslationStrings } from './i18n/translations'
import { formatElapsed } from './utils/formatElapsed'
import { AppContainer } from './styles/app'
import { ScreenContainer } from './styles/screens'
import { StatusLine } from './styles/gameControls'
import { colors } from './styles/tokens'

interface AppProps {
  /** Injected by tests; the app builds its own from `VITE_API_URL`. */
  services?: AppServices
}

interface NicknameScreenProps {
  strings: TranslationStrings
  language: Language
  identity: UseIdentity
  onSaved: () => void
}

/** Edit mode of the nickname form, reached from the header chip. */
function NicknameScreen({ strings, language, identity, onSaved }: NicknameScreenProps) {
  const ref = useScreenFocus<HTMLDivElement>()
  return (
    <div ref={ref} tabIndex={-1} className='nickname-screen'>
      <NicknameForm
        strings={strings.nickname}
        language={language}
        mode='edit'
        initialNickname={identity.identity?.nickname}
        onSubmit={identity.updateNickname}
      />
      <button type='button' className='back-home' onClick={onSaved}>
        {strings.home.backHome}
      </button>
    </div>
  )
}

function App({ services: injected }: AppProps) {
  const [services] = useState(() => injected ?? createServices())
  const { identityApi, matchesApi, socket } = services
  const identity = useIdentity(identityApi)
  const { route, navigate, replace, navigated } = useRoute()
  const [versusAvailable, setVersusAvailable] = useState(false)
  const [creating, setCreating] = useState(false)
  const [notice, setNotice] = useState<'cancelled' | null>(null)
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

  const checkAvailability = identityApi ? (nickname: string) => identityApi.checkAvailability(nickname) : undefined

  const soloHeadingRef = useScreenFocus(route.name === 'solo', navigated)

  const go = (next: Route) => {
    navigate(next)
  }
  const goHome = (next: 'cancelled' | null = null) => {
    setNotice(next)
    go({ name: 'home' })
  }

  // The session is looked up once when there is an API; nothing is created until a challenge asks for it.
  const { start } = identity
  useEffect(() => {
    if (identityApi) void start()
  }, [identityApi, start])

  // The web asks the API whether versus is open; solo never waits for or depends on the answer.
  useEffect(() => {
    if (!matchesApi) return
    const controller = new AbortController()
    matchesApi.getFeatures(controller.signal).then(
      features => setVersusAvailable(features.versus),
      () => setVersusAvailable(false),
    )
    return () => controller.abort()
  }, [matchesApi])

  useEffect(() => {
    document.documentElement.lang = language
    setNormalTitle(strings.documentTitle)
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
        <div className='header-actions'>
          {identity.identity && (
            <button type='button' className='nickname-chip' disabled={creating} aria-label={strings.home.nicknameChip(identity.identity.nickname)} onClick={() => go({ name: 'nickname' })}>
              <span className='initial' aria-hidden='true'>
                {[...identity.identity.nickname][0]?.toUpperCase()}
              </span>
              <span className='name' aria-hidden='true'>
                {identity.identity.nickname}
              </span>
            </button>
          )}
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
        </div>
      </header>

      {route.name === 'home' && (
        <Home
          strings={strings.home}
          difficultyLabel={strings.difficultyLabel}
          difficulties={strings.difficulties}
          difficulty={difficulty}
          versusAvailable={versusAvailable && matchesApi !== null}
          focusHeading={navigated}
          notice={notice === 'cancelled' ? strings.challenge.cancelled : null}
          onChangeDifficulty={changeDifficulty}
          onSolo={() => go({ name: 'solo' })}
          onChallenge={() => go({ name: 'create' })}
        />
      )}

      {route.name === 'nickname' && (
        <ScreenContainer as='div'>
          <NicknameScreen strings={strings} language={language} identity={identity} onSaved={() => goHome()} />
        </ScreenContainer>
      )}

      {route.name === 'create' && (
        <ScreenContainer as='div'>
          {matchesApi ? (
            <IdentityGate strings={strings} language={language} identity={identity} checkAvailability={checkAvailability} onBack={() => goHome()} backLabel={strings.home.backHome}>
              {() => (
                <CreateChallenge
                  strings={strings}
                  difficulty={route.difficulty ?? difficulty}
                  matches={matchesApi}
                  onCreated={challenge => replace({ name: 'share', challenge })}
                  onExit={() => goHome()}
                  onBusyChange={setCreating}
                  onSessionLost={() => void identity.start()}
                />
              )}
            </IdentityGate>
          ) : null}
        </ScreenContainer>
      )}

      {route.name === 'share' && (
        <ScreenContainer as='div'>
          {matchesApi ? (
            <ShareScreen strings={strings} challenge={route.challenge} matches={matchesApi} socket={socket} onExit={cancelled => goHome(cancelled ? 'cancelled' : null)} onCreateChallenge={next => go({ name: 'create', difficulty: next })} />
          ) : null}
        </ScreenContainer>
      )}

      {route.name === 'challenge' && (
        <ScreenContainer as='div'>
          {/* Keyed by the link: a seat hint (and the room it opened) never survives a move to another code. */}
          <ChallengePreview
            key={route.code}
            strings={strings}
            language={language}
            code={route.code}
            matches={matchesApi}
            socket={socket}
            identity={identity}
            checkAvailability={checkAvailability}
            onHome={() => goHome()}
            onCreateOwn={() => go({ name: 'create' })}
            onCreateChallenge={next => go({ name: 'create', difficulty: next })}
          />
        </ScreenContainer>
      )}

      {route.name === 'solo' && (
        <>
          <div className='solo-nav'>
            <h2 ref={soloHeadingRef} tabIndex={-1}>
              {strings.home.solo.title}
            </h2>
            <button type='button' className='back-home' onClick={() => goHome()}>
              {strings.home.backHome}
            </button>
          </div>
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
        </>
      )}
    </AppContainer>
  )
}

export default App
