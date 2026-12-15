import { useEffect, useState } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import { useVersusGame } from '../../hooks/useVersusGame'
import type { ChallengeStrings } from '../../i18n/translations'
import { describeFailure, fromVersusFailure, type FailureMessage } from '../../versus/failureMessage'
import type { VersusSocket } from '../../versus/socketClient'

interface RoomPlaceholderProps {
  strings: ChallengeStrings
  code: string
  socket: VersusSocket | null
  onLeave: () => void
}

/**
 * STUB: PR 10 replaces this with the 1 vs 1 board and scoreboard. It only joins the room through
 * `useVersusGame` and reports where the join stands, so the challenge flow can be exercised end to end.
 */
const RoomPlaceholder = ({ strings, code, socket, onLeave }: RoomPlaceholderProps) => {
  const versus = useVersusGame({ socket })
  const [joinFailure, setJoinFailure] = useState<FailureMessage | null>(null)
  const headingRef = useScreenFocus()
  const { join, leave } = versus

  useEffect(() => {
    void join(code).then(result => {
      if (!result.ok && result.error !== 'disconnected' && result.error !== 'timeout' && result.error !== 'pending') {
        setJoinFailure(describeFailure(strings.errors, { kind: result.error, limit: 'limit' in result ? result.limit : undefined }))
      }
    })
    // Joined once per room code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code])

  const failure = versus.error ? describeFailure(strings.errors, fromVersusFailure(versus.error)) : joinFailure
  const status =
    versus.phase === null
      ? strings.roomConnecting
      : versus.phase === 'waiting'
        ? strings.roomWaiting
        : strings.roomJoined

  const leaveRoom = () => {
    leave()
    onLeave()
  }

  return (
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
        <button type='button' className='secondary' onClick={leaveRoom}>
          {strings.leaveRoom}
        </button>
      </div>
    </section>
  )
}

export default RoomPlaceholder
