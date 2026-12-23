import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { GameDialogContainer } from '../../styles/gameDialog'

interface GameDialogProps {
  open: boolean
  titleId: string
  descriptionId?: string
  /** Element that receives focus when the dialog opens (the main action or the title). */
  initialFocusRef: RefObject<HTMLElement | null>
  /** Called on Escape; return false to keep the dialog open (non-dismissible). */
  onCancel: () => boolean
  /** Called when the player closes the dialog (Escape or a native close), never when `open` turns false. */
  onClose: () => void
  /**
   * Text for a polite live region inside the dialog. While a modal is open the rest of the page is inert, so
   * whatever the room would announce goes here instead.
   */
  liveMessage?: string
  children: ReactNode
}

/** Native modal dialog: traps focus, restores it when closed and lets the consumer decide whether Escape closes. */
const GameDialog = ({ open, titleId, descriptionId, initialFocusRef, onCancel, onClose, liveMessage, children }: GameDialogProps) => {
  const dialogRef = useRef<HTMLDialogElement>(null)
  // Programmatic closes whose `close` event has not been delivered yet (browsers queue it as a task).
  const pendingCloses = useRef(0)
  // The live region mounts empty and receives its text afterwards: screen readers skip what is already there.
  const [spoken, setSpoken] = useState('')
  useEffect(() => setSpoken(liveMessage ?? ''), [liveMessage])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open && !dialog.open) {
      // Any close event still queued from an earlier opening is stale now.
      pendingCloses.current = 0
      dialog.showModal()
      // showModal focuses the first focusable element; the main action should get focus instead.
      initialFocusRef.current?.focus()
    }
    if (!open && dialog.open) {
      pendingCloses.current += 1
      dialog.close()
    }
  }, [open, initialFocusRef])

  // Close on unmount. StrictMode's simulated unmount keeps the element connected, so it is left open there.
  useEffect(() => {
    const dialog = dialogRef.current
    return () => {
      if (dialog && !dialog.isConnected && dialog.open) dialog.close()
    }
  }, [])

  const handleCancel = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    if (!onCancel()) event.preventDefault()
  }

  // Only report closes the player started: each programmatic close consumes one marker.
  const handleClose = () => {
    // A close event for a dialog that is open again is stale by definition.
    if (dialogRef.current?.open) return
    if (pendingCloses.current > 0) {
      pendingCloses.current -= 1
      return
    }
    onClose()
  }

  return (
    <GameDialogContainer
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={handleCancel}
      onClose={handleClose}
    >
      {children}
      {liveMessage !== undefined && (
        <div className='dialog-live' aria-live='polite'>
          {spoken}
        </div>
      )}
    </GameDialogContainer>
  )
}

export default GameDialog
