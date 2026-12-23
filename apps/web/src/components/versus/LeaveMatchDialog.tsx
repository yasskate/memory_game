import { useRef } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { RoomDialogContent } from '../../styles/roomDialogs'
import GameDialog from '../gameDialog/GameDialog'

interface LeaveMatchDialogProps {
  t: VersusStrings
  onKeepPlaying: () => void
  onLeave: () => void  /** What the room would announce now; spoken inside the dialog, which makes the rest of the page inert. */
  liveMessage?: string
}

/** Confirmation of the header's "leave the room" while the match is active: leaving gives the win to the rival. */
const LeaveMatchDialog = ({ t, onKeepPlaying, onLeave, liveMessage }: LeaveMatchDialogProps) => {
  const keepRef = useRef<HTMLButtonElement>(null)
  return (
    <GameDialog
      open
      titleId='leave-title'
      descriptionId='leave-description'
      initialFocusRef={keepRef}
      onCancel={() => true}
      onClose={onKeepPlaying}
      liveMessage={liveMessage}
    >
      <RoomDialogContent>
        <h2 id='leave-title'>{t.leaveMatchTitle}</h2>
        <p id='leave-description'>{t.leaveMatchWarning}</p>
        <div className='dialog-actions'>
          <button type='button' className='primary' ref={keepRef} onClick={onKeepPlaying}>
            {t.keepPlaying}
          </button>
          <button type='button' className='secondary' onClick={onLeave}>
            {t.leaveMatchConfirm}
          </button>
        </div>
      </RoomDialogContent>
    </GameDialog>
  )
}

export default LeaveMatchDialog
