import { REMATCH_OFFER_TTL_MS, type Difficulty } from '@memory-game/game'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useRoomTitle } from '../../hooks/useRoomTitle'
import { useRoomFeedback } from '../../hooks/useRoomFeedback'
import type { FeedbackPlayer } from '../../utils/feedback'
import { useRematchWait } from '../../hooks/useRematchWait'
import { useRoomAnnouncements } from '../../hooks/useRoomAnnouncements'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import { useServerNow } from '../../hooks/useServerNow'
import { useVersusGame } from '../../hooks/useVersusGame'
import type { TranslationStrings } from '../../i18n/translations'
import { RoomTitleRow, Toast } from '../../styles/roomDialogs'
import { RoomLayout } from '../../styles/versus'
import { describeFailure, fromVersusFailure, toFailure, type Failure } from '../../versus/failureMessage'
import type { VersusSocket } from '../../versus/socketClient'
import LeaveMatchDialog from './LeaveMatchDialog'
import PauseDialog from './PauseDialog'
import ResultBar from './ResultBar'
import ResultDialog from './ResultDialog'
import RoomClosureDialog from './RoomClosureDialog'
import { isActivePhase, nicknameOf, pickCountdown, resultActions, secondsUntil } from './roomLogic'
import Scoreboard from './Scoreboard'
import { useRematchIntro } from './useRematchIntro'
import { useRoomPresentation } from './useRoomPresentation'
import RoomBoardArea from './RoomBoardArea'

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
  /** Frees the guest's reservation (HTTP). Rejects with the client's failure; `not-found` means it is already gone. */
  releaseReservation?: () => Promise<void>
  /**
   * Goes to the create screen. Offered, with `releaseReservation`, to a guest whose absent challenger did not
   * come back; it runs only once the reservation is free and the player is still choosing that.
   */
  onCreateOwnChallenge?: () => void
  /** Goes to the create screen with the difficulty of the finished match. Without it the result offers no new challenge. */
  onCreateChallenge?: (difficulty: Difficulty) => void
  /** Sound and vibration; the browser's by default, a fake in tests. */
  feedbackPlayer?: FeedbackPlayer
}

/**
 * The 1 vs 1 room: joins through `useVersusGame` and renders whatever `room:state` says (waiting, board and
 * scoreboard, pause, result and rematch). Failures are kept as data and translated at render, so a language
 * switch updates them. Time comes from absolute server deadlines and `clockSkewMs`.
 */
