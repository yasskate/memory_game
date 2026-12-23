import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createFeedbackPlayer, type FeedbackPlayer } from '../utils/feedback'
import { loadSoundEnabled, saveSoundEnabled } from '../utils/progressStorage'
import type { RoomCue } from './useVersusGame'

interface Options {
  /** Bumps when `takeCues` has new cues; they come from `useVersusGame`, found as each state is received. */
  cueSeq: number
  takeCues: () => RoomCue[]
  /** Injectable for tests; the browser's by default. */
  player?: FeedbackPlayer
}

/**
 * Plays the cues of the room: a pause, a new incoming rematch offer and a real change to my turn. They are found
 * when states are received (so batched renders lose none, and a snapshot after a reconnection makes none). Audio
 * is created or resumed only in a user gesture, never from a cue; the setting is the player's, persisted through
 * `progressStorage`.
 */
export function useRoomFeedback({ cueSeq, takeCues, player }: Options) {
  const [soundOn, setSoundOn] = useState(loadSoundEnabled)
  const feedback = useMemo(() => player ?? createFeedbackPlayer(), [player])
  const soundRef = useRef(soundOn)
  soundRef.current = soundOn

  useEffect(() => {
    // Every gesture may create or resume the audio: a first attempt can fail and a context can be suspended later.
    const unlock = () => feedback.unlock()
    document.addEventListener('pointerdown', unlock)
    document.addEventListener('keydown', unlock)
    return () => {
      document.removeEventListener('pointerdown', unlock)
      document.removeEventListener('keydown', unlock)
      feedback.dispose()
    }
  }, [feedback])

  useEffect(() => {
    const cues = takeCues()
    if (soundRef.current) cues.forEach(cue => feedback.play(cue))
  }, [cueSeq, feedback, takeCues])

  const toggle = useCallback(() => {
    setSoundOn(on => {
      saveSoundEnabled(!on)
      return !on
    })
  }, [])
  return { soundOn, toggleSound: toggle }
}
