import type { CreateMatchResponse } from '@memory-game/game'
import { useRef, useState, type Ref } from 'react'
import type { ChallengeStrings } from '../../i18n/translations'

interface ShareChallengeProps {
  strings: ChallengeStrings
  difficultyName: string
  challenge: CreateMatchResponse
  headingRef: Ref<HTMLHeadingElement>
  socketAvailable: boolean
  cancelError: string | null
  onCancel: () => void
  onEnterRoom: () => void
}

type Copy = 'idle' | 'copied' | 'manual'

/** Share screen: the link comes from the API (`url`), never built here. */
const ShareChallenge = ({ strings, difficultyName, challenge, headingRef, socketAvailable, cancelError, onCancel, onEnterRoom }: ShareChallengeProps) => {
  const [copy, setCopy] = useState<Copy>('idle')
  const fieldRef = useRef<HTMLInputElement>(null)
  const { url } = challenge
  const text = `${strings.shareMessage} ${url}`
  const canShare = typeof navigator.share === 'function'

  const selectLink = () => {
    fieldRef.current?.focus()
    fieldRef.current?.select()
  }

  const copyLink = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard')
      await navigator.clipboard.writeText(url)
      setCopy('copied')
    } catch {
      // Without the Clipboard API the link is selected so the person can copy it by hand.
      selectLink()
      setCopy('manual')
    }
  }

  const shareLink = async () => {
    try {
      await navigator.share({ title: 'Memo Clash', text: strings.shareMessage, url })
    } catch {
      // Dismissing the native menu is not an error; the other options stay on screen.
    }
  }

  return (
    <section className='panel' aria-labelledby='share-heading'>
      <h2 id='share-heading' ref={headingRef} tabIndex={-1}>
        {strings.shareTitle}
      </h2>
      <p>{strings.shareHint(difficultyName)}</p>
      <label htmlFor='challenge-link'>{strings.linkLabel}</label>
      <input id='challenge-link' ref={fieldRef} className='link-field' readOnly value={url} onFocus={event => event.currentTarget.select()} />
      <p role='status' className='banner' data-tone={copy === 'copied' ? 'success' : 'danger'}>
        {copy === 'copied' ? strings.copied : copy === 'manual' ? strings.copyFailed : ''}
      </p>
      <div className='actions'>
        {canShare && (
          <button type='button' className='primary' onClick={() => void shareLink()}>
            {strings.share}
          </button>
        )}
        <a className='secondary' href={`https://wa.me/?text=${encodeURIComponent(text)}`} target='_blank' rel='noopener noreferrer'>
          {strings.whatsapp}
        </a>
        <a className='secondary' href={`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(strings.shareMessage)}`} target='_blank' rel='noopener noreferrer'>
          {strings.telegram}
        </a>
        <button type='button' className='secondary' onClick={() => void copyLink()}>
          {strings.copy}
        </button>
      </div>
      {cancelError && (
        <p role='alert' className='banner' data-tone='danger'>
          {cancelError}
        </p>
      )}
      <div className='actions'>
        {socketAvailable && (
          <button type='button' className='secondary' onClick={onEnterRoom}>
            {strings.enterRoom}
          </button>
        )}
        <button type='button' className='secondary' onClick={onCancel}>
          {strings.cancel}
        </button>
      </div>
    </section>
  )
}

export default ShareChallenge
