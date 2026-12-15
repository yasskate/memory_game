import type { Difficulty } from '@memory-game/game'
import { useEffect, useRef, useState } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { TranslationStrings } from '../../i18n/translations'
import type { SharedChallenge } from '../../routing/route'
import { describeFailure, toFailure, type Failure } from '../../versus/failureMessage'
import type { MatchesApi } from '../../versus/matchesClient'

interface CreateChallengeProps {
  strings: TranslationStrings
  difficulty: Difficulty
  matches: MatchesApi
  onCreated: (challenge: SharedChallenge) => void
  onExit: () => void
  /** The session is gone: look it up again, which brings the nickname form back. */
  onSessionLost: () => void
}

type Phase = { name: 'idle' } | { name: 'creating' } | { name: 'failed'; failure: Failure }

/**
 * The challenge is created only when the player presses the button, never on mount: a reload, back or
 * forward must not create another one. A failure is never retried by itself; the player retries by hand.
 * The failure is kept as data and translated at render.
 */
const CreateChallenge = ({ strings, difficulty, matches, onCreated, onExit, onSessionLost }: CreateChallengeProps) => {
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const headingRef = useScreenFocus()
  const mountedRef = useRef(true)
  const errors = strings.challenge.errors

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const create = () => {
    if (phase.name === 'creating') return
    setPhase({ name: 'creating' })
    // The request is never aborted: leaving mid-flight would discard a challenge the server may create.
    // The screen blocks leaving while it runs; browser back during the request is an accepted residual
    // risk (the challenge then simply expires on its own after 24 hours). A late answer after the
    // screen is gone changes nothing.
    matches.create(difficulty).then(
      challenge => {
        if (mountedRef.current) onCreated({ ...challenge, difficulty })
      },
      error => {
        if (mountedRef.current) setPhase({ name: 'failed', failure: toFailure(error) })
      },
    )
  }

  const failure = phase.name === 'failed' ? phase.failure : null
  const described = failure ? describeFailure(errors, failure) : null
  // A lost response may still have created the challenge: say so instead of a plain "no connection".
  const message = failure?.kind === 'network' ? errors.createUncertain : described?.message

  return (
    <section className='panel' aria-labelledby='create-heading'>
      <h2 id='create-heading' ref={headingRef} tabIndex={-1}>
        {strings.home.versus.title}
      </h2>
      <p>{strings.challenge.createIntro(strings.difficulties[difficulty])}</p>
      {phase.name === 'creating' && <p role='status'>{strings.challenge.creating}</p>}
      {message && (
        <p role='alert' className='banner' data-tone='danger'>
          {message}
        </p>
      )}
      <div className='actions'>
        {described?.reload ? (
          <button type='button' className='primary' onClick={() => window.location.reload()}>
            {errors.reload}
          </button>
        ) : (
          <button type='button' className='primary' disabled={phase.name === 'creating'} onClick={failure?.kind === 'unauthorized' ? onSessionLost : create}>
            {failure ? errors.retry : strings.challenge.create}
          </button>
        )}
        <button type='button' className='secondary' disabled={phase.name === 'creating'} onClick={onExit}>
          {strings.home.backHome}
        </button>
      </div>
    </section>
  )
}

export default CreateChallenge
