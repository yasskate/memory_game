import type { Difficulty } from '@memory-game/game'
import { useEffect, useRef, useState } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { TranslationStrings } from '../../i18n/translations'
import type { SharedChallenge } from '../../routing/route'
import { describeFailure, toFailure, type Failure } from '../../versus/failureMessage'
import type { MatchesApi } from '../../versus/matchesClient'
import type { VersusSocket } from '../../versus/socketClient'
import VersusRoom from '../versus/VersusRoom'
import ShareChallenge from './ShareChallenge'

interface ShareScreenProps {
  strings: TranslationStrings
  challenge: SharedChallenge
  matches: MatchesApi
  socket: VersusSocket | null
  onExit: (cancelled: boolean) => void
  onCreateChallenge: (difficulty: Difficulty) => void
}

/** A created challenge: the share panel, and the room where the creator waits (with the panel still there). */
const ShareScreen = ({ strings, challenge, matches, socket, onExit, onCreateChallenge }: ShareScreenProps) => {
  const [inRoom, setInRoom] = useState(false)
  const [cancelFailure, setCancelFailure] = useState<Failure | null>(null)
  const headingRef = useScreenFocus()
  // A cancel answered after this screen is gone must not navigate away from whatever the player does now.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const cancel = () => {
    setCancelFailure(null)
    matches.cancel(challenge.code).then(
      () => {
        if (mountedRef.current) onExit(true)
      },
      error => {
        if (mountedRef.current) setCancelFailure(toFailure(error))
      },
    )
  }

  const panel = (
    <ShareChallenge
      strings={strings.challenge}
      difficultyName={strings.difficulties[challenge.difficulty]}
      challenge={challenge}
      headingRef={inRoom ? undefined : headingRef}
      canEnterRoom={socket !== null && !inRoom}
      cancelError={cancelFailure ? describeFailure(strings.challenge.errors, cancelFailure).message : null}
      onCancel={cancel}
      onEnterRoom={() => setInRoom(true)}
    />
  )

  if (!inRoom) return panel
  return <VersusRoom strings={strings} code={challenge.code} socket={socket} onLeave={() => onExit(false)} waitingExtras={panel} onCreateChallenge={onCreateChallenge} />
}

export default ShareScreen
