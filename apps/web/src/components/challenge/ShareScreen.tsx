import { useState } from 'react'
import { useScreenFocus } from '../../hooks/useScreenFocus'
import type { TranslationStrings } from '../../i18n/translations'
import type { SharedChallenge } from '../../routing/route'
import { describeFailure, toFailure, type Failure } from '../../versus/failureMessage'
import type { MatchesApi } from '../../versus/matchesClient'
import type { VersusSocket } from '../../versus/socketClient'
import RoomPlaceholder from '../versus/RoomPlaceholder'
import ShareChallenge from './ShareChallenge'

interface ShareScreenProps {
  strings: TranslationStrings
  challenge: SharedChallenge
  matches: MatchesApi
  socket: VersusSocket | null
  onExit: (cancelled: boolean) => void
}

/** A created challenge: the share panel, and the room where the creator waits (with the panel still there). */
const ShareScreen = ({ strings, challenge, matches, socket, onExit }: ShareScreenProps) => {
  const [inRoom, setInRoom] = useState(false)
  const [cancelFailure, setCancelFailure] = useState<Failure | null>(null)
  const headingRef = useScreenFocus()

  const cancel = () => {
    setCancelFailure(null)
    matches.cancel(challenge.code).then(
      () => onExit(true),
      error => setCancelFailure(toFailure(error)),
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
  return <RoomPlaceholder strings={strings.challenge} code={challenge.code} socket={socket} onLeave={() => onExit(false)} waitingExtras={panel} />
}

export default ShareScreen
