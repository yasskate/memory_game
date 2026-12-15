import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MISMATCH_DELAY_MS, type GameCard } from '@memory-game/game'
import useGame from './useGame'

let now = 1000

const advance = (ms: number) => {
  act(() => {
    now += ms
    vi.advanceTimersByTime(ms)
  })
}

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

type Hook = ReturnType<typeof renderHook<ReturnType<typeof useGame>, unknown>>

const pairOf = (cards: GameCard[], pairId: number) => cards.filter(card => card.pairId === pairId)
const firstPair = (hook: Hook) => pairOf(hook.result.current.cards, hook.result.current.cards[0].pairId)
const mismatchPair = (hook: Hook): [GameCard, GameCard] => {
  const [a] = hook.result.current.cards
  const b = hook.result.current.cards.find(card => card.pairId !== a.pairId)!
  return [a, b]
}
const select = (hook: Hook, id: string) => act(() => hook.result.current.selectCard(id))

const winGame = (hook: Hook) => {
  const pairIds = [...new Set(hook.result.current.cards.map(card => card.pairId))]
  for (const pairId of pairIds) {
    const [a, b] = pairOf(hook.result.current.cards, pairId)
    select(hook, a.id)
    select(hook, b.id)
  }
}

describe('useGame clock and turn feedback', () => {
  beforeEach(() => {
    now = 1000
    vi.useFakeTimers()
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'visibilityState')
  })

  it('starts at zero seconds with initial feedback and no timers running', () => {
    const hook = renderHook(() => useGame())
    expect(hook.result.current.elapsedSeconds).toBe(0)
    expect(hook.result.current.turnFeedback).toBe('initial')
    advance(5000)
    expect(hook.result.current.elapsedSeconds).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts the clock at the first valid flip and updates every second', () => {
    const hook = renderHook(() => useGame())
    advance(7000)
    select(hook, firstPair(hook)[0].id)
    expect(hook.result.current.elapsedSeconds).toBe(0)
    advance(1000)
    expect(hook.result.current.elapsedSeconds).toBe(1)
    advance(2400)
    expect(hook.result.current.elapsedSeconds).toBe(3)
  })

  it('does not start the clock for an invalid id', () => {
    const hook = renderHook(() => useGame())
    select(hook, 'does-not-exist')
    advance(5000)
    expect(hook.result.current.elapsedSeconds).toBe(0)
    expect(hook.result.current.turnFeedback).toBe('initial')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores re-selecting a face-up card without changing time or feedback', () => {
    const hook = renderHook(() => useGame())
    const [a] = firstPair(hook)
    select(hook, a.id)
    advance(2000)
    select(hook, a.id)
    advance(1000)
    expect(hook.result.current.elapsedSeconds).toBe(3)
    expect(hook.result.current.turnFeedback).toBe('none')
  })

  it('does not start the clock for a flip during resolving, nor change feedback', () => {
    const hook = renderHook(() => useGame())
    const [a, b] = mismatchPair(hook)
    select(hook, a.id)
    select(hook, b.id)
    expect(hook.result.current.status).toBe('resolving')
    const third = hook.result.current.cards.find(card => !card.isFaceUp)!
    select(hook, third.id)
    expect(hook.result.current.turnFeedback).toBe('mismatch')
    expect(hook.result.current.cards.find(card => card.id === third.id)!.isFaceUp).toBe(false)
  })

  it('reports match feedback after a matching second flip', () => {
    const hook = renderHook(() => useGame())
    const [a, b] = firstPair(hook)
    select(hook, a.id)
    expect(hook.result.current.turnFeedback).toBe('none')
    select(hook, b.id)
    expect(hook.result.current.turnFeedback).toBe('match')
  })

  it('reports mismatch feedback and keeps it after the mismatch resolves', () => {
    const hook = renderHook(() => useGame())
    const [a, b] = mismatchPair(hook)
    select(hook, a.id)
    select(hook, b.id)
    expect(hook.result.current.turnFeedback).toBe('mismatch')
    advance(MISMATCH_DELAY_MS)
    expect(hook.result.current.status).toBe('playing')
    expect(hook.result.current.turnFeedback).toBe('mismatch')
  })

  it('clears feedback on the next first flip so two equal results are two transitions', () => {
    const hook = renderHook(() => useGame())
    const seen: string[] = []
    const record = () => seen.push(hook.result.current.turnFeedback)
    const [p0, p1] = [...new Set(hook.result.current.cards.map(card => card.pairId))]
    const [a, b] = pairOf(hook.result.current.cards, p0)
    const [c, d] = pairOf(hook.result.current.cards, p1)
    select(hook, a.id)
    select(hook, b.id)
    record()
    select(hook, c.id)
    record()
    select(hook, d.id)
    record()
    expect(seen).toEqual(['match', 'none', 'match'])
  })

  it('counts hidden-tab time and refreshes immediately when the tab becomes visible', () => {
    const hook = renderHook(() => useGame())
    select(hook, firstPair(hook)[0].id)
    setHidden(true)
    now += 30000 // timers are throttled while hidden: no interval tick fires
    expect(hook.result.current.elapsedSeconds).toBe(0)
    setHidden(false)
    expect(hook.result.current.elapsedSeconds).toBe(30)
  })

  it('freezes at the winning flip, between ticks', () => {
    const hook = renderHook(() => useGame())
    const pairIds = [...new Set(hook.result.current.cards.map(card => card.pairId))]
    const last = pairIds.pop()!
    for (const pairId of pairIds) {
      const [a, b] = pairOf(hook.result.current.cards, pairId)
      select(hook, a.id)
      select(hook, b.id)
    }
    const [a, b] = pairOf(hook.result.current.cards, last)
    select(hook, a.id)
    advance(3900) // the last interval tick (3.75 s) still displays 3
    expect(hook.result.current.elapsedSeconds).toBe(3)
    now += 400 // 4.3 s: crosses a whole second without any interval tick firing
    select(hook, b.id)
    expect(hook.result.current.status).toBe('won')
    expect(hook.result.current.turnFeedback).toBe('none')
    expect(hook.result.current.elapsedSeconds).toBe(4)
    advance(60000)
    expect(hook.result.current.elapsedSeconds).toBe(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resets clock and feedback on restart', () => {
    const hook = renderHook(() => useGame())
    const [a, b] = firstPair(hook)
    select(hook, a.id)
    select(hook, b.id)
    advance(3000)
    act(() => hook.result.current.restart())
    expect(hook.result.current.elapsedSeconds).toBe(0)
    expect(hook.result.current.turnFeedback).toBe('initial')
    advance(5000)
    expect(hook.result.current.elapsedSeconds).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resets on a real difficulty change but not when choosing the same one', () => {
    const hook = renderHook(() => useGame())
    select(hook, firstPair(hook)[0].id)
    advance(3000)
    act(() => hook.result.current.changeDifficulty(hook.result.current.difficulty))
    expect(hook.result.current.elapsedSeconds).toBe(3)
    expect(hook.result.current.turnFeedback).toBe('none')
    act(() => hook.result.current.changeDifficulty('easy'))
    expect(hook.result.current.difficulty).toBe('easy')
    expect(hook.result.current.elapsedSeconds).toBe(0)
    expect(hook.result.current.turnFeedback).toBe('initial')
    advance(2000)
    expect(hook.result.current.elapsedSeconds).toBe(0)
  })

  it('cleans up the interval, the listener and the mismatch timeout on unmount', () => {
    const removeSpy = vi.spyOn(document, 'removeEventListener')
    const hook = renderHook(() => useGame())
    const [a, b] = mismatchPair(hook)
    select(hook, a.id)
    select(hook, b.id)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    hook.unmount()
    vi.advanceTimersByTime(1) // flush React's own one-shot scheduler timer
    expect(vi.getTimerCount()).toBe(0)
    expect(removeSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  })

  it('clears the mismatch timeout when a new game starts', () => {
    const hook = renderHook(() => useGame())
    const [a, b] = mismatchPair(hook)
    select(hook, a.id)
    select(hook, b.id)
    act(() => hook.result.current.restart())
    vi.advanceTimersByTime(1) // flush React's own one-shot scheduler timer
    expect(vi.getTimerCount()).toBe(0)
    expect(hook.result.current.status).toBe('playing')
  })

  it('does not write progress to localStorage on clock updates', () => {
    const hook = renderHook(() => useGame())
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    select(hook, firstPair(hook)[0].id)
    advance(10000)
    expect(hook.result.current.elapsedSeconds).toBe(10)
    expect(setItem).not.toHaveBeenCalled()
  })

  it('keeps the best result after winning and starting again', () => {
    const hook = renderHook(() => useGame())
    winGame(hook)
    expect(hook.result.current.status).toBe('won')
    act(() => hook.result.current.restart())
    expect(hook.result.current.bestMoves[hook.result.current.difficulty]).not.toBeNull()
  })
})
