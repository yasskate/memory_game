import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useRoomAnnouncements } from '../../hooks/useRoomAnnouncements'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import { useServerNow } from '../../hooks/useServerNow'
import { useVersusGame } from '../../hooks/useVersusGame'
import type { TranslationStrings } from '../../i18n/translations'
import { RoomLayout } from '../../styles/versus'
import { describeFailure, fromVersusFailure, toFailure, type Failure } from '../../versus/failureMessage'
import type { VersusSocket } from '../../versus/socketClient'
import ResultPanel from './ResultPanel'
import { isActivePhase, nicknameOf, pickCountdown, secondsUntil } from './roomLogic'
import Scoreboard from './Scoreboard'
import VersusBoard from './VersusBoard'

interface VersusRoomProps {
  strings: TranslationStrings
  code: string
  socket: VersusSocket | null
  onLeave: () => void
  /**
   * The creator's share panel and cancel action. It does not depend on the socket: it shows while connecting,
   * after a failed join and while the room waits, and goes away once the room reports another phase.
   */
  waitingExtras?: ReactNode
  /**
   * Offered to a guest whose absent challenger did not come back: frees the reservation and goes to the
   * create screen. Rejects when it cannot, and the room stays. Without it only "keep waiting" is offered.
   */
  onCreateOwnChallenge?: () => Promise<void>
}

/**
 * The 1 vs 1 room: joins through `useVersusGame` and renders whatever `room:state` says (waiting, board and
 * scoreboard, pause, result and rematch). Failures are kept as data and translated at render, so a language
 * switch updates them. Time comes from absolute server deadlines and `clockSkewMs`.
 */
