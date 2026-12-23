import { useEffect, useRef, useState } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { RoomDialogContent } from '../../styles/roomDialogs'
import { colors, ring } from '../../styles/tokens'
import GameDialog from '../gameDialog/GameDialog'

/** The grace period the ring empties over (rule 16). */
const GRACE_SECONDS = 60
const SIZE = parseFloat(ring.size)
const STROKE = parseFloat(ring.stroke)
const RADIUS = (SIZE - STROKE) / 2

interface PauseDialogProps {
  t: VersusStrings
  /** Nickname of the player who is away. */
  absent: string
  /** Seconds left of the grace period, from the server deadline. */
  seconds: number
  /** The confirmed leave: it forfeits the match. */
  onLeave: () => void
  /** What the room would announce now; spoken inside the dialog, which makes the rest of the page inert. */
  liveMessage?: string
}

/**
 * Modal shown while the match is paused. It cannot be dismissed (Escape does nothing) and closes by itself when
 * the rival returns. Leaving on purpose gives the win to the rival, so its only action asks for confirmation here.
 */
const PauseDialog = ({ t, absent, seconds, onLeave, liveMessage }: PauseDialogProps) => {
  const titleRef = useRef<HTMLHeadingElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (confirming) keepRef.current?.focus()
  }, [confirming])

  const fraction = Math.min(1, seconds / GRACE_SECONDS)
  const circumference = 2 * Math.PI * RADIUS

  return (
    <GameDialog open titleId='pause-title' descriptionId='pause-description' initialFocusRef={titleRef} onCancel={() => false} onClose={() => {}} liveMessage={liveMessage}>
      <RoomDialogContent>
        <svg className='dialog-icon' viewBox='0 0 48 48' fill='none' aria-hidden='true' focusable='false'>
          <rect x='12' y='10' width='8' height='28' rx='4' fill={colors.textMuted} />
          <rect x='28' y='10' width='8' height='28' rx='4' fill={colors.textMuted} />
        </svg>
        <h2 id='pause-title' ref={titleRef} tabIndex={-1}>
          {t.pausedTitle}
        </h2>
        <p id='pause-description'>{t.pausedBanner(absent)}</p>
        <div className='ring'>
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden='true' focusable='false'>
            <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill='none' stroke={colors.border} strokeWidth={STROKE} />
            <circle
              className='ring-progress'
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={RADIUS}
              fill='none'
              stroke={colors.accent}
              strokeWidth={STROKE}
              strokeLinecap='round'
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - fraction)}
            />
          </svg>
          <span className='ring-number' data-countdown aria-hidden='true'>
            {seconds}
          </span>
        </div>
        {confirming ? (
          <>
            <p className='warning' role='alert'>
              {t.leaveMatchWarning}
            </p>
            <div className='dialog-actions'>
              <button type='button' className='primary' ref={keepRef} onClick={() => setConfirming(false)}>
                {t.keepWaitingMatch}
              </button>
              <button type='button' className='secondary' onClick={onLeave}>
                {t.leaveMatchConfirm}
              </button>
            </div>
          </>
        ) : (
          <div className='dialog-actions'>
            <button type='button' className='secondary' onClick={() => setConfirming(true)}>
              {t.leaveMatch}
            </button>
          </div>
        )}
      </RoomDialogContent>
    </GameDialog>
  )
}

export default PauseDialog
