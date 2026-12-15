import type { ReactNode } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { Language, TranslationStrings } from '../../i18n/translations'
import type { Identity } from '../../identity/identityClient'
import type { UseIdentity } from '../../identity/useIdentity'
import { describeFailure } from '../../versus/failureMessage'
import NicknameForm from '../nicknameForm/NicknameForm'

interface IdentityGateProps {
  strings: TranslationStrings
  language: Language
  identity: UseIdentity
  checkAvailability?: (nickname: string) => Promise<boolean>
  /** The way out of the gate (nickname form, lookup failure, loading) and its label. */
  onBack: () => void
  backLabel: string
  /** Rendered once there is an identity; mounting it is what carries the original intent forward. */
  children: (identity: Identity) => ReactNode
}

/**
 * Asks for a nickname only when the player has no identity, right when a challenge is created or
 * accepted. When the identity appears the children mount, so the original intent continues on its own.
 */
const IdentityGate = ({ strings, language, identity, checkAvailability, onBack, backLabel, children }: IdentityGateProps) => {
  const { state } = identity
  const ref = useScreenFocus<HTMLDivElement>(state.status, state.status !== 'identified')

  if (identity.identity) return <>{children(identity.identity)}</>

  const waiting = state.status === 'error' && state.retry === 'waiting'
  let body: ReactNode
  if (state.status === 'error' && !waiting) {
    const { message, reload } = describeFailure(strings.challenge.errors, { kind: state.error.kind, client: state.error.client })
    body = (
      <section className='panel'>
        <p role='alert' className='banner' data-tone='danger'>
          {message}
        </p>
        <button type='button' className='primary' onClick={reload ? () => window.location.reload() : () => void identity.retry()}>
          {reload ? strings.challenge.errors.reload : strings.challenge.errors.retry}
        </button>
      </section>
    )
  } else if (identity.needsNickname || waiting) {
    body = (
      <NicknameForm
        strings={strings.nickname}
        language={language}
        mode='create'
        onSubmit={identity.createGuest}
        checkAvailability={checkAvailability}
        retrying={waiting}
      />
    )
  } else {
    body = (
      <p role='status' className='panel'>
        {strings.home.loading}
      </p>
    )
  }

  return (
    <div ref={ref} tabIndex={-1} className='identity-gate'>
      {body}
      <div className='actions'>
        <button type='button' className='secondary' onClick={onBack}>
          {backLabel}
        </button>
      </div>
    </div>
  )
}

export default IdentityGate
