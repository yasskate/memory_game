import type { RoomView } from '@memory-game/game'
import { useRef } from 'react'
import type { VersusStrings } from '../../i18n/translations'
import { RoomDialogContent } from '../../styles/roomDialogs'
import { colors } from '../../styles/tokens'
import { formatElapsed } from '../../utils/formatElapsed'
import GameDialog from '../gameDialog/GameDialog'
import { forfeitLine, nicknameOf, outcomeOf, resultHeadline, rivalName, type ResultActions } from './roomLogic'

interface ResultDialogProps {
  room: RoomView
  t: VersusStrings
  /** Seconds left of the rematch offer. */
  offerSeconds: number | null
  /** The rematch offer lasts this long; the bar drains over it. */
  offerTotalSeconds: number
  /** Disables the buttons while a rematch command is in flight. */
  busy: boolean
  error: string | null
  actions: ResultActions
  onRequest: () => void
  onCreate: () => void
  onRespond: (offerId: string, accept: boolean) => void
  /** "Ver tablero", and Escape. */
  onClose: () => void
  onHome: () => void
  liveMessage?: string
}

const Icon = ({ outcome }: { outcome: ReturnType<typeof outcomeOf> }) => (
  <svg className='dialog-icon' viewBox='0 0 64 64' fill='none' aria-hidden='true' focusable='false'>
    {outcome === 'win' && (
      <>
        <circle cx='32' cy='32' r='28' stroke={colors.accent} strokeWidth='3' />
        <path d='M20 33l8 8 16-17' stroke={colors.success} strokeWidth='4' strokeLinecap='round' strokeLinejoin='round' />
      </>
    )}
    {outcome === 'lose' && (
      <>
        <circle cx='32' cy='32' r='28' stroke={colors.textSubtle} strokeWidth='3' />
        <rect x='22' y='16' width='20' height='32' rx='3' stroke={colors.textSubtle} strokeWidth='3' />
        <path d='M28 32h8' stroke={colors.textSubtle} strokeWidth='3' strokeLinecap='round' />
      </>
    )}
    {outcome === 'draw' && (
      <>
        <rect x='10' y='16' width='20' height='32' rx='3' stroke={colors.accent} strokeWidth='3' />
        <rect x='34' y='16' width='20' height='32' rx='3' stroke={colors.accent} strokeWidth='3' />
      </>
    )}
  </svg>
)

