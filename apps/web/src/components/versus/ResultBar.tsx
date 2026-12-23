import type { RoomView } from '@memory-game/game'
import type { Ref } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { ResultBarContainer } from '../../styles/roomDialogs'
import { rematchRequestLabel, resultHeadline } from './roomLogic'

interface ResultBarProps {
  room: RoomView
  t: VersusStrings
  barRef: Ref<HTMLDivElement>
  busy: boolean
  error: string | null
  onRequest: () => void
  onAccept: (offerId: string) => void
  onOpen: () => void
}

/** What stays above the board once the result dialog is closed: the headline, the score, the main action and a way back. */
const ResultBar = ({ room, t, barRef, busy, error, onRequest, onAccept, onOpen }: ResultBarProps) => {
  const { rematch } = room
  const request = rematchRequestLabel(room, t)
  const you = room.players.find(player => player.seat === room.you)
  const rival = room.players.find(player => player.seat !== room.you)
  const incoming = rematch.state === 'offered' && rematch.offeredBy !== room.you
  const status = rematch.state === 'offered' && !incoming ? t.rematchWaiting : rematch.state === 'accepted' ? t.rematchStarting : null
  return (
    <ResultBarContainer ref={barRef} role='group' aria-label={t.resultLabel} tabIndex={-1}>
      <span className='headline'>{resultHeadline(room, t)}</span>
      <span className='bar-score' aria-hidden='true'>
        {you?.pairs} – {rival?.pairs}
      </span>
      {error && (
        <span role='alert' className='bar-error'>
          {error}
        </span>
      )}
      {status && <span className='bar-status'>{status}</span>}
      <div className='bar-actions'>
        {incoming && (
          <button type='button' className='primary' disabled={busy} onClick={() => onAccept(rematch.offerId)}>
            {t.rematchAccept}
          </button>
        )}
        {!incoming && request && (
          <button type='button' className='primary' disabled={busy} onClick={onRequest}>
            {request}
          </button>
        )}
        <button type='button' className='secondary' onClick={onOpen}>
          {t.viewResult}
        </button>
      </div>
    </ResultBarContainer>
  )
}

export default ResultBar
