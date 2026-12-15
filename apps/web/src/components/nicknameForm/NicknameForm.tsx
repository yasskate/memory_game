import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { validateNickname } from '@memory-game/game'
import { generateSuggestion } from '../../i18n/nicknameSuggestion'
import type { Language, NicknameStrings } from '../../i18n/translations'
import type { IdentityError } from '../../identity/identityClient'
import type { IdentityResult } from '../../identity/useIdentity'
import { NicknameFormContainer } from '../../styles/nicknameForm'

interface NicknameFormProps {
  strings: NicknameStrings
  language: Language
  mode: 'create' | 'edit'
  /** Current nickname, used as the starting value in edit mode. */
  initialNickname?: string
  onSubmit: (nickname: string) => Promise<IdentityResult>
  /** Advisory check; the write stays the authoritative one, so a failure never blocks submitting. */
  checkAvailability?: (nickname: string) => Promise<boolean>
  random?: () => number
  onReload?: () => void
  /** The identity hook is waiting for a newer server (`retry: 'waiting'`); shows the "updating" message while submitting. */
  retrying?: boolean
}

/** Suggestions checked (the first one plus regenerations) before keeping one that looks taken. */
export const MAX_SUGGESTION_CHECKS = 5

type Availability = 'idle' | 'checking' | 'available' | 'taken' | 'unknown'

const reloadPage = () => window.location.reload()

function failureMessage(strings: NicknameStrings, error: IdentityError): string {
  switch (error.kind) {
    case 'version-unsupported':
      // A result only arrives once the automatic retries are over, so a newer client gave up.
      return error.client === 'old' ? strings.versionOld : strings.versionExhausted
    case 'taken':
    case 'invalid':
    case 'unauthorized':
    case 'network':
    case 'server':
      return strings.failures[error.kind]
  }
}

