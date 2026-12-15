import type { CreateMatchResponse, Difficulty } from '@memory-game/game'
import { useEffect, useState } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { TranslationStrings } from '../../i18n/translations'
import { describeFailure, type FailureMessage } from '../../versus/failureMessage'
import type { MatchesApi } from '../../versus/matchesClient'
import type { VersusSocket } from '../../versus/socketClient'
import RoomPlaceholder from '../versus/RoomPlaceholder'
import ShareChallenge from './ShareChallenge'

interface CreateChallengeProps {
  strings: TranslationStrings
  difficulty: Difficulty
  matches: MatchesApi
  socket: VersusSocket | null
  /** The challenge was cancelled or the player gave up: back to the home. */
  onExit: (cancelled: boolean) => void
  /** The session is gone: look it up again, which brings the nickname form back. */
  onSessionLost: () => void
}

type Phase = { name: 'creating' } | { name: 'failed'; failure: FailureMessage; sessionLost: boolean } | { name: 'created'; challenge: CreateMatchResponse } | { name: 'room'; code: string }

/**
 * Creates the challenge as soon as it mounts, which only happens once there is an identity
 * (`IdentityGate`): that is how the intent survives the nickname form.
 */
const CreateChallenge = ({ strings, difficulty, matches, socket, onExit, onSessionLost }: CreateChallengeProps) => {
  const [phase, setPhase] = useState<Phase>({ name: 'creating' })
  const [attempt, setAttempt] = useState(0)
  const headingRef = useScreenFocus(phase.name)
  const errors = strings.challenge.errors
  const [cancelError, setCancelError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setPhase({ name: 'creating' })
    matches
      .create(difficulty, controller.signal)
      .then(challenge => setPhase({ name: 'created', challenge }))
      .catch((error: { kind?: string; limit?: { kind: string; max: number }; client?: 'old' | 'new' }) => {
        if (controller.signal.aborted) return
        setPhase({
          name: 'failed',
          failure: describeFailure(errors, { kind: error.kind ?? 'server', limit: error.limit, client: error.client }),
          sessionLost: error.kind === 'unauthorized',
        })
      })
    return () => controller.abort()
    // The challenge is created once per attempt; strings/difficulty changes must not create another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches, attempt])

  if (phase.name === 'room') return <RoomPlaceholder strings={strings.challenge} code={phase.code} socket={socket} onLeave={() => onExit(false)} />

  if (phase.name === 'created') {
    return (
      <ShareChallenge
        strings={strings.challenge}
        difficultyName={strings.difficulties[difficulty]}
        challenge={phase.challenge}
        headingRef={headingRef}
        socketAvailable={socket !== null}
        cancelError={cancelError}
        onCancel={() => {
          setCancelError(null)
          matches.cancel(phase.challenge.code).then(
            () => onExit(true),
            (error: { kind?: string; limit?: { kind: string; max: number }; client?: 'old' | 'new' }) =>
              setCancelError(describeFailure(errors, { kind: error.kind ?? 'server', limit: error.limit, client: error.client }).message),
          )
        }}
        onEnterRoom={() => setPhase({ name: 'room', code: phase.challenge.code })}
      />
    )
  }

  return (
    <section className='panel' aria-labelledby='create-heading'>
      <h2 id='create-heading' ref={headingRef} tabIndex={-1}>
        {strings.home.versus.title}
      </h2>
      {phase.name === 'creating' ? (
        <p role='status'>{strings.challenge.creating}</p>
      ) : (
        <>
          <p role='alert' className='banner' data-tone='danger'>
            {phase.failure.message}
          </p>
          <div className='actions'>
            <button type='button' className='primary' onClick={phase.failure.reload ? () => window.location.reload() : phase.sessionLost ? onSessionLost : () => setAttempt(n => n + 1)}>
              {phase.failure.reload ? errors.reload : errors.retry}
            </button>
            <button type='button' className='secondary' onClick={() => onExit(false)}>
              {strings.home.backHome}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

export default CreateChallenge