const VersusRoom = ({ strings, code, socket, onLeave, waitingExtras, releaseReservation, onCreateOwnChallenge, onCreateChallenge, feedbackPlayer }: VersusRoomProps) => {
  const t = strings.versus
  const versus = useVersusGame({ socket })
  const [joinFailure, setJoinFailure] = useState<Failure | null>(null)
  const [rematchFailure, setRematchFailure] = useState<Failure | null>(null)
  const [rematchBusy, setRematchBusy] = useState(false)
  const [createFailure, setCreateFailure] = useState<Failure | null>(null)
  /** `endsAt` of the absent-challenger minute whose prompt the player dismissed. */
  const [keptWaitingFor, setKeptWaitingFor] = useState<number | null>(null)
  const [releasing, setReleasing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  /** `matchId` the header leave confirmation was asked for. */
  const [confirmingLeaveFor, setConfirmingLeaveFor] = useState<string | null>(null)
  const { join, leave, flip, requestRematch, respondRematch, room, connection } = versus
  const headingRef = useScreenFocus()
  const barRef = useRef<HTMLDivElement>(null)
  const boardRef = useRef<HTMLElement>(null)
  const lostConnection = useRef(false)

  useEffect(() => {
    setJoinFailure(null)
    void join(code).then(result => {
      // `moved` is not a failure: the hook keeps asking and ends in its own `join-failed` after the lease time.
      if (!result.ok && !['disconnected', 'timeout', 'pending', 'moved'].includes(result.error)) {
        setJoinFailure({ kind: result.error, limit: 'limit' in result ? result.limit : undefined })
      }
    })
    // Joined once per room code and explicit retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, attempt])

  // Once the room is there, an earlier join failure (a transient one that the automatic retry recovered) is moot.
  useEffect(() => {
    if (room?.code === code) setJoinFailure(null)
  }, [room, code])

  const hasDeadlines = room !== null && Object.values(room.deadlines).some(value => value !== undefined)
  const nowMs = useServerNow(versus.clockSkewMs, hasDeadlines)
  const countdown = room ? pickCountdown(room, nowMs) : null
  const seconds = countdown ? secondsUntil(countdown.endsAt, nowMs) : null
  const reconnecting = room !== null && connection === 'disconnected' && versus.error?.kind !== 'replaced'
  const announcement = useRoomAnnouncements({
    room,
    t,
    cardNames: strings.cardNames,
    countdown: countdown && seconds !== null ? { key: `${countdown.kind}:${countdown.endsAt}`, kind: countdown.kind, seconds } : null,
  })
  const { activeDialog, returned, resultBar, closeResult, openResult } = useRoomPresentation(room, boardRef)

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

  // A release answers later: it may only navigate if the player has not left, waited or moved on since.
  const releaseToken = useRef(0)
  const ambiguousRelease = useRef(false)
  const choosingRef = useRef(false)
  choosingRef.current = challengerGone
  useEffect(() => () => void (releaseToken.current += 1), [])
  useEffect(() => {
    if (!challengerGone) ambiguousRelease.current = false
  }, [challengerGone])

  const leaveRoom = () => {
    releaseToken.current += 1
    ambiguousRelease.current = false
    leave()
    onLeave()
  }

  const leaveConfirmOpen = room !== null && activeDialog === null && confirmingLeaveFor === room.matchId && isActivePhase(room)
  // The header confirmation belongs to the match it was asked for, and to the moment: a pause or closure
  // replaces it and the end of the match drops it, so it never comes back later.
  const confirmationStale = confirmingLeaveFor !== null && (activeDialog !== null || !(room !== null && isActivePhase(room)) || room.matchId !== confirmingLeaveFor)
  useEffect(() => {
    if (confirmationStale) setConfirmingLeaveFor(null)
  }, [confirmationStale])

  // Each announcement is spoken by the region that was active when it was made, and only there: the same
  // text is never handed to a dialog that opens later or back to the room when the dialog closes.
  const target = activeDialog ?? (leaveConfirmOpen ? 'leave' : 'room')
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
  const roomMessage = target === 'room' ? message : ''

  // Leaving an active match forfeits it, so the header asks first; elsewhere it leaves at once.
  const requestLeave = () => {
    if (room && isActivePhase(room)) setConfirmingLeaveFor(room.matchId)
    else leaveRoom()
  }

  const rematchWait = useRematchWait(room?.matchId, versus.rematchRejectedMine)
  const actions = room?.phase === 'finished' ? resultActions(room, t, rematchWait, onCreateChallenge !== undefined) : null
  // A new challenge from the result: the finished match is left first, then the create screen opens.
  const createNewChallenge = () => {
    if (!room || !onCreateChallenge) return
    const { difficulty, matchId } = room
    releaseToken.current += 1
    leave({ onlyIf: matchId })
    onCreateChallenge(difficulty)
  }

  const createOwn = async () => {
    if (!releaseReservation || !onCreateOwnChallenge) return
    const token = ++releaseToken.current
    setCreateFailure(null)
    setReleasing(true)
    try {
      await releaseReservation()
    } catch (error) {
      const failure = toFailure(error)
      // An earlier answer may have been lost after the server released it: a `not-found` now says it is gone.
      if (!(failure.kind === 'not-found' && ambiguousRelease.current)) {
        if (token === releaseToken.current) {
          // Sticky: a later definitive failure does not make the earlier lost answer less likely to have released it.
          if (['network', 'timeout', 'server'].includes(failure.kind)) ambiguousRelease.current = true
          setReleasing(false)
          setCreateFailure(failure)
        }
        return
      }
    }
    if (token !== releaseToken.current) return
    setReleasing(false)
    ambiguousRelease.current = false
    if (choosingRef.current) onCreateOwnChallenge()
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
  } else if (room.phase === 'finished' && room.rematch.state === 'accepted' && !resultBar) {
    status = inline(t.rematchStarting)
  }

  const inactivityWarning =
    room && isActivePhase(room) && room.phase !== 'paused' && countdown?.kind === 'inactivity' && seconds !== null
      ? { text: room.turn === room.you ? t.inactivityYou : t.inactivityOther(nicknameOf(room, room.turn)), seconds }
      : null
  const starter = useRematchIntro(room)
  const introText = room && starter ? (starter.seat === room.you ? t.rematchIntroYou : t.rematchIntro(starter.nickname)) : null
  useRoomTitle(room, strings)
  const { soundOn, toggleSound } = useRoomFeedback({ cueSeq: versus.cueSeq, takeCues: versus.takeCues, cueCount: versus.cueCount, player: feedbackPlayer })

  // A finished room rebuilt by the server (after the retention, or on another process) has no board: only its result.
  const showBoard = room !== null && (isActivePhase(room) || (room.phase === 'finished' && room.board.length > 0))
  // Closing the result of a room without a board leaves only the bar, which takes the focus.
  useEffect(() => {
    if (resultBar && !showBoard) barRef.current?.focus()
  }, [resultBar, showBoard])
  const rematchMessage = rematchFailure ? describeFailure(strings.challenge.errors, rematchFailure).message : null

  return (
    <RoomLayout>
      <section className='panel' aria-labelledby='room-heading'>
        <RoomTitleRow>
          <h2 id='room-heading' ref={headingRef} tabIndex={-1}>
            {strings.challenge.roomTitle}
          </h2>
          <button type='button' className='sound-toggle' aria-pressed={soundOn} aria-label={t.sound} aria-describedby='sound-state' onClick={toggleSound}>
            <svg viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true' focusable='false'>
              <path d='M4 9v6h4l5 4V5L8 9H4z' />
              {soundOn ? <path d='M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12' /> : <path d='M17 9l5 6M22 9l-5 6' />}
            </svg>
          </button>
          <span id='sound-state' className='sr-only'>
            {soundOn ? t.soundOn : t.soundOff}
          </span>
        </RoomTitleRow>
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
        {reconnecting && !showBoard && (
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
              <button type='button' className='primary' disabled={releasing} onClick={() => setKeptWaitingFor(countdown.endsAt)}>
                {t.keepWaiting}
              </button>
              {releaseReservation && onCreateOwnChallenge && (
                <button type='button' className='secondary' disabled={releasing} onClick={() => void createOwn()}>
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
          <button type='button' className='secondary' onClick={requestLeave}>
            {strings.challenge.leaveRoom}
          </button>
        </div>
      </section>
      {room && !showBoard && room.players.length > 0 && room.phase !== 'cancelled' && room.phase !== 'expired' && <Scoreboard room={room} t={t} />}
      {resultBar && room && actions && (
        <ResultBar
          room={room}
          t={t}
          barRef={barRef}
          busy={rematchBusy}
          error={rematchMessage}
          actions={actions}
          onCreate={createNewChallenge}
          onRequest={() => command(requestRematch)}
          onAccept={offerId => command(() => respondRematch(offerId, true))}
          onOpen={openResult}
        />
      )}
      {showBoard && (
        <RoomBoardArea
          room={room}
          t={t}
          cardNames={strings.cardNames}
          canFlip={canFlip}
          boardRef={boardRef}
          onFlip={index => void flip(index)}
          reconnecting={reconnecting}
          inactivity={inactivityWarning}
          intro={introText}
        />
      )}
      {(room === null || room.phase === 'waiting') && waitingExtras}
      {room && activeDialog === 'pause' && (
        <PauseDialog
          t={t}
          absent={nicknameOf(room, room.deadlines.absentSeat ?? room.players.find(p => !p.connected)?.seat ?? room.turn)}
          seconds={seconds ?? 0}
          onLeave={leaveRoom}
          liveMessage={message}
        />
      )}
      {room && actions && activeDialog === 'result' && (
        <ResultDialog
          room={room}
          t={t}
          offerSeconds={countdown?.kind === 'rematch' ? seconds : null}
          offerTotalSeconds={REMATCH_OFFER_TTL_MS / 1000}
          actions={actions}
          onCreate={createNewChallenge}
          busy={rematchBusy}
          error={rematchMessage}
          onRequest={() => command(requestRematch)}
          onRespond={(offerId, accept) => command(() => respondRematch(offerId, accept))}
          onClose={closeResult}
          onHome={leaveRoom}
          liveMessage={message}
        />
      )}
      {room && activeDialog === 'closure' && (
        <RoomClosureDialog
          t={t}
          title={room.phase === 'expired' ? t.closureExpiredTitle : t.closureCancelledTitle}
          reason={room.phase === 'expired' ? t.expiredRoom : t.cancelled[room.cancelReason ?? 'server-update']}
          onHome={leaveRoom}
          liveMessage={message}
        />
      )}
      {room && leaveConfirmOpen && (
        <LeaveMatchDialog t={t} onKeepPlaying={() => setConfirmingLeaveFor(null)} onLeave={leaveRoom} liveMessage={message} />
      )}
      {returned !== null && <Toast role='status'>{t.backOnline(returned)}</Toast>}
      <div className='sr-only' aria-live='polite'>
        {roomMessage}
      </div>
    </RoomLayout>
  )
}

export default VersusRoom
