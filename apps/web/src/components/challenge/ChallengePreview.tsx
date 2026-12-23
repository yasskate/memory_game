import type { Difficulty, MatchPreview } from '@memory-game/game'
import { useEffect, useState } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { Language, TranslationStrings } from '../../i18n/translations'
import type { UseIdentity } from '../../identity/useIdentity'
import { describeFailure, toFailure, type Failure } from '../../versus/failureMessage'
import type { MatchesApi } from '../../versus/matchesClient'
import type { VersusSocket } from '../../versus/socketClient'
import VersusRoom from '../versus/VersusRoom'
import IdentityGate from './IdentityGate'

interface ChallengePreviewProps {
  strings: TranslationStrings
  language: Language
  code: string
  /** `null` when the web has no API: the link cannot be opened here. */
  matches: MatchesApi | null
  socket: VersusSocket | null
  identity: UseIdentity
  checkAvailability?: (nickname: string) => Promise<boolean>
  onHome: () => void
  /** Goes to the create screen. */
  onCreateOwn: () => void
  onCreateChallenge: (difficulty: Difficulty) => void
}

type Load = { name: 'loading' } | { name: 'ready'; preview: MatchPreview } | { name: 'failed'; failure: Failure }

/** `/r/:code`: what the link is, whether it can still be accepted, and the way into the room. */
const ChallengePreview = ({ strings, language, code, matches, socket, identity, checkAvailability, onHome, onCreateOwn, onCreateChallenge }: ChallengePreviewProps) => {
  const errors = strings.challenge.errors
  const [load, setLoad] = useState<Load>(matches ? { name: 'loading' } : { name: 'failed', failure: { kind: 'unavailable' } })
  const [attempt, setAttempt] = useState(0)
  const [accepting, setAccepting] = useState(false)
  const headingRef = useScreenFocus(load.name)

  useEffect(() => {
    if (!matches) return
    const controller = new AbortController()
    setLoad({ name: 'loading' })
    matches.preview(code, controller.signal).then(
      preview => setLoad({ name: 'ready', preview }),
      error => {
        if (!controller.signal.aborted) setLoad({ name: 'failed', failure: toFailure(error) })
      },
    )
    return () => controller.abort()
    // Reloaded on a new code or an explicit retry, not when the language changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches, code, attempt])

  // A player the server says is seated here (creator, reserved guest, another device) never sees the preview: they go
  // straight back to their room, whatever its state (waiting, in progress, over). Without the hint the preview stays.
  const seated = load.name === 'ready' && load.preview.seated === true

  if (accepting || seated) {
    return (
      <IdentityGate strings={strings} language={language} identity={identity} checkAvailability={checkAvailability} onBack={seated ? onHome : () => setAccepting(false)} backLabel={seated ? strings.home.goHome : strings.challenge.backToChallenge}>
        {() => (
          <VersusRoom
            strings={strings}
            code={code}
            socket={socket}
            onLeave={onHome}
            // The reservation counts as an active match: free it before the create screen asks for a new one.
            releaseReservation={matches ? () => matches.release(code) : undefined}
            onCreateOwnChallenge={onCreateOwn}
            onCreateChallenge={onCreateChallenge}
          />
        )}
      </IdentityGate>
    )
  }

  const preview = load.name === 'ready' ? load.preview : null
  const failure = load.name === 'failed' ? describeFailure(errors, load.failure) : null
  // A seated player (creator, reserved guest, another device) must still be able to re-enter: the server authorizes the seat.
  // When the session lookup failed the identity gate offers the retry, so re-entry stays reachable.
  const canReturn = preview?.status === 'full' && (identity.identity !== null || identity.state.status === 'error')
  const unavailable = preview && preview.status !== 'available' ? errors[preview.status] : null

  return (
    <section className='panel' aria-labelledby='preview-heading'>
      <h2 id='preview-heading' ref={headingRef} tabIndex={-1}>
        {strings.home.versus.title}
      </h2>
      {load.name === 'loading' && <p role='status'>{strings.challenge.previewLoading}</p>}
      {failure && (
        <p role='alert' className='banner' data-tone='danger'>
          {failure.message}
        </p>
      )}
      {preview && (
        <>
          <p>{strings.challenge.previewFrom(preview.creatorNickname)}</p>
          <p>{strings.challenge.previewLevel(strings.difficulties[preview.difficulty])}</p>
          {unavailable && (
            <p role='status' className='banner' data-tone='danger'>
              {unavailable}
            </p>
          )}
        </>
      )}
      <div className='actions'>
        {preview?.status === 'available' && (
          <button type='button' className='primary' onClick={() => setAccepting(true)}>
            {strings.challenge.accept}
          </button>
        )}
        {canReturn && (
          <button type='button' className='primary' onClick={() => setAccepting(true)}>
            {strings.challenge.returnToRoom}
          </button>
        )}
        {failure && matches && (failure.reload || failure.retryable) && (
          <button type='button' className='primary' onClick={failure.reload ? () => window.location.reload() : () => setAttempt(n => n + 1)}>
            {failure.reload ? errors.reload : errors.retry}
          </button>
        )}
        <button type='button' className='secondary' onClick={onHome}>
          {strings.home.goHome}
        </button>
      </div>
    </section>
  )
}

export default ChallengePreview
