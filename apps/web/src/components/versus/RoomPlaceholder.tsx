import { useEffect, useState, type ReactNode } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import { useVersusGame } from '../../hooks/useVersusGame'
import type { ChallengeStrings } from '../../i18n/translations'
import { describeFailure, fromVersusFailure, type Failure } from '../../versus/failureMessage'
import type { VersusSocket } from '../../versus/socketClient'

interface RoomPlaceholderProps {
  strings: ChallengeStrings
  code: string
  socket: VersusSocket | null
  onLeave: () => void
  /**
   * The creator's share panel and cancel action. It does not depend on the socket: it shows while connecting,
   * after a failed join and while the room waits, and goes away once the room reports another phase.
   */
  waitingExtras?: ReactNode
}

/**
 * STUB: PR 10 replaces this with the 1 vs 1 board and scoreboard. It only joins the room through
 * `useVersusGame` and reports where the join stands, so the challenge flow can be exercised end to end.
 * Failures are kept as data and translated at render, so a language switch updates them.
 */
const RoomPlaceholder = ({ strings, code, socket, onLeave, waitingExtras }: RoomPlaceholderProps) => {
  const versus = useVersusGame({ socket })
  const [joinFailure, setJoinFailure] = useState<Failure | null>(null)
  const [attempt, setAttempt] = useState(0)
  const headingRef = useScreenFocus()
  const { join, leave } = versus

  useEffect(() => {
    setJoinFailure(null)
    void join(code).then(result => {
      if (!result.ok && result.error !== 'disconnected' && result.error !== 'timeout' && result.error !== 'pending') {
        setJoinFailure({ kind: result.error, limit: 'limit' in result ? result.limit : undefined })
      }
    })
    // Joined once per room code and explicit retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, attempt])

  const failure = versus.error ? describeFailure(strings.errors, fromVersusFailure(versus.error)) : joinFailure ? describeFailure(strings.errors, joinFailure) : null
  const status = versus.phase === null ? strings.roomConnecting : versus.phase === 'waiting' ? strings.roomWaiting : strings.roomJoined

  const leaveRoom = () => {
    leave()
    onLeave()
  }

  return (
    <>
      <section className='panel' aria-labelledby='room-heading'>
        <h2 id='room-heading' ref={headingRef} tabIndex={-1}>
          {strings.roomTitle}
        </h2>
        {failure ? (
          <p role='alert' className='banner' data-tone='danger'>
            {failure.message}
          </p>
        ) : (
          <p role='status'>{status}</p>
        )}
        <div className='actions'>
          {failure?.reload && (
            <button type='button' className='primary' onClick={() => window.location.reload()}>
              {strings.errors.reload}
            </button>
          )}
          {failure?.retryable && !failure.reload && (
            <button type='button' className='primary' onClick={() => setAttempt(n => n + 1)}>
              {strings.errors.retry}
            </button>
          )}
          <button type='button' className='secondary' onClick={leaveRoom}>
            {strings.leaveRoom}
          </button>
        </div>
      </section>
      {(versus.phase === null || versus.phase === 'waiting') && waitingExtras}
    </>
  )
}

export default RoomPlaceholder