const VersusRoom = ({ strings, code, socket, onLeave, waitingExtras, onCreateOwnChallenge }: VersusRoomProps) => {
  const t = strings.versus
  const versus = useVersusGame({ socket })
  const [joinFailure, setJoinFailure] = useState<Failure | null>(null)
  const [rematchFailure, setRematchFailure] = useState<Failure | null>(null)
  const [rematchBusy, setRematchBusy] = useState(false)
  const [createFailure, setCreateFailure] = useState<Failure | null>(null)
  /** `endsAt` of the absent-challenger minute whose prompt the player dismissed. */
  const [keptWaitingFor, setKeptWaitingFor] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)
  const { join, leave, flip, requestRematch, respondRematch, room, connection } = versus
  const headingRef = useScreenFocus()
  const resultRef = useScreenFocus<HTMLHeadingElement>(room?.phase === 'finished')
  const boardRef = useRef<HTMLElement>(null)
  const lostConnection = useRef(false)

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

  const hasDeadlines = room !== null && Object.values(room.deadlines).some(value => value !== undefined)
  const nowMs = useServerNow(versus.clockSkewMs, hasDeadlines)
  const countdown = room ? pickCountdown(room, nowMs) : null
  const seconds = countdown ? secondsUntil(countdown.endsAt, nowMs) : null
  const reconnecting = room !== null && connection === 'disconnected' && versus.error?.kind !== 'replaced'
  const message = useRoomAnnouncements({
    room,
    t,
    cardNames: strings.cardNames,
    countdown: countdown && seconds !== null ? { key: `${countdown.kind}:${countdown.endsAt}`, kind: countdown.kind, seconds } : null,
    reconnecting,
  })

  // After a reconnection the board gets the focus back, so keyboard play continues where it was.
  useEffect(() => {
    if (connection === 'disconnected') lostConnection.current = true
    else if (connection === 'connected' && lostConnection.current) {
      lostConnection.current = false
      if (room && isActivePhase(room)) boardRef.current?.focus()
    }
  }, [connection, room])

  const shownFailure = versus.error ? fromVersusFailure(versus.error) : (joinFailure ?? createFailure)
  const failure = shownFailure ? describeFailure(strings.challenge.errors, shownFailure) : null
  const challengerGone = countdown?.kind === 'challenger' && seconds === 0 && keptWaitingFor !== countdown.endsAt
  const replaced = versus.error?.kind === 'replaced'
  const canFlip = versus.myTurn && connection === 'connected' && !replaced && versus.pendingFlip === null

  const leaveRoom = () => {
    leave()
    onLeave()
  }

  const createOwn = () => {
    setCreateFailure(null)
    onCreateOwnChallenge?.().catch(error => setCreateFailure(toFailure(error)))
  }

  const command = (run: () => ReturnType<typeof requestRematch>) => {
    setRematchBusy(true)
    setRematchFailure(null)
    void run().then(result => {
      setRematchBusy(false)
      if (!result.ok && result.error !== 'pending') setRematchFailure({ kind: result.error, limit: 'limit' in result ? result.limit : undefined })
    })
  }

  const inline = (text: string, withCountdown = false) => (
    <p>
      {text}
      {withCountdown && seconds !== null && (
        <span className='countdown' data-countdown aria-hidden='true'>
          {t.seconds(seconds)}
        </span>
      )}
    </p>
  )

  let status: ReactNode = null
  let alert: string | null = null
  if (room === null) status = <p role='status'>{strings.challenge.roomConnecting}</p>
  else if (room.phase === 'waiting') {
    const rival = room.players.find(player => player.seat !== room.you)
    status =
      challengerGone ? inline(t.challengerStillAway)
      : countdown?.kind === 'challenger' && seconds === 0 ? inline(strings.challenge.roomWaiting)
      : countdown?.kind === 'challenger' ? inline(t.challengerAbsent, true)
      : rival && !rival.connected ? inline(t.rivalLeft)
      : inline(strings.challenge.roomWaiting)
    if (room.startBlockedReason) alert = t.catalogInsufficient
  } else if (room.phase === 'paused') {
    status = inline(t.pausedBanner(nicknameOf(room, room.deadlines.absentSeat ?? room.players.find(p => !p.connected)?.seat ?? room.turn)), true)
  } else if (countdown?.kind === 'inactivity') {
    status = inline(room.turn === room.you ? t.inactivityYou : t.inactivityOther(nicknameOf(room, room.turn)), true)
  } else if (room.phase === 'cancelled') alert = t.cancelled[room.cancelReason ?? 'server-update']
  else if (room.phase === 'expired') alert = t.expiredRoom

  const showBoard = room !== null && (isActivePhase(room) || room.phase === 'finished')
  const rematchMessage = rematchFailure ? describeFailure(strings.challenge.errors, rematchFailure).message : null

  return (
    <RoomLayout>
      <section className='panel' aria-labelledby='room-heading'>
        <h2 id='room-heading' ref={headingRef} tabIndex={-1}>
          {strings.challenge.roomTitle}
        </h2>
        {failure && (
          <p role='alert' className='banner' data-tone='danger'>
            {failure.message}
          </p>
        )}
        {alert && (
          <p role='alert' className='banner' data-tone='danger'>
            {alert}
          </p>
        )}
        {reconnecting && (
          <p role='status' className='banner'>
            {t.reconnecting}
          </p>
        )}
        {!failure && !alert && status}
        <div className='actions'>
          {failure?.reload && (
            <button type='button' className='primary' onClick={() => window.location.reload()}>
              {strings.challenge.errors.reload}
            </button>
          )}
          {alert && room?.startBlockedReason && (
            <button type='button' className='primary' onClick={() => window.location.reload()}>
              {strings.challenge.errors.reload}
            </button>
          )}
          {challengerGone && (
            <>
              <button type='button' className='primary' onClick={() => setKeptWaitingFor(countdown.endsAt)}>
                {t.keepWaiting}
              </button>
              {onCreateOwnChallenge && (
                <button type='button' className='secondary' onClick={createOwn}>
                  {t.createOwn}
                </button>
              )}
            </>
          )}
          {failure?.retryable && !failure.reload && shownFailure !== createFailure && (
            <button type='button' className='primary' onClick={() => setAttempt(n => n + 1)}>
              {strings.challenge.errors.retry}
            </button>
          )}
          <button type='button' className='secondary' onClick={leaveRoom}>
            {strings.challenge.leaveRoom}
          </button>
        </div>
      </section>
      {room && room.players.length > 0 && room.phase !== 'cancelled' && room.phase !== 'expired' && <Scoreboard room={room} t={t} />}
      {room && room.phase === 'finished' && (
        <ResultPanel
          room={room}
          t={t}
          headingRef={resultRef}
          offerSeconds={countdown?.kind === 'rematch' ? seconds : null}
          busy={rematchBusy}
          error={rematchMessage}
          onRequest={() => command(requestRematch)}
          onRespond={(offerId, accept) => command(() => respondRematch(offerId, accept))}
        />
      )}
      {showBoard && (
        <VersusBoard
          room={room}
          difficulty={room.difficulty}
          t={t}
          cardNames={strings.cardNames}
          canFlip={canFlip}
          boardRef={boardRef}
          onFlip={index => void flip(index)}
        />
      )}
      {(room === null || room.phase === 'waiting') && waitingExtras}
      <div className='sr-only' aria-live='polite'>
        {message}
      </div>
    </RoomLayout>
  )
}

export default VersusRoom