/** Result of a finished match with its rematch offer. The ticking number is hidden from screen readers. */
const ResultDialog = ({ room, t, offerSeconds, offerTotalSeconds, busy, error, actions, onRequest, onCreate, onRespond, onClose, onHome, liveMessage }: ResultDialogProps) => {
  const focusRef = useRef<HTMLButtonElement & HTMLHeadingElement>(null)
  const { rematch } = room
  const forfeit = forfeitLine(room, t)
  const { request, create } = actions
  const incoming = rematch.state === 'offered' && rematch.offeredBy !== room.you
  const you = room.players.find(player => player.seat === room.you)
  const rival = room.players.find(player => player.seat !== room.you)
  const players = [you, rival].flatMap(player => (player ? [player] : []))
  // The offer's bar drains with the time left; screen readers get the text, not the figure.
  const progress = offerSeconds === null ? 1 : Math.min(1, offerSeconds / offerTotalSeconds)
  const message =
    rematch.state === 'offered' ? (incoming ? t.rematchOffered(nicknameOf(room, rematch.offeredBy)) : t.rematchWaiting(rivalName(room)))
    : actions.rivalGone && rematch.state !== 'accepted' ? t.rivalGone(rivalName(room))
    : rematch.state === 'unavailable' ? t.rematchUnavailable
    : rematch.state === 'accepted' ? t.rematchStarting
    : rematch.state === 'rejected' ? t.rematchRejected
    : rematch.state === 'expired' ? t.rematchExpired
    : rematch.state === 'cancelled' ? t.rematchCancelled
    : null
  // The first enabled action takes the focus (a disabled button cannot); without one, the title.
  const requestEnabled = request !== null && !request.disabled
  const focusOn = incoming ? 'accept' : requestEnabled ? 'request' : create ? 'create' : 'title'
  const attach = (wanted: boolean) => (wanted ? focusRef : undefined)

  return (
    <GameDialog open titleId='result-title' descriptionId={message ? 'result-message result-description' : 'result-description'} initialFocusRef={focusRef} onCancel={() => true} onClose={onClose} liveMessage={liveMessage}>
      <RoomDialogContent>
        <Icon outcome={outcomeOf(room)} />
        <h2 id='result-title' ref={attach(focusOn === 'title')} tabIndex={-1}>
          {resultHeadline(room, t)}
        </h2>
        <p className='score' data-score aria-hidden='true'>
          <span data-player='you'>{you?.pairs}</span>
          {' – '}
          <span data-player='rival'>{rival?.pairs}</span>
        </p>
        <div className='players'>
          {players.map(player => {
            const isYou = player.seat === room.you
            return (
              <div key={player.seat} role='group' aria-label={isYou ? `${player.nickname} (${t.youSuffix})` : player.nickname} data-player={isYou ? 'you' : 'rival'}>
                <span className='initial' aria-hidden='true'>
                  {[...player.nickname][0]?.toUpperCase()}
                </span>
                <span className='name'>{player.nickname}</span>
                <span>{t.pairs(player.pairs)}</span>
                <span>{t.moves(player.moves)}</span>
              </div>
            )
          })}
        </div>
        {room.summary && (
          <p id='result-description'>{t.resultStats(formatElapsed(room.summary.durationMs / 1000), room.summary.totalMoves)}</p>
        )}
        {forfeit && <p>{forfeit}</p>}
        {error && (
          <p role='alert' className='banner' data-tone='danger'>
            {error}
          </p>
        )}
        {message && (
          <p id='result-message' className='rematch-message'>
            {message}
            {rematch.state === 'offered' && offerSeconds !== null && (
              <span className='countdown' data-countdown aria-hidden='true'>
                {t.seconds(offerSeconds)}
              </span>
            )}
          </p>
        )}
        {actions.wait > 0 && (
          <p id='result-wait' className='rematch-message'>
            {t.askAgainNote(rivalName(room), actions.wait)}
          </p>
        )}
        {rematch.state === 'offered' && (
          <div className='offer-bar' data-progress={progress} aria-hidden='true'>
            <span style={{ width: `${progress * 100}%` }} />
          </div>
        )}
        {incoming && (
          <div className='dialog-actions'>
            <button type='button' className='primary' ref={attach(focusOn === 'accept')} disabled={busy} onClick={() => onRespond(rematch.offerId, true)}>
              {t.rematchAccept}
            </button>
            <button type='button' className='secondary' disabled={busy} onClick={() => onRespond(rematch.offerId, false)}>
              {t.rematchDecline}
            </button>
          </div>
        )}
        <div className='dialog-actions'>
          {request && (
            <button type='button' className='primary' ref={attach(focusOn === 'request')} disabled={busy || request.disabled} aria-describedby={actions.wait > 0 ? 'result-wait' : undefined} onClick={onRequest}>
              {request.label}
            </button>
          )}
          {create === 'primary' && (
            <button type='button' className='primary' ref={attach(focusOn === 'create')} disabled={busy} onClick={onCreate}>
              {t.createNew}
            </button>
          )}
          {create === 'secondary' && (
            <button type='button' className='secondary' ref={attach(focusOn === 'create')} disabled={busy} onClick={onCreate}>
              {t.createNew}
            </button>
          )}
          <button type='button' className='secondary' onClick={onClose}>
            {t.viewBoard}
          </button>
        </div>
        <button type='button' className='tertiary' onClick={onHome}>
          {t.backHome}
        </button>
      </RoomDialogContent>
    </GameDialog>
  )
}

export default ResultDialog
