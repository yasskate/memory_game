import type { RoomView } from '@memory-game/game'
import type { Ref } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { ResultBarContainer } from '../../styles/roomDialogs'
import { resultHeadline, rivalName, type ResultActions } from './roomLogic'

interface ResultBarProps {
  room: RoomView
  t: VersusStrings
  barRef: Ref<HTMLDivElement>
  busy: boolean
  error: string | null
  actions: ResultActions
  onRequest: () => void
  onCreate: () => void
  onAccept: (offerId: string) => void
  onOpen: () => void
}

/** What stays above the board once the result dialog is closed: the headline, the score, the main action and a way back. */
const ResultBar = ({ room, t, barRef, busy, error, actions, onRequest, onCreate, onAccept, onOpen }: ResultBarProps) => {
  const { rematch } = room
  const { request, create } = actions
  const you = room.players.find(player => player.seat === room.you)
  const rival = room.players.find(player => player.seat !== room.you)
  const incoming = rematch.state === 'offered' && rematch.offeredBy !== room.you
  const status =
    rematch.state === 'offered' && !incoming ? t.rematchWaiting(rivalName(room))
    : rematch.state === 'accepted' ? t.rematchStarting
    : actions.wait > 0 ? t.askAgainNote(rivalName(room), actions.wait)
    : actions.rivalGone && !incoming ? t.rivalGone(rivalName(room))
    : null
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
      {status && <span id='bar-status' className='bar-status'>{status}</span>}
      <div className='bar-actions'>
        {incoming && (
          <button type='button' className='primary' disabled={busy} onClick={() => onAccept(rematch.offerId)}>
            {t.rematchAccept}
          </button>
        )}
        {!incoming && request && (
          <button type='button' className='primary' disabled={busy || request.disabled} aria-describedby={actions.wait > 0 ? 'bar-status' : undefined} onClick={onRequest}>
            {request.label}
          </button>
        )}
        {!incoming && create && (
          <button type='button' className={create} disabled={busy} onClick={onCreate}>
            {t.createNew}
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