const NicknameForm = ({
  strings,
  language,
  mode,
  initialNickname,
  onSubmit,
  checkAvailability,
  random,
  onReload = reloadPage,
  retrying = false,
}: NicknameFormProps) => {
  const ids = useId()
  const inputId = `${ids}-input`
  const rulesId = `${ids}-rules`
  const errorId = `${ids}-error`
  const statusId = `${ids}-status`
  const titleId = `${ids}-title`
  const inputRef = useRef<HTMLInputElement>(null)
  const submittingRef = useRef(false)
  const checkRef = useRef(0)
  const lastCheckedRef = useRef<string | null>(null)

  const [value, setValue] = useState(() =>
    mode === 'edit' && initialNickname ? initialNickname : generateSuggestion(language, { random }),
  )
  const [error, setError] = useState<{ message: string; reload: boolean } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [saved, setSaved] = useState(false)
  const [availability, setAvailability] = useState<Availability>('idle')

  const resetFeedback = () => {
    checkRef.current += 1 // drops any pending availability answer
    lastCheckedRef.current = null
    setError(null)
    setSaved(false)
    setAvailability('idle')
  }

  /** Hint for a value the user typed: advisory only, never changes the value. */
  const check = async (nickname: string) => {
    if (!checkAvailability || submittingRef.current || lastCheckedRef.current === nickname) return
    const validation = validateNickname(nickname)
    if (!validation.ok) return
    lastCheckedRef.current = nickname
    const token = ++checkRef.current
    setAvailability('checking')
    try {
      const available = await checkAvailability(validation.nickname)
      if (token === checkRef.current) setAvailability(available ? 'available' : 'taken')
    } catch {
      if (token === checkRef.current) setAvailability('unknown')
    }
  }

  /**
   * Shows a generated suggestion and, when it can be checked, replaces it while it looks taken
   * (ADR-0009), at most `MAX_SUGGESTION_CHECKS` times. A failed check keeps the suggestion.
   * Typing, submitting or generating again cancels the loop.
   */
  const settleSuggestion = async (first: string) => {
    const token = ++checkRef.current
    let candidate = first
    setValue(candidate)
    if (!checkAvailability) return
    for (let attempt = 1; ; attempt += 1) {
      lastCheckedRef.current = candidate
      setAvailability('checking')
      let available: boolean
      try {
        available = await checkAvailability(candidate)
      } catch {
        if (token === checkRef.current) setAvailability('unknown')
        return
      }
      if (token !== checkRef.current) return
      if (available) return setAvailability('available')
      if (attempt >= MAX_SUGGESTION_CHECKS) return setAvailability('taken')
      candidate = generateSuggestion(language, { random })
      setValue(candidate)
    }
  }

  useEffect(() => {
    if (mode === 'create') void settleSuggestion(value)
    return () => {
      checkRef.current += 1
    }
    // Only for the initial suggestion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const generateAnother = () => {
    resetFeedback()
    void settleSuggestion(generateSuggestion(language, { random }))
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submittingRef.current) return
    const validation = validateNickname(value)
    if (!validation.ok) {
      setError({ message: strings.validation[validation.error], reload: false })
      inputRef.current?.focus()
      return
    }
    checkRef.current += 1 // stop any availability check from changing the value
    lastCheckedRef.current = null
    setAvailability(current => (current === 'checking' ? 'idle' : current))
    submittingRef.current = true
    setSubmitting(true)
    setError(null)
    setSaved(false)
    try {
      const result = await onSubmit(validation.nickname)
      if (result.ok) {
        setValue(result.identity.nickname)
        // The write is authoritative: drop any in-flight check and never re-check the saved (own) nickname.
        checkRef.current += 1
        lastCheckedRef.current = result.identity.nickname
        setAvailability('idle')
        setSaved(mode === 'edit')
      } else {
        const reload = result.error.kind === 'version-unsupported' && result.error.client === 'old'
        setError({ message: failureMessage(strings, result.error), reload })
        if (!reload) inputRef.current?.focus()
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const statusText = submitting
    ? retrying
      ? strings.versionNew
      : strings.submitting
    : saved
    ? strings.saved
    : availability === 'checking'
      ? strings.checking
      : availability === 'available'
        ? strings.available
        : availability === 'taken'
          ? strings.takenHint
          : availability === 'unknown'
            ? strings.checkFailed
            : ''

  // "taken" is advisory: coral border but no aria-invalid, and submitting stays possible. "unknown" stays neutral.
  const fieldState: 'error' | 'taken' | 'checking' | 'available' | 'default' =
    error && !error.reload ? 'error' : availability === 'checking' ? 'checking' : availability === 'available' ? 'available' : availability === 'taken' ? 'taken' : 'default'

  const describedBy = [rulesId, error ? errorId : null, statusText ? statusId : null].filter(Boolean).join(' ')

  return (
    <NicknameFormContainer onSubmit={handleSubmit} aria-labelledby={titleId} aria-busy={submitting} noValidate>
      <h2 id={titleId}>{strings.title}</h2>
      <label htmlFor={inputId}>{strings.label}</label>
      <input
        ref={inputRef}
        id={inputId}
        type='text'
        value={value}
        autoComplete='off'
        autoCapitalize='off'
        spellCheck={false}
        readOnly={submitting}
        aria-readonly={submitting || undefined}
        aria-invalid={error && !error.reload ? true : undefined}
        aria-describedby={describedBy}
        data-field-state={fieldState}
        onChange={event => {
          resetFeedback()
          setValue(event.target.value)
        }}
        onBlur={() => void check(value)}
      />
      <p id={rulesId} className='nickname-rules'>
        {strings.rules}
      </p>
      <p id={errorId} className='nickname-error' role='alert'>
        {error?.message}
      </p>
      <p id={statusId} className='nickname-status' role='status'>
        {statusText}
      </p>
      <div className='nickname-actions'>
        <button type='button' className='nickname-secondary' onClick={generateAnother} disabled={submitting}>
          {strings.generate}
        </button>
        {error?.reload && (
          <button type='button' className='nickname-secondary' onClick={onReload}>
            {strings.reload}
          </button>
        )}
        <button type='submit' className='nickname-primary' disabled={submitting} aria-busy={submitting}>
          {submitting ? strings.submitting : mode === 'edit' ? strings.submitEdit : strings.submitCreate}
        </button>
      </div>
    </NicknameFormContainer>
  )
}

export default NicknameForm
