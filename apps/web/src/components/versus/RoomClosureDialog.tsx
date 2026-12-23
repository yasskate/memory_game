import { useRef } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { RoomDialogContent } from '../../styles/roomDialogs'
import { colors } from '../../styles/tokens'
import GameDialog from '../gameDialog/GameDialog'

interface RoomClosureDialogProps {
  t: VersusStrings
  title: string
  reason: string
  onHome: () => void  /** What the room would announce now; spoken inside the dialog, which makes the rest of the page inert. */
  liveMessage?: string
}

/** A room the server cancelled or that expired: the reason and the way out. Not dismissible: there is nothing to go back to. */
const RoomClosureDialog = ({ t, title, reason, onHome, liveMessage }: RoomClosureDialogProps) => {
  const homeRef = useRef<HTMLButtonElement>(null)
  return (
    <GameDialog open titleId='closure-title' descriptionId='closure-description' initialFocusRef={homeRef} onCancel={() => false} onClose={() => {}} liveMessage={liveMessage}>
      <RoomDialogContent>
        <svg className='dialog-icon' viewBox='0 0 48 48' fill='none' aria-hidden='true' focusable='false'>
          <circle cx='24' cy='24' r='20' stroke={colors.textMuted} strokeWidth='3' />
          <path d='M24 21v12' stroke={colors.textMuted} strokeWidth='4' strokeLinecap='round' />
          <circle cx='24' cy='15' r='2.5' fill={colors.textMuted} />
        </svg>
        <h2 id='closure-title'>{title}</h2>
        <p id='closure-description'>{reason}</p>
        <div className='dialog-actions'>
          <button type='button' className='primary' ref={homeRef} onClick={onHome}>
            {t.backHome}
          </button>
        </div>
      </RoomDialogContent>
    </GameDialog>
  )
}

export default RoomClosureDialog
