import { useRef } from 'react'

/**
 * Each announcement is spoken by the region that was active when it was made, and only there: the same text is
 * never handed to a dialog that opens later or back to the room when the dialog closes. `target` names the region
 * (a dialog, or `room` for the room-level live region).
 */
export function useAnnouncementRouting(announcement: { text: string; seq: number }, target: string) {
  const lastTarget = useRef(target)
  const made = useRef({ seq: announcement.seq, target, retired: false })
  // Whatever opens the result dialog (entry, the end of the delay, a reopening offer) is in its name and
  // description: not said again. Pause and closure keep their announcements (countdown marks).
  const reopened = target === 'result' && lastTarget.current !== 'result'
  if (made.current.seq !== announcement.seq) made.current = { seq: announcement.seq, target, retired: reopened }
  // Once the active region changes, what was said before is history.
  else if (made.current.target !== target) made.current.retired = true
  const message = made.current.target === target && !made.current.retired ? announcement.text : ''
  lastTarget.current = target
  return { message, roomMessage: target === 'room' ? message : '' }
}
