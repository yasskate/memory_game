import type { RoomView } from '@memory-game/game'
import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { FeedbackPlayer } from './utils/feedback'
import { SOUND_STORAGE_KEY } from './utils/progressStorage'
import { mountRoom, NEXT_ID, OFFER_ID, roomView, SERVER_NOW } from './test/versusRoom'

const at = (seconds: number) => new Date(Date.parse(SERVER_NOW) + seconds * 1000).toISOString()
const away: RoomView['players'] = [
  { seat: 0, nickname: 'Ana', isGuest: true, moves: 0, pairs: 0, connected: true },
  { seat: 1, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: false },
]
const paused = (version: number, turn: 0 | 1 = 0) => roomView({ version, turn, phase: 'paused', players: away, deadlines: { absentSeat: 1, graceEndsAt: at(60) } })
const offer = (version: number, by: 0 | 1, offerId = OFFER_ID) =>
  roomView({ version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 }, rematch: { state: 'offered', offeredBy: by, offerId }, deadlines: { rematchExpiresAt: at(30) } })

const player = () => ({ play: vi.fn(), unlock: vi.fn(), dispose: vi.fn(), stop: vi.fn() }) as unknown as FeedbackPlayer & Record<'play' | 'unlock' | 'dispose' | 'stop', Mock>

/** Mounts a room whose first snapshot was already delivered (and so makes no sound). */
const mount = async (first: RoomView, feedbackPlayer = player()) => {
  const view = await mountRoom('es', first, undefined, { feedbackPlayer })
  return { ...view, feedbackPlayer }
}

afterEach(() => vi.useRealTimers())

