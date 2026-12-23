import { describe, expect, it, vi } from 'vitest'
import { createFeedbackPlayer, type AudioContextLike } from './feedback'

const fakeContext = (overrides: Partial<AudioContextLike> = {}) => {
  const tones: number[] = []
  const oscillators: { stop: ReturnType<typeof vi.fn>; onended: (() => void) | null }[] = []
  const context = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: () => ({ gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }),
    createOscillator: () => {
      const oscillator = {
        frequency: { setValueAtTime: (hz: number) => void tones.push(hz) },
        type: 'sine',
        connect() {},
        start() {},
        stop: vi.fn(),
        onended: null as (() => void) | null,
      }
      oscillators.push(oscillator)
      return oscillator
    },
    ...overrides,
  } as unknown as AudioContextLike
  return { context, tones, oscillators }
}

describe('feedback player', () => {
  it('stays silent until a user gesture unlocked the audio, then plays a distinct cue for each event', () => {
    const { context, tones } = fakeContext()
    const factory = vi.fn(() => context)
    const player = createFeedbackPlayer({ audioContext: factory, vibrate: null })
    player.play('turn')
    expect(factory).not.toHaveBeenCalled()
    expect(tones).toEqual([])
    player.unlock()
    const heard = (cue: 'pause' | 'offer' | 'turn') => {
      tones.length = 0
      player.play(cue)
      return [...tones]
    }
    const [pause, offer, turn] = [heard('pause'), heard('offer'), heard('turn')]
    expect(new Set([pause.join(), offer.join(), turn.join()]).size).toBe(3)
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('vibrates briefly after unlocking, where the browser can', () => {
    const vibrate = vi.fn((_pattern: number | number[]) => true)
    const player = createFeedbackPlayer({ audioContext: () => fakeContext().context, vibrate })
    player.play('pause')
    expect(vibrate).not.toHaveBeenCalled()
    player.unlock()
    player.play('pause')
    expect(vibrate).toHaveBeenCalledTimes(1)
    expect(vibrate.mock.calls[0]?.[0]).toBeTruthy()
  })

  it('swallows every failure: no AudioContext, a rejected resume, a throwing node, a throwing vibrate', async () => {
    const player = createFeedbackPlayer({ audioContext: () => null, vibrate: () => { throw new Error('no') } })
    player.unlock()
    expect(() => player.play('offer')).not.toThrow()

    const rejected = fakeContext({ state: 'suspended', resume: vi.fn(() => Promise.reject(new Error('blocked'))) })
    const second = createFeedbackPlayer({ audioContext: () => rejected.context, vibrate: null })
    second.unlock()
    expect(() => second.play('turn')).not.toThrow()
    await Promise.resolve()

    const broken = fakeContext({ createOscillator: () => { throw new Error('boom') } })
    const third = createFeedbackPlayer({ audioContext: () => broken.context, vibrate: null })
    third.unlock()
    expect(() => third.play('turn')).not.toThrow()

    const throwing = createFeedbackPlayer({ audioContext: () => { throw new Error('nope') }, vibrate: null })
    expect(() => throwing.unlock()).not.toThrow()
  })

  it('does not build the audio from a cue when the first gesture failed to', () => {
    const { context } = fakeContext()
    const factory = vi.fn().mockImplementationOnce(() => { throw new Error('nope') }).mockImplementation(() => context)
    const player = createFeedbackPlayer({ audioContext: factory, vibrate: null })
    player.unlock()
    player.play('turn')
    expect(factory).toHaveBeenCalledTimes(1)
    player.unlock()
    expect(factory).toHaveBeenCalledTimes(2)
  })

  it('does not resume a suspended context from a cue, only from the next gesture', () => {
    const { context, tones } = fakeContext()
    const player = createFeedbackPlayer({ audioContext: () => context, vibrate: null })
    player.unlock()
    ;(context as unknown as { state: string }).state = 'suspended'
    ;(context.resume as ReturnType<typeof vi.fn>).mockClear()
    player.play('turn')
    expect(context.resume).not.toHaveBeenCalled()
    expect(tones).toEqual([])
    player.unlock()
    expect(context.resume).toHaveBeenCalledTimes(1)
  })

  it('closes the context on dispose', () => {
    const { context } = fakeContext()
    const player = createFeedbackPlayer({ audioContext: () => context, vibrate: null })
    player.unlock()
    player.dispose()
    expect(context.close).toHaveBeenCalled()
    expect(() => player.play('turn')).not.toThrow()
  })

  it('stops a cue in progress and its vibration, swallowing errors', () => {
    const vibrate = vi.fn((_pattern: number | number[]) => true)
    const { context, oscillators } = fakeContext()
    const player = createFeedbackPlayer({ audioContext: () => context, vibrate })
    player.unlock()
    player.play('pause')
    expect(oscillators.length).toBeGreaterThan(0)
    const stopsBefore = oscillators.map(oscillator => oscillator.stop.mock.calls.length)
    player.stop()
    oscillators.forEach((oscillator, i) => expect(oscillator.stop.mock.calls.length).toBe(stopsBefore[i]! + 1))
    expect(vibrate).toHaveBeenLastCalledWith(0)
    // A source that already ended is forgotten, and a failing stop or vibrate is harmless.
    oscillators.forEach(oscillator => oscillator.onended?.())
    const throwing = createFeedbackPlayer({ audioContext: () => fakeContext({ createOscillator: () => { throw new Error('x') } }).context, vibrate: () => { throw new Error('y') } })
    throwing.unlock()
    expect(() => throwing.stop()).not.toThrow()
  })

  it('keeps a context whose resume throws synchronously: it is retried on the next gesture and closed on dispose', () => {
    const { context } = fakeContext({ state: 'suspended', resume: vi.fn(() => { throw new Error('sync') }) })
    const factory = vi.fn(() => context)
    const player = createFeedbackPlayer({ audioContext: factory, vibrate: null })
    expect(() => player.unlock()).not.toThrow()
    expect(() => player.unlock()).not.toThrow()
    expect(factory).toHaveBeenCalledTimes(1)
    expect(context.resume).toHaveBeenCalledTimes(2)
    player.dispose()
    expect(context.close).toHaveBeenCalledTimes(1)
  })
})
