import { useRef } from 'react'
import GameDialog from '../gameDialog/GameDialog'
import { WinDialogContent } from '../../styles/winDialog'
import { colors } from '../../styles/tokens'

interface WinDialogProps {
  open: boolean
  title: string
  message: string
  difficulty: string
  /** Translated, formatted win time (e.g. "Tiempo: 1:23"). */
  timeResult: string
  bestResult: string
  newRecordLabel: string | null
  playAgainLabel: string
  viewBoardLabel: string
  onPlayAgain: () => void
  onClose: () => void
}

/** Solo win dialog, built on the shared GameDialog (Escape and "view board" close it). */
const WinDialog = ({
  open,
  title,
  message,
  difficulty,
  timeResult,
  bestResult,
  newRecordLabel,
  playAgainLabel,
  viewBoardLabel,
  onPlayAgain,
  onClose,
}: WinDialogProps) => {
  const playAgainRef = useRef<HTMLButtonElement>(null)

  return (
    <GameDialog
      open={open}
      titleId='win-dialog-title'
      initialFocusRef={playAgainRef}
      onCancel={() => true}
      onClose={onClose}
    >
      <WinDialogContent>
        <svg className='win-icon' viewBox='0 0 64 64' fill='none' aria-hidden='true' focusable='false'>
          <circle cx='32' cy='32' r='28' stroke={colors.accent} strokeWidth='3' />
          <path d='M20 33l8 8 16-17' stroke={colors.success} strokeWidth='4' strokeLinecap='round' strokeLinejoin='round' />
        </svg>
        <p className='win-difficulty'>{difficulty}</p>
        <h2 id='win-dialog-title'>{title}</h2>
        <p className='win-moves'>{message}</p>
        <p className='win-time'>{timeResult}</p>
        {newRecordLabel && <p className='win-record'>{newRecordLabel}</p>}
        <p className='win-best'>{bestResult}</p>
        <div className='win-actions'>
          <button type='button' className='win-secondary' onClick={onClose}>
            {viewBoardLabel}
          </button>
          <button type='button' className='win-primary' onClick={onPlayAgain} ref={playAgainRef}>
            {playAgainLabel}
          </button>
        </div>
      </WinDialogContent>
    </GameDialog>
  )
}

export default WinDialog
