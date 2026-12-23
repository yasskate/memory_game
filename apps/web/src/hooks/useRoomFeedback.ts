import type { RoomView } from '@memory-game/game'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createFeedbackPlayer, type Cue, type FeedbackPlayer } from '../utils/feedback'
import { loadSoundEnabled, saveSoundEnabled } from '../utils/progressStorage'
import type { ConnectionStatus } from './useVersusGame'

interface Options {
  room: RoomView | null
  connection: ConnectionStatus
  /** Injectable for tests; the browser's by default. */
  player?: FeedbackPlayer
}

/**
 * Sound and vibration for the three things that need the player: a pause, a new incoming rematch offer and a real
 * change to my turn. They come from transitions between states of the same match, so the first snapshot (on entry,
 * and the first one after a reconnection), clock ticks and repeated states make no sound. Audio starts only after
 * the first user gesture; the setting is the player's, persisted through `progressStorage`.
 */
export function useRoomFeedback({ room, connection, player }: Options) {
  const [soundOn, setSoundOn] = useState(loadSoundEnabled)
  const feedback = useMemo(() => player ?? createFeedbackPlayer(), [player])
  const soundRef = useRef(soundOn)
  soundRef.current = soundOn
  const previous = useRef<RoomView | null>(null)
  const seenOffer = useRef<string | null>(null)
  const resync = useRef(true)

  useEffect(() => {
    const unlock = () => {
      feedback.unlock()
      document.removeEventListener('pointerdown', unlock)
      document.removeEventListener('keydown', unlock)
    }
    document.addEventListener('pointerdown', unlock)
    document.addEventListener('keydown', unlock)
    return () => {
      document.removeEventListener('pointerdown', unlock)
      document.removeEventListener('keydown', unlock)
      feedback.dispose()
    }
  }, [feedback])

  useEffect(() => {
    if (connection !== 'connected') resync.current = true
  }, [connection])

  useEffect(() => {
    if (!room) return
    const last = previous.current
    const before = last?.matchId === room.matchId ? last : null
    if (before?.version === room.version) return
    previous.current = room
    const snapshot = resync.current
    resync.current = false

    const offerId = room.phase === 'finished' && room.rematch.state === 'offered' && room.rematch.offeredBy !== room.you ? room.rematch.offerId : null
    const newOffer = offerId !== null && offerId !== seenOffer.current
    if (offerId !== null) seenOffer.current = offerId
    if (snapshot) return

    const cues: Cue[] = []
    if (room.phase === 'paused' && before !== null && before.phase !== 'paused') cues.push('pause')
    if (newOffer) cues.push('offer')
    const mine = room.phase === 'playing' && room.turn === room.you
    const started = before === null && last?.phase === 'finished' && last.rematch.state === 'accepted' && last.rematch.next.matchId === room.matchId
    if (mine && (started || (before !== null && (before.phase === 'waiting' || before.turn !== room.turn)))) cues.push('turn')
    if (soundRef.current) cues.forEach(cue => feedback.play(cue))
  }, [room, feedback])

  const toggle = useCallback(() => {
    setSoundOn(on => {
      saveSoundEnabled(!on)
      return !on
    })
  }, [])
  return { soundOn, toggleSound: toggle }
}
