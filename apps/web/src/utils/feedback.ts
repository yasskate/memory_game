/** The slice of the Web Audio API the cues use, so tests can fake it. */
export interface AudioContextLike {
  state: string
  currentTime: number
  destination: unknown
  resume: () => Promise<void>
  close: () => Promise<void>
  createGain: () => { gain: { setValueAtTime: (v: number, t: number) => void; linearRampToValueAtTime: (v: number, t: number) => void; exponentialRampToValueAtTime: (v: number, t: number) => void }; connect: (node: unknown) => void }
  createOscillator: () => { frequency: { setValueAtTime: (hz: number, t: number) => void }; type: string; connect: (node: unknown) => void; start: (t: number) => void; stop: (t: number) => void; onended?: (() => void) | null }
}

export type Cue = 'pause' | 'offer' | 'turn'

/** Short and soft; each cue has its own notes and its own vibration, so they can be told apart. */
const CUES: Record<Cue, { notes: { hz: number; at: number }[]; vibrate: number[] }> = {
  pause: { notes: [{ hz: 440, at: 0 }, { hz: 330, at: 0.16 }], vibrate: [60, 40, 60] },
  offer: { notes: [{ hz: 523, at: 0 }, { hz: 659, at: 0.14 }], vibrate: [40] },
  turn: { notes: [{ hz: 587, at: 0 }], vibrate: [30] },
}
const NOTE_SECONDS = 0.14
const VOLUME = 0.08

export interface FeedbackPlayer {
  /** Creates or resumes the audio; call it from a user gesture, as often as gestures happen. Until then nothing sounds or vibrates. */
  unlock: () => void
  play: (cue: Cue) => void
  /** Silences a cue in progress and its vibration (the player pressed mute). */
  stop: () => void
  dispose: () => void
}

export interface FeedbackEnv {
  audioContext: () => AudioContextLike | null
  vibrate: ((pattern: number | number[]) => boolean) | null
}

const browserEnv = (): FeedbackEnv => ({
  audioContext: () => {
    const Context = (window as unknown as { AudioContext?: new () => AudioContextLike }).AudioContext
    return Context ? new Context() : null
  },
  vibrate: typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' ? pattern => navigator.vibrate(pattern) : null,
})

/** Web Audio cues and vibration. Every failure (no API, blocked, rejected) is swallowed: feedback never affects the game. */
export function createFeedbackPlayer(env: FeedbackEnv = browserEnv()): FeedbackPlayer {
  let context: AudioContextLike | null = null
  let unlocked = false
  const sounding = new Set<ReturnType<AudioContextLike['createOscillator']>>()

  // Only a user gesture builds or resumes the audio (`unlock`); a cue just plays if it is running.
  const ensure = () => {
    try {
      context ??= env.audioContext()
    } catch {
      context = null
      return
    }
    // A failing resume keeps the context: the next gesture retries it, and dispose still closes it.
    try {
      if (context?.state === 'suspended') void context.resume().catch(() => {})
    } catch {
      // Retried on the next gesture.
    }
  }

  return {
    unlock() {
      unlocked = true
      ensure()
    },
    play(cue) {
      if (!unlocked) return
      const { notes, vibrate } = CUES[cue]
      try {
        if (context && context.state === 'running') {
          const start = context.currentTime
          for (const note of notes) {
            const oscillator = context.createOscillator()
            const gain = context.createGain()
            oscillator.type = 'sine'
            oscillator.frequency.setValueAtTime(note.hz, start + note.at)
            gain.gain.setValueAtTime(0.0001, start + note.at)
            gain.gain.linearRampToValueAtTime(VOLUME, start + note.at + 0.02)
            gain.gain.exponentialRampToValueAtTime(0.0001, start + note.at + NOTE_SECONDS)
            oscillator.connect(gain)
            gain.connect(context.destination)
            oscillator.start(start + note.at)
            sounding.add(oscillator)
            oscillator.onended = () => sounding.delete(oscillator)
            oscillator.stop(start + note.at + NOTE_SECONDS + 0.02)
          }
        }
      } catch {
        // No sound is better than a broken room.
      }
      try {
        env.vibrate?.(vibrate)
      } catch {
        // Vibration is optional.
      }
    },
    stop() {
      for (const oscillator of sounding) {
        try {
          oscillator.stop(context?.currentTime ?? 0)
        } catch {
          // Already stopped.
        }
      }
      sounding.clear()
      try {
        env.vibrate?.(0)
      } catch {
        // Vibration is optional.
      }
    },
    dispose() {
      unlocked = false
      const closing = context
      context = null
      try {
        void closing?.close().catch(() => {})
      } catch {
        // Already closed.
      }
    },
  }
}