describe('sound cues', () => {
  it('stays silent on the first snapshot, even when it is my turn or a pause or an offer', async () => {
    for (const first of [roomView({ turn: 0 }), paused(1), offer(1, 1)]) {
      const { feedbackPlayer, unmount } = await mount(first)
      expect(feedbackPlayer.play).not.toHaveBeenCalled()
      unmount()
    }
  })

  it('cues a pause once, not on later snapshots of the same pause', async () => {
    const { push, feedbackPlayer } = await mount(roomView({ turn: 1 }))
    push(paused(2, 1))
    push(paused(3, 1))
    expect(feedbackPlayer.play.mock.calls).toEqual([['pause']])
  })

  it('cues a new incoming offer once per offerId, never for my own offer', async () => {
    const { push, feedbackPlayer } = await mount(roomView({ version: 1, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 } }))
    push(offer(2, 0))
    expect(feedbackPlayer.play).not.toHaveBeenCalled()
    push(offer(3, 1))
    push(offer(4, 1))
    expect(feedbackPlayer.play.mock.calls).toEqual([['offer']])
    push(offer(5, 1, '11111111-3c1c-4d52-8d5f-0c8e9b1a2b3e'))
    expect(feedbackPlayer.play.mock.calls).toEqual([['offer'], ['offer']])
  })

  it('cues when the turn really becomes mine, and not for a repeat, a kept turn or a resumed pause', async () => {
    const { push, feedbackPlayer } = await mount(roomView({ turn: 1 }))
    push(roomView({ version: 2, turn: 0 }))
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn']])
    push(roomView({ version: 3, turn: 0 })) // a pair found: the turn is kept
    push(paused(4, 0))
    push(roomView({ version: 5, turn: 0 })) // resumed
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn'], ['pause']])
  })

  it('cues the start of a match where I begin, after the waiting phase', async () => {
    const { push, feedbackPlayer } = await mount(roomView({ phase: 'waiting', board: [] }))
    push(roomView({ version: 2, turn: 0 }))
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn']])
  })

  it('cues the first turn of a rematch successor when it is mine', async () => {
    const { push, feedbackPlayer } = await mount(
      roomView({ phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 }, rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } } }),
    )
    push(roomView({ matchId: NEXT_ID, code: 'zzzzzzzzzz', version: 1, turn: 0 }))
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn']])
  })

  it('does not cue on the first snapshot after a reconnection', async () => {
    const { socket, feedbackPlayer } = await mount(roomView({ turn: 1 }))
    act(() => socket.drop())
    act(() => socket.open())
    await act(async () => {})
    socket.emitsOf('room:join').at(-1)!.ack!({ ok: true, seat: 0 })
    await act(async () => {})
    act(() => socket.serverEmit('room:state', roomView({ version: 2, turn: 0 })))
    expect(feedbackPlayer.play).not.toHaveBeenCalled()
  })

  it('unlocks the audio on user gestures, and releases it on unmount', async () => {
    const { feedbackPlayer, unmount } = await mount(roomView())
    expect(feedbackPlayer.unlock).not.toHaveBeenCalled()
    fireEvent.pointerDown(document.body)
    fireEvent.keyDown(document.body, { key: 'a' })
    // Every gesture may create or resume the audio (it can fail or be suspended later); cues never do.
    expect(feedbackPlayer.unlock).toHaveBeenCalledTimes(2)
    unmount()
    expect(feedbackPlayer.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('sound toggle', () => {
  it('is a 44px-class button named "Sonido", pressed by default, with its state in text', async () => {
    await mount(roomView())
    const toggle = screen.getByRole('button', { name: 'Sonido' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveAccessibleDescription('activado')
  })

  it('mutes, says so, keeps the choice in storage and stops the cues', async () => {
    const user = userEvent.setup()
    const { push, feedbackPlayer } = await mount(roomView({ turn: 1 }))
    await user.click(screen.getByRole('button', { name: 'Sonido' }))
    const toggle = screen.getByRole('button', { name: 'Sonido' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveAccessibleDescription('silenciado')
    expect(window.localStorage.getItem(SOUND_STORAGE_KEY)).toBe('off')
    push(paused(2, 1))
    expect(feedbackPlayer.play).not.toHaveBeenCalled()
  })

  it('starts muted when the stored choice says so, and is in English too', async () => {
    window.localStorage.setItem(SOUND_STORAGE_KEY, 'off')
    const feedbackPlayer = player()
    const { push } = await mountRoom('en', roomView({ turn: 1 }), undefined, { feedbackPlayer })
    expect(screen.getByRole('button', { name: 'Sound' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Sound' })).toHaveAccessibleDescription('off')
    push(paused(2, 1))
    expect(feedbackPlayer.play).not.toHaveBeenCalled()
  })
})

describe('review fixes', () => {
  it('the snapshot after a reconnection at the same version is consumed, so the next real change still sounds', async () => {
    const { socket, push, feedbackPlayer } = await mount(roomView({ turn: 1 }))
    act(() => socket.drop())
    act(() => socket.open())
    await act(async () => {})
    socket.emitsOf('room:join').at(-1)!.ack!({ ok: true, seat: 0 })
    await act(async () => {})
    act(() => socket.serverEmit('room:state', roomView({ version: 1, turn: 1 }))) // the same version again
    push(roomView({ version: 2, turn: 0 }))
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn']])
  })

  it('does not lose the first turn of a successor when "accepted" and the successor arrive in one batch', async () => {
    const done = { phase: 'finished' as const, result: { kind: 'draw' as const }, summary: { durationMs: 1, totalMoves: 1 } }
    const { socket, feedbackPlayer } = await mount(roomView({ ...done, version: 1 }))
    act(() => {
      socket.serverEmit('room:state', roomView({ ...done, version: 2, rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } } }))
      socket.serverEmit('room:state', roomView({ matchId: NEXT_ID, code: 'zzzzzzzzzz', version: 1, turn: 0 }))
    })
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn']])
  })

  it('does not lose a short pause or an offer between renders', async () => {
    const first = await mount(roomView({ turn: 1 }))
    act(() => {
      first.socket.serverEmit('room:state', paused(2, 1))
      first.socket.serverEmit('room:state', roomView({ version: 3, turn: 1 }))
    })
    expect(first.feedbackPlayer.play.mock.calls).toEqual([['pause']])
    first.unmount()
    const second = await mount(roomView({ version: 1, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 } }))
    act(() => {
      second.socket.serverEmit('room:state', offer(2, 1))
      second.socket.serverEmit('room:state', roomView({ version: 3, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 }, rematch: { state: 'rejected' } }))
    })
    expect(second.feedbackPlayer.play.mock.calls).toEqual([['offer']])
  })

  it('drops a cue of the old match when the successor starts in the same batch', async () => {
    const done = { phase: 'finished' as const, result: { kind: 'draw' as const }, summary: { durationMs: 1, totalMoves: 1 } }
    const { socket, feedbackPlayer } = await mount(roomView({ ...done, version: 1 }))
    act(() => {
      socket.serverEmit('room:state', offer(2, 1))
      socket.serverEmit('room:state', roomView({ ...done, version: 3, rematch: { state: 'accepted', next: { matchId: NEXT_ID, code: 'zzzzzzzzzz' } } }))
      socket.serverEmit('room:state', roomView({ matchId: NEXT_ID, code: 'zzzzzzzzzz', version: 1, turn: 0 }))
    })
    expect(feedbackPlayer.play.mock.calls).toEqual([['turn']])
  })

  it('muting stops what is sounding, and unmuting does not', async () => {
    const { feedbackPlayer } = await mount(roomView())
    fireEvent.click(screen.getByRole('button', { name: 'Sonido' }))
    expect(feedbackPlayer.stop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Sonido' }))
    expect(feedbackPlayer.stop).toHaveBeenCalledTimes(1)
  })

  describe('the mute setting counts when the cue is received', () => {
    const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Sonido' }))

    it('a cue received while muted does not play after unmuting in the same batch', async () => {
      const { socket, feedbackPlayer } = await mount(roomView({ turn: 1 }))
      act(() => {
        toggle()
        socket.serverEmit('room:state', paused(2, 1))
        toggle()
      })
      expect(feedbackPlayer.play).not.toHaveBeenCalled()
    })

    it('a cue received while on does not play once the player mutes in the same batch', async () => {
      const { socket, feedbackPlayer } = await mount(roomView({ turn: 1 }))
      act(() => {
        socket.serverEmit('room:state', paused(2, 1))
        toggle()
      })
      expect(feedbackPlayer.play).not.toHaveBeenCalled()
    })

    it('unmuting and muting again before a cue arrives plays nothing', async () => {
      window.localStorage.setItem(SOUND_STORAGE_KEY, 'off')
      const { socket, feedbackPlayer } = await mount(roomView({ turn: 1 }))
      act(() => {
        toggle()
        toggle()
        socket.serverEmit('room:state', paused(2, 1))
      })
      expect(feedbackPlayer.play).not.toHaveBeenCalled()
    })
  })
})
