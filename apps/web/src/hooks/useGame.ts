import { useCallback, useEffect, useReducer, useState } from 'react'
import {
  createDeck,
  createGameState,
  gameReducer,
  MISMATCH_DELAY_MS,
  PAIRS_BY_DIFFICULTY,
  type Difficulty,
  type GameAction,
  type GameState,
} from '@memory-game/game'
import { loadProgress, saveProgress } from '../utils/progressStorage'

/** How often the displayed time is refreshed; the value itself comes from performance.now() deltas. */
const CLOCK_REFRESH_MS = 250

/**
 * Presentation signal for the last accepted turn, kept outside `GameState`:
 * - `initial`: no valid flip yet in this game.
 * - `none`: a first flip of a pair is face up (clears the previous result so equal results can be announced twice), or the game is won.
 * - `match` / `mismatch`: result of the last valid second flip, kept until the next valid flip or a new game.
 */
export type TurnFeedback = 'initial' | 'match' | 'mismatch' | 'none'

interface HookState {
  game: GameState
  turnFeedback: TurnFeedback
  /** performance.now() of the first valid flip, or null before it. */
  startedAt: number | null
  /** performance.now() of the winning flip, or null while the game is running. */
  finishedAt: number | null
}

type HookAction = GameAction | { type: 'select-card'; cardId: string; now: number }

const hookReducer = (state: HookState, action: HookAction): HookState => {
  const game = gameReducer(state.game, action)

  if (action.type === 'new-game') {
    return { game, turnFeedback: 'initial', startedAt: null, finishedAt: null }
  }

  // The game reducer returns the same state for ignored actions (invalid id, face-up card, resolving).
  if (game === state.game) return state

  if (action.type === 'resolve-mismatch') return { ...state, game }

  const now = (action as { now: number }).now
  const isSecondFlip = game.moves > state.game.moves
  const turnFeedback: TurnFeedback = !isSecondFlip || game.status === 'won' ? 'none' : game.status === 'resolving' ? 'mismatch' : 'match'

  return {
    game,
    turnFeedback,
    startedAt: state.startedAt ?? now,
    finishedAt: game.status === 'won' ? now : null,
  }
}

const useGame = () => {
  const [state, dispatch] = useReducer(hookReducer, undefined, () => ({
    game: createGameState(loadProgress()),
    turnFeedback: 'initial' as TurnFeedback,
    startedAt: null,
    finishedAt: null,
  }))
  const { game, startedAt, finishedAt, turnFeedback } = state
  const [tickNow, setTickNow] = useState(0)

  useEffect(() => {
    if (game.status !== 'resolving') return

    const timeoutId = window.setTimeout(() => {
      dispatch({ type: 'resolve-mismatch' })
    }, MISMATCH_DELAY_MS)

    return () => window.clearTimeout(timeoutId)
  }, [game.status])

  // The interval and the visibility listener only refresh what is displayed; time comes from performance.now().
  const isClockRunning = startedAt !== null && finishedAt === null
  useEffect(() => {
    if (!isClockRunning) return

    const refresh = () => setTickNow(performance.now())
    refresh()
    const intervalId = window.setInterval(refresh, CLOCK_REFRESH_MS)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [isClockRunning, startedAt])

  const { difficulty, bestMoves } = game

  useEffect(() => {
    saveProgress({ difficulty, bestMoves })
  }, [difficulty, bestMoves])

  const startNewGame = useCallback((nextDifficulty: Difficulty) => {
    dispatch({
      type: 'new-game',
      difficulty: nextDifficulty,
      cards: createDeck(PAIRS_BY_DIFFICULTY[nextDifficulty]),
    })
  }, [])

  const selectCard = useCallback((cardId: string) => {
    dispatch({ type: 'select-card', cardId, now: performance.now() })
  }, [])

  const restart = useCallback(() => startNewGame(difficulty), [difficulty, startNewGame])

  const changeDifficulty = useCallback(
    (nextDifficulty: Difficulty) => {
      if (nextDifficulty !== difficulty) startNewGame(nextDifficulty)
    },
    [difficulty, startNewGame],
  )

  const elapsedMs = startedAt === null ? 0 : (finishedAt ?? tickNow) - startedAt
  const elapsedSeconds = Math.max(0, Math.floor(elapsedMs / 1000))

  return { ...game, elapsedSeconds, turnFeedback, changeDifficulty, restart, selectCard }
}

export default useGame
