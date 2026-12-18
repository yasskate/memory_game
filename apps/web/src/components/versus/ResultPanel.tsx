import type { RoomView } from '@memory-game/game'
import type { Ref } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { formatElapsed } from '../../utils/formatElapsed'
import { forfeitLine, nicknameOf, resultHeadline } from './roomLogic'

interface ResultPanelProps {
  room: RoomView
  t: VersusStrings
  headingRef: Ref<HTMLHeadingElement>
  /** Seconds left of the rematch offer. */
  offerSeconds: number | null
  /** Shown instead of the buttons while a rematch command is in flight. */
  busy: boolean
  error: string | null
  onRequest: () => void
  onRespond: (offerId: string, accept: boolean) => void
}

/** Result of a finished match with its rematch offer. The ticking number is hidden from screen readers. */
const ResultPanel = ({ room, t, headingRef, offerSeconds, busy, error, onRequest, onRespond }: ResultPanelProps) => {
  const { rematch } = room
  const forfeit = forfeitLine(room, t)
  return (
    <section className='panel result' aria-labelledby='result-heading'>
      <h3 id='result-heading' ref={headingRef} tabIndex={-1}>
        {resultHeadline(room, t)}
      </h3>
      {forfeit && <p>{forfeit}</p>}
      {room.summary && <p className='stats'>{t.resultStats(formatElapsed(room.summary.durationMs / 1000), room.summary.totalMoves)}</p>}
      {error && (
        <p role='alert' className='banner' data-tone='danger'>
          {error}
        </p>
      )}
      {rematch.state === 'none' && (
        <div className='actions'>
          <button type='button' className='primary' disabled={busy} onClick={onRequest}>
            {t.rematchRequest}
          </button>
        </div>
      )}
      {rematch.state === 'offered' && (
        <>
          <p>
            {rematch.offeredBy === room.you ? t.rematchWaiting : t.rematchOffered(nicknameOf(room, rematch.offeredBy))}
            {offerSeconds !== null && (
              <span className='countdown' data-countdown aria-hidden='true'>
                {t.seconds(offerSeconds)}
              </span>
            )}
          </p>
          {rematch.offeredBy !== room.you && (
            <div className='actions'>
              <button type='button' className='primary' disabled={busy} onClick={() => onRespond(rematch.offerId, true)}>
                {t.rematchAccept}
              </button>
              <button type='button' className='secondary' disabled={busy} onClick={() => onRespond(rematch.offerId, false)}>
                {t.rematchDecline}
              </button>
            </div>
          )}
        </>
      )}
      {rematch.state === 'unavailable' && <p>{t.rematchUnavailable}</p>}
      {rematch.state === 'accepted' && <p>{t.rematchStarting}</p>}
      {(rematch.state === 'rejected' || rematch.state === 'expired' || rematch.state === 'cancelled') && (
        <>
          <p>{rematch.state === 'rejected' ? t.rematchRejected : rematch.state === 'expired' ? t.rematchExpired : t.rematchCancelled}</p>
          {/* The server accepts a new offer after one ended (while both are here): the same action, asked again. */}
          <div className='actions'>
            <button type='button' className='primary' disabled={busy} onClick={onRequest}>
              {t.rematchAskAgain}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

export default ResultPanel
