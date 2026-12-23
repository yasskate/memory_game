import { FLIP_ACK_TIMEOUT_MS, MOVED_RETRY_HARD_CAP_MS, MOVED_RETRY_MAX_MS, VERSION_RETRY_INTERVAL_MS, VERSION_RETRY_MAX_MS, type RoomView } from '@memory-game/game'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVersusSocket } from '../versus/socketClient'
import { FakeSocket } from '../test/fakeSocket'
import { useVersusGame } from './useVersusGame'

const A = '5f0a4f0e-3c1c-4d52-8d5f-0c8e9b1a2b3c'
const B = '9a1b2c3d-4e5f-4a6b-8c7d-1e2f3a4b5c6d'
const OFFER = '0b1c2d3e-4f5a-4b6c-9d7e-2f3a4b5c6d7e'
const NOW = Date.parse('2026-12-15T12:00:00.000Z')

const view = (overrides: Partial<RoomView> = {}): RoomView => ({
  matchId: A,
  code: 'aB3dE6gH9k',
  difficulty: 'easy',
  phase: 'playing',
  cancelReason: null,
  forfeitCause: null,
  startBlockedReason: null,
  board: Array.from({ length: 16 }, () => ({ state: 'down' as const })),
  players: [
    { seat: 0, nickname: 'Zorro', isGuest: true, moves: 0, pairs: 0, connected: true },
    { seat: 1, nickname: 'Lince', isGuest: true, moves: 0, pairs: 0, connected: true },
  ],
  turn: 0,
  you: 0,
  result: null,
  summary: null,
  deadlines: {},
  rematch: { state: 'none' },
  serverNow: new Date(NOW).toISOString(),
  version: 1,
  ...overrides,
})

const setup = () => {
  const socket = new FakeSocket()
  const hook = renderHook(() => useVersusGame({ socket }))
  return { socket, ...hook }
}

const connected = () => {
  const ctx = setup()
  act(() => ctx.socket.open())
  return ctx
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useVersusGame', () => {
  it('is inert without a socket (solo without API)', () => {
    const { result } = renderHook(() => useVersusGame({ socket: null }))
    expect(result.current.connection).toBe('idle')
    expect(result.current.room).toBeNull()
    expect(result.current.phase).toBeNull()
  })

  it('connects on mount and rebuilds its state only from room:state', () => {
    const { socket, result } = setup()
    expect(socket.connectCalls).toBe(1)
    expect(result.current.connection).toBe('connecting')
    act(() => socket.open())
    expect(result.current.connection).toBe('connected')
    act(() => socket.serverEmit('room:state', view({ turn: 1 })))
    expect(result.current.room?.matchId).toBe(A)
    expect(result.current.phase).toBe('playing')
    expect(result.current.myTurn).toBe(false)
    act(() => socket.serverEmit('room:state', view({ turn: 0, version: 2 })))
    expect(result.current.myTurn).toBe(true)
  })

  it('myTurn is false unless the match is being played', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ phase: 'resolving' })))
    expect(result.current.myTurn).toBe(false)
    act(() => socket.serverEmit('room:state', view({ phase: 'paused', version: 2 })))
    expect(result.current.myTurn).toBe(false)
  })

  it('notes a declined offer of mine when the states are received, even in one batch, and nothing else', () => {
    const finishedView = (version: number, rematch: RoomView['rematch'], matchId = A) =>
      view({ matchId, version, phase: 'finished', result: { kind: 'draw' }, summary: { durationMs: 1, totalMoves: 1 }, rematch, deadlines: { rematchExpiresAt: new Date(NOW + 30_000).toISOString() } })
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', finishedView(1, { state: 'none' })))
    act(() => {
      socket.serverEmit('room:state', finishedView(2, { state: 'offered', offeredBy: 0, offerId: OFFER }))
      socket.serverEmit('room:state', finishedView(3, { state: 'rejected' }))
    })
    expect(result.current.rematchRejectedMine).toEqual({ matchId: A, at: NOW })
    // A rejection of the rival's offer is not mine.
    act(() => socket.serverEmit('room:state', finishedView(1, { state: 'offered', offeredBy: 1, offerId: OFFER }, B)))
    act(() => socket.serverEmit('room:state', finishedView(2, { state: 'rejected' }, B)))
    expect(result.current.rematchRejectedMine).toEqual({ matchId: A, at: NOW })
  })

  it('ignores invalid payloads', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', { matchId: 'nope' }))
    expect(result.current.room).toBeNull()
  })

  it('ignores a stale or repeated version of the same match', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ version: 5, turn: 1 })))
    act(() => socket.serverEmit('room:state', view({ version: 4, turn: 0 })))
    expect(result.current.room?.version).toBe(5)
    act(() => socket.serverEmit('room:state', view({ version: 5, turn: 0 })))
    expect(result.current.room?.turn).toBe(1)
  })

  it('accepts a successor match even though its version restarts', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ version: 40 })))
    act(() => {
      void result.current.join('zY9xW8vU7t')
    })
    act(() => socket.serverEmit('room:state', view({ matchId: B, code: 'zY9xW8vU7t', version: 1 })))
    expect(result.current.room?.matchId).toBe(B)
    expect(result.current.room?.version).toBe(1)
  })

  it('ignores late states of a match it already left behind', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ version: 40 })))
    act(() => {
      void result.current.join('zY9xW8vU7t')
    })
    act(() => socket.serverEmit('room:state', view({ matchId: B, code: 'zY9xW8vU7t', version: 1 })))
    act(() => socket.serverEmit('room:state', view({ version: 41 })))
    expect(result.current.room?.matchId).toBe(B)
  })

  it('follows an accepted rematch by joining the successor once', () => {
    const { socket, result } = connected()
    const next = { matchId: B, code: 'zY9xW8vU7t' }
    act(() => socket.serverEmit('room:state', view({ phase: 'finished', rematch: { state: 'accepted', next }, version: 9 })))
    expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'zY9xW8vU7t' }])
    expect(result.current.successor).toEqual(next)
    // The same view again (or rematch:started) must not join twice.
    act(() => socket.serverEmit('room:state', view({ phase: 'finished', rematch: { state: 'accepted', next }, version: 10 })))
    act(() => socket.serverEmit('rematch:started', { matchId: A, nextMatchId: B, code: 'zY9xW8vU7t' }))
    expect(socket.emitsOf('room:join')).toHaveLength(1)
  })

  it('rebuilds after a reconnection by joining again and taking the new state', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ version: 3 })))
    act(() => socket.drop())
    expect(result.current.connection).toBe('disconnected')
    act(() => socket.open())
    expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'aB3dE6gH9k' }])
    act(() => socket.serverEmit('room:state', view({ version: 7, turn: 1 })))
    expect(result.current.room?.version).toBe(7)
    expect(result.current.connection).toBe('connected')
  })

  it('never buffers game commands while disconnected', async () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view()))
    act(() => socket.drop())
    let flip: unknown
    let join: unknown
    await act(async () => {
      flip = await result.current.flip(3)
      join = await result.current.join('aB3dE6gH9k')
      await result.current.leave()
      await result.current.requestRematch()
    })
    expect(flip).toEqual({ ok: false, error: 'disconnected' })
    expect(join).toEqual({ ok: false, error: 'disconnected' })
    expect(socket.emitsOf('card:flip')).toHaveLength(0)
    expect(socket.emitsOf('room:leave')).toHaveLength(0)
    expect(socket.emitsOf('rematch:request')).toHaveLength(0)
    // Nothing is replayed on reconnection (only the rejoin).
    act(() => socket.open())
    expect(socket.emitted.filter(e => e.event !== 'room:join')).toHaveLength(0)
  })

  it('sends flips with the match id and tracks the pending flip until the ack', async () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view()))
    let outcome: unknown
    act(() => {
      void result.current.flip(3).then(r => (outcome = r))
    })
    expect(socket.emitsOf('card:flip')[0].payload).toEqual({ matchId: A, cardIndex: 3 })
    expect(result.current.pendingFlip).toBe(3)
    // A second flip while one is in flight is not sent.
    await act(async () => {
      expect(await result.current.flip(4)).toEqual({ ok: false, error: 'pending' })
    })
    expect(socket.emitsOf('card:flip')).toHaveLength(1)
    await act(async () => socket.emitsOf('card:flip')[0].ack?.({ ok: true }))
    expect(result.current.pendingFlip).toBeNull()
    expect(outcome).toEqual({ ok: true })
  })

  it('clears the pending flip when the ack is lost and ignores a late ack', async () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view()))
    let outcome: unknown
    act(() => {
      void result.current.flip(3).then(r => (outcome = r))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FLIP_ACK_TIMEOUT_MS)
    })
    expect(result.current.pendingFlip).toBeNull()
    expect(outcome).toEqual({ ok: false, error: 'timeout' })
    await act(async () => socket.emitsOf('card:flip')[0].ack?.({ ok: true }))
    expect(outcome).toEqual({ ok: false, error: 'timeout' })
    // A new flip is possible.
    act(() => {
      void result.current.flip(5)
    })
    expect(result.current.pendingFlip).toBe(5)
  })

  it('clears the pending flip on disconnect', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view()))
    act(() => {
      void result.current.flip(2)
    })
    act(() => socket.drop())
    expect(result.current.pendingFlip).toBeNull()
  })

  it('validates acks and surfaces rate limits and quotas', async () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view()))
    act(() => {
      void result.current.flip(1)
    })
    const limit = { kind: 'card-flip', max: 10, windowSeconds: 1 }
    await act(async () => socket.emitsOf('card:flip')[0].ack?.({ ok: false, error: 'rate-limited', limit, retryAfterSeconds: 1 }))
    expect(result.current.error).toEqual({ kind: 'rate-limited', limit, retryAfterSeconds: 1 })

    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    const quota = { kind: 'active-matches', max: 1 }
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'quota-exceeded', limit: quota }))
    expect(result.current.error).toEqual({ kind: 'quota-exceeded', limit: quota })
  })

  it('keeps asking, over a fresh connection, while the room is served by another process', async () => {
    const { socket, result } = connected()
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 2 }))
    // Not a failure: the client waits (recovering) and does not give the room up. The transport status is its own.
    expect(result.current.error).toBeNull()
    expect(result.current.recovering).toBe(true)
    expect(result.current.connection).toBe('connected')
    const connectsBefore = socket.connectCalls
    act(() => vi.advanceTimersByTime(2_000))
    expect(socket.disconnectCalls).toBeGreaterThanOrEqual(1)
    expect(socket.connectCalls).toBe(connectsBefore + 1)
    // The new connection joins the wanted room again, and the answer finally comes.
    act(() => socket.open())
    expect(socket.emitsOf('room:join')).toHaveLength(2)
    await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: true, seat: 1 }))
    act(() => socket.serverEmit('room:state', view()))
    expect(result.current.room?.code).toBe('aB3dE6gH9k')
    expect(result.current.connection).toBe('connected')
    expect(result.current.recovering).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('does not disconnect a socket that already recovered by itself before the retry delay', async () => {
    const { socket, result } = connected()
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 5 }))
    // The transport drops and comes back on its own, and that join works.
    act(() => socket.drop())
    act(() => socket.open())
    // It waits for the server's minimum (5 s) before asking again.
    act(() => vi.advanceTimersByTime(5_000))
    await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: true, seat: 1 }))
    act(() => vi.advanceTimersByTime(60_000))
    expect(socket.disconnectCalls).toBe(0)
    expect(result.current.recovering).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('ends in join-failed at the deadline even when no further answer ever arrives', async () => {
    const { socket, result } = connected()
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 5 }))
    // The forced reconnection never gets through: the transport stays unavailable.
    act(() => vi.advanceTimersByTime(5_000))
    act(() => socket.refuse())
    expect(result.current.error).toBeNull()
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    expect(result.current.error).toEqual({ kind: 'join-failed', error: 'moved' })
    expect(result.current.recovering).toBe(false)
  })

  it('leaving during the retry delay stops the recovery and keeps the transport status', async () => {
    const { socket, result } = connected()
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 5 }))
    await act(async () => {
      void result.current.leave()
    })
    expect(result.current.recovering).toBe(false)
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    expect(socket.disconnectCalls).toBe(0)
    expect(result.current.error).toBeNull()
    expect(result.current.connection).toBe('connected')
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: true, seat: 0 }))
    expect(result.current.connection).toBe('connected')
  })

  const movedJoin = async (socket: ReturnType<typeof setup>['socket'], result: ReturnType<typeof setup>['result'], retryAfterSeconds = 1) => {
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds }))
  }

  it('keeps retrying inside the recovery when later joins only time out, until one succeeds', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result)
    for (let round = 1; round <= 4; round++) {
      act(() => vi.advanceTimersByTime(10_000)) // the forced reconnection
      act(() => socket.open())
      expect(socket.emitsOf('room:join')).toHaveLength(round + 1)
      await act(async () => vi.advanceTimersByTimeAsync(10_000)) // the ack never comes
      expect(result.current.error).toBeNull()
      expect(result.current.recovering).toBe(true)
    }
    act(() => vi.advanceTimersByTime(10_000))
    act(() => socket.open())
    await act(async () => socket.emitsOf('room:join')[5].ack?.({ ok: true, seat: 0 }))
    expect(result.current.error).toBeNull()
    expect(result.current.recovering).toBe(false)
  })

  it('after the deadline a late moved answer or a natural reconnect does not start a new wait', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result)
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    expect(result.current.error).toEqual({ kind: 'join-failed', error: 'moved' })
    const disconnects = socket.disconnectCalls
    // The transport comes back by itself and the join is answered moved once more.
    act(() => socket.drop())
    act(() => socket.open())
    const joins = socket.emitsOf('room:join').length
    await act(async () => socket.emitsOf('room:join')[joins - 1].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 1 }))
    expect(result.current.recovering).toBe(false)
    expect(result.current.error).toEqual({ kind: 'join-failed', error: 'moved' })
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    expect(socket.disconnectCalls).toBe(disconnects)
    // Only an explicit join starts a new wait.
    act(() => {
      void result.current.join('aB3dE6gH9k')
    })
    await act(async () => socket.emitsOf('room:join').at(-1)?.ack?.({ ok: false, error: 'moved', retryAfterSeconds: 1 }))
    expect(result.current.recovering).toBe(true)
  })

  it('after the deadline a natural reconnect makes one join attempt and, if it gets no answer, stays failed without retrying', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result)
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    act(() => socket.drop())
    act(() => socket.open())
    expect(socket.emitsOf('room:join')).toHaveLength(2)
    expect(result.current.error).toEqual({ kind: 'join-failed', error: 'moved' })
    await act(async () => vi.advanceTimersByTimeAsync(10_000)) // the ack times out
    expect(result.current.error).toEqual({ kind: 'join-failed', error: 'moved' })
    await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000))
    expect(socket.emitsOf('room:join')).toHaveLength(2)
    expect(result.current.recovering).toBe(false)
  })

  it('after the deadline a late success clears the failure and puts the player in', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result)
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    act(() => socket.drop())
    act(() => socket.open())
    await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: true, seat: 0 }))
    act(() => socket.serverEmit('room:state', view({ phase: 'waiting' })))
    expect(result.current.error).toBeNull()
    expect(result.current.room?.code).toBe('aB3dE6gH9k')
  })

  it('a natural reconnect before the server minimum waits for it, but the minimum never exceeds 10 s', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result, 30)
    act(() => vi.advanceTimersByTime(1_000))
    act(() => socket.drop())
    act(() => socket.open())
    act(() => vi.advanceTimersByTime(8_000))
    expect(socket.emitsOf('room:join')).toHaveLength(1)
    act(() => vi.advanceTimersByTime(2_000))
    expect(socket.emitsOf('room:join')).toHaveLength(2)
  })

  it('a long hint only extends the deadline: the attempts keep coming every 10 s at most', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result, 150)
    let elapsed = 0
    for (let attempt = 2; attempt <= 3; attempt++) {
      act(() => vi.advanceTimersByTime(10_000))
      elapsed += 10_000
      act(() => socket.open())
      expect(socket.emitsOf('room:join')).toHaveLength(attempt)
      if (attempt === 2) await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 140 }))
    }
    // The live owner answers on the third connection, about 20 s in, well within a 60 s grace.
    await act(async () => socket.emitsOf('room:join')[2].ack?.({ ok: true, seat: 1 }))
    expect(elapsed).toBeLessThanOrEqual(20_000)
    expect(result.current.recovering).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('extends the deadline when the server says the owner can only be swept later, up to a hard cap', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result, 150)
    act(() => vi.advanceTimersByTime(100_000)) // past the usual 90 s
    expect(result.current.error).toBeNull()
    expect(result.current.recovering).toBe(true)
    act(() => vi.advanceTimersByTime(50_000)) // 150 s: the forced reconnection asks again
    act(() => socket.open())
    await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: true, seat: 0 }))
    expect(result.current.recovering).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('never waits past the hard cap, whatever the server says', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result, 900)
    act(() => vi.advanceTimersByTime(MOVED_RETRY_HARD_CAP_MS - 1_000))
    expect(result.current.error).toBeNull()
    act(() => vi.advanceTimersByTime(2_000))
    expect(result.current.error).toEqual({ kind: 'join-failed', error: 'moved' })
  })

  it('keeps a terminal handshake refusal after the original deadline', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result)
    act(() => vi.advanceTimersByTime(2_000))
    act(() => socket.refuse({ error: 'unauthorized' }))
    expect(result.current.error).toEqual({ kind: 'unauthorized' })
    expect(result.current.recovering).toBe(false)
    act(() => vi.advanceTimersByTime(MOVED_RETRY_MAX_MS))
    expect(result.current.error).toEqual({ kind: 'unauthorized' })
  })

  it('caps the wait between attempts at 10 s whatever the server hint says', async () => {
    const { socket, result } = connected()
    await movedJoin(socket, result, 30)
    act(() => vi.advanceTimersByTime(9_000))
    expect(socket.disconnectCalls).toBe(0)
    act(() => vi.advanceTimersByTime(1_000))
    expect(socket.disconnectCalls).toBe(1)
  })

  it('does not follow a late rematch:started when the player has already asked for another room', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ phase: 'finished' })))
    act(() => {
      void result.current.join('zY9xW8vU7t') // an explicit change of room
    })
    expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'zY9xW8vU7t' }])
    act(() => socket.serverEmit('rematch:started', { matchId: A, nextMatchId: B, code: 'qQ1wW2eE3r' }))
    // The successor of the room that was left is not joined: the player's last wish stands.
    expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'zY9xW8vU7t' }])
  })

  it('treats a malformed ack as invalid', async () => {
    const { socket, result } = connected()
    let outcome: unknown
    act(() => {
      void result.current.join('aB3dE6gH9k').then(r => (outcome = r))
    })
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ nonsense: true }))
    expect(outcome).toEqual({ ok: false, error: 'invalid' })
  })

  it('sends leave, rematch request and response for the current match', () => {
    const { socket, result } = connected()
    act(() =>
      socket.serverEmit(
        'room:state',
        view({
          phase: 'finished',
          rematch: { state: 'offered', offeredBy: 1, offerId: OFFER },
          deadlines: { rematchExpiresAt: '2026-12-15T12:00:30.000Z' },
        }),
      ),
    )
    act(() => {
      void result.current.requestRematch()
      void result.current.respondRematch(OFFER, true)
      void result.current.leave()
    })
    expect(socket.emitsOf('room:leave')[0].payload).toEqual({ matchId: A })
    expect(socket.emitsOf('rematch:request')[0].payload).toEqual({ matchId: A })
    expect(socket.emitsOf('rematch:respond')[0].payload).toEqual({ matchId: A, offerId: OFFER, accept: true })
  })

  it('computes the clock skew from serverNow', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view({ serverNow: new Date(NOW + 5000).toISOString() })))
    expect(result.current.clockSkewMs).toBe(5000)
    act(() => socket.serverEmit('room:state', view({ version: 2, serverNow: new Date(NOW - 2000).toISOString() })))
    expect(result.current.clockSkewMs).toBe(-2000)
  })

  it('reports an unauthorized handshake and stops reconnecting', () => {
    const { socket, result } = setup()
    act(() => socket.refuse({ error: 'unauthorized' }))
    expect(result.current.error).toEqual({ kind: 'unauthorized' })
    expect(socket.disconnectCalls).toBeGreaterThan(0)
  })

  it('reports a replaced connection and does not reconnect', () => {
    const { socket, result } = connected()
    act(() => socket.serverEmit('room:state', view()))
    act(() => socket.serverEmit('connection:replaced', { matchId: A }))
    expect(result.current.error).toEqual({ kind: 'replaced' })
    act(() => socket.drop('io server disconnect'))
    act(() => vi.advanceTimersByTime(VERSION_RETRY_INTERVAL_MS * 3))
    expect(socket.connectCalls).toBe(1)
  })

  it('maps closed switch and other handshake refusals', () => {
    const a = setup()
    act(() => a.socket.refuse({ error: 'unavailable' }))
    expect(a.result.current.error).toEqual({ kind: 'unavailable' })
    const b = setup()
    act(() => b.socket.refuse({ error: 'forbidden-origin' }))
    expect(b.result.current.error).toEqual({ kind: 'rejected', error: 'forbidden-origin' })
  })

  it('asks an old client to reload', () => {
    const { socket, result } = setup()
    act(() => socket.refuse({ error: 'version-unsupported', client: 'old' }))
    expect(result.current.error).toEqual({ kind: 'version', client: 'old' })
    expect(result.current.reloadRequired).toBe(true)
    act(() => vi.advanceTimersByTime(VERSION_RETRY_MAX_MS))
    expect(socket.connectCalls).toBe(1)
  })

  it('retries a new client every 15 s for at most 5 minutes, then gives up', () => {
    const { socket, result } = setup()
    act(() => socket.refuse({ error: 'version-unsupported', client: 'new' }))
    expect(result.current.error).toEqual({ kind: 'version', client: 'new', retrying: true })
    expect(result.current.reloadRequired).toBe(false)
    act(() => vi.advanceTimersByTime(VERSION_RETRY_INTERVAL_MS))
    expect(socket.connectCalls).toBe(2)
    for (let elapsed = VERSION_RETRY_INTERVAL_MS; elapsed < VERSION_RETRY_MAX_MS + VERSION_RETRY_INTERVAL_MS; elapsed += VERSION_RETRY_INTERVAL_MS) {
      act(() => socket.refuse({ error: 'version-unsupported', client: 'new' }))
      act(() => vi.advanceTimersByTime(VERSION_RETRY_INTERVAL_MS))
    }
    expect(result.current.error).toEqual({ kind: 'version', client: 'new', retrying: false })
    const calls = socket.connectCalls
    act(() => vi.advanceTimersByTime(VERSION_RETRY_INTERVAL_MS * 4))
    expect(socket.connectCalls).toBe(calls)
    expect(calls - 1).toBeLessThanOrEqual(VERSION_RETRY_MAX_MS / VERSION_RETRY_INTERVAL_MS)
  })

  it('a successful connection clears the error and the retries', () => {
    const { socket, result } = setup()
    act(() => socket.refuse({ error: 'version-unsupported', client: 'new' }))
    act(() => vi.advanceTimersByTime(VERSION_RETRY_INTERVAL_MS))
    act(() => socket.open())
    expect(result.current.error).toBeNull()
    act(() => vi.advanceTimersByTime(VERSION_RETRY_INTERVAL_MS * 3))
    expect(socket.connectCalls).toBe(2)
  })

  it('cleans up listeners, timers and the socket on unmount', () => {
    const { socket, result, unmount } = setup()
    act(() => socket.open())
    act(() => socket.serverEmit('room:state', view()))
    act(() => {
      void result.current.flip(1)
    })
    act(() => socket.drop())
    act(() => socket.refuse({ error: 'version-unsupported', client: 'new' }))
    unmount()
    expect(socket.listenerCount()).toBe(0)
    expect(socket.disconnectCalls).toBeGreaterThan(0)
    const calls = socket.connectCalls
    act(() => vi.advanceTimersByTime(VERSION_RETRY_MAX_MS))
    expect(socket.connectCalls).toBe(calls)
  })
  describe('review round 1', () => {
    const next = { matchId: B, code: 'zY9xW8vU7t' }
    const finishedWithSuccessor = (version = 9) =>
      view({ phase: 'finished', rematch: { state: 'accepted', next }, version })

    it('sends every command volatile, so a ping-expired transport drops it instead of replaying it later', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      socket.transportWritable = false // ping expired, `connected` still true
      let outcome: unknown
      act(() => {
        void result.current.flip(3).then(r => (outcome = r))
      })
      expect(socket.emitted).toHaveLength(0)
      expect(socket.dropped.map(d => d.event)).toEqual(['card:flip'])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FLIP_ACK_TIMEOUT_MS)
      })
      expect(outcome).toEqual({ ok: false, error: 'timeout' })
      expect(result.current.pendingFlip).toBeNull()
      // The connection comes back: the dropped flip is not replayed.
      socket.transportWritable = true
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitted.filter(e => e.event === 'card:flip')).toHaveLength(0)
      expect(socket.emitted.every(e => e.volatile)).toBe(true)
    })

    it('settles an awaited flip with disconnected when the connection drops', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      let outcome: unknown
      act(() => {
        void result.current.flip(3).then(r => (outcome = r))
      })
      await act(async () => socket.drop())
      expect(outcome).toEqual({ ok: false, error: 'disconnected' })
      expect(result.current.pendingFlip).toBeNull()
    })

    it('settles every in-flight command on unmount', async () => {
      const { socket, result, unmount } = connected()
      act(() => socket.serverEmit('room:state', view()))
      const outcomes: unknown[] = []
      act(() => {
        void result.current.flip(1).then(r => outcomes.push(r))
        void result.current.requestRematch().then(r => outcomes.push(r))
        void result.current.join('aB3dE6gH9k').then(r => outcomes.push(r))
      })
      unmount()
      await act(async () => {})
      expect(outcomes).toEqual(Array(3).fill({ ok: false, error: 'disconnected' }))
      await act(async () => socket.emitted[0].ack?.({ ok: true })) // a late ack changes nothing
      expect(outcomes).toHaveLength(3)
    })

    it('settles in-flight commands when the socket is replaced', async () => {
      const first = new FakeSocket()
      const second = new FakeSocket()
      const hook = renderHook(({ socket }) => useVersusGame({ socket }), { initialProps: { socket: first } })
      act(() => first.open())
      let outcome: unknown
      act(() => {
        void hook.result.current.join('aB3dE6gH9k').then(r => (outcome = r))
      })
      hook.rerender({ socket: second })
      await act(async () => {})
      expect(outcome).toEqual({ ok: false, error: 'disconnected' })
      expect(first.listenerCount()).toBe(0)
      expect(second.connectCalls).toBe(1)
    })

    it('retries a failed successor join, bounded, then exposes a recoverable error', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', finishedWithSuccessor()))
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        expect(socket.emitsOf('room:join')).toHaveLength(attempt)
        await act(async () => socket.emitsOf('room:join')[attempt - 1].ack?.({ ok: false, error: 'invalid' }))
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000)
        })
      }
      expect(socket.emitsOf('room:join')).toHaveLength(3)
      expect(result.current.error).toEqual({ kind: 'join-failed', error: 'invalid' })
    })

    it('a successor join that succeeds is not repeated, and a reconnection rejoins the successor', async () => {
      const { socket } = connected()
      act(() => socket.serverEmit('room:state', finishedWithSuccessor()))
      await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: true, seat: 0 }))
      act(() => socket.serverEmit('room:state', finishedWithSuccessor(10)))
      expect(socket.emitsOf('room:join')).toHaveLength(1)
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: next.code }, { code: next.code }])
    })

    it('an interrupted successor join is redone after reconnecting, to the successor', async () => {
      const { socket } = connected()
      act(() => socket.serverEmit('room:state', finishedWithSuccessor()))
      await act(async () => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: next.code }, { code: next.code }])
    })

    it('refreshes the clock skew from an equal-version snapshot, but not from a stale one', () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view({ version: 4, turn: 1 })))
      expect(result.current.clockSkewMs).toBe(0)
      act(() => socket.serverEmit('room:state', view({ version: 4, turn: 0, serverNow: new Date(NOW + 7000).toISOString() })))
      expect(result.current.clockSkewMs).toBe(7000)
      expect(result.current.room?.turn).toBe(1)
      act(() => socket.serverEmit('room:state', view({ version: 3, serverNow: new Date(NOW + 9000).toISOString() })))
      expect(result.current.clockSkewMs).toBe(7000)
    })
  })
  describe('review round 2', () => {
    it('empties the send buffer on disconnect, before any reconnection can flush it', () => {
      const { socket } = connected()
      socket.sendBuffer.push({ type: 2, data: ['card:flip'] })
      act(() => socket.drop())
      expect(socket.sendBuffer).toHaveLength(0)
    })

    it('empties the buffer of the real socket.io-client Socket on disconnect', () => {
      const real = createVersusSocket({ baseUrl: 'http://localhost:1' }) as unknown as {
        sendBuffer: unknown[]
        connect: () => unknown
        onclose: (reason: string) => void
        connected: boolean
        off: (...args: unknown[]) => unknown
      }
      vi.spyOn(real, 'connect').mockReturnValue(real) // no network in the test
      const { unmount } = renderHook(() => useVersusGame({ socket: real as never }))
      real.sendBuffer.push({ type: 2, data: ['card:flip', {}] })
      act(() => real.onclose('transport close'))
      expect(real.sendBuffer).toHaveLength(0)
      unmount()
    })

    it('a flip overlapping another command still clears its pending state on ack', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.flip(3)
        void result.current.requestRematch()
      })
      await act(async () => socket.emitsOf('card:flip')[0].ack?.({ ok: true }))
      expect(result.current.pendingFlip).toBeNull()
      act(() => {
        void result.current.flip(4)
      })
      expect(result.current.pendingFlip).toBe(4)
    })

    it('a flip overlapping another command clears on timeout and on disconnect', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.flip(3)
        void result.current.join('aB3dE6gH9k')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(FLIP_ACK_TIMEOUT_MS)
      })
      expect(result.current.pendingFlip).toBeNull()
      act(() => {
        void result.current.flip(5)
        void result.current.requestRematch()
      })
      expect(result.current.pendingFlip).toBe(5)
      await act(async () => socket.drop())
      expect(result.current.pendingFlip).toBeNull()
    })

    it('rejoins a join that was dropped while disconnected', async () => {
      const { socket, result } = setup()
      let outcome: unknown
      await act(async () => {
        outcome = await result.current.join('aB3dE6gH9k')
      })
      expect(outcome).toEqual({ ok: false, error: 'disconnected' })
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'aB3dE6gH9k' }])
    })

    it('rejoins an applied join whose first room:state was lost', async () => {
      const { socket, result } = connected()
      act(() => {
        void result.current.join('aB3dE6gH9k')
      })
      await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: true, seat: 1 }))
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'aB3dE6gH9k' }, { code: 'aB3dE6gH9k' }])
    })

    it('forgets the join target on leave and replaces it on a new join', async () => {
      const { socket, result } = connected()
      act(() => {
        void result.current.join('aB3dE6gH9k')
      })
      await act(async () => {
        await result.current.leave()
      })
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join')).toHaveLength(1)
      act(() => {
        void result.current.join('zY9xW8vU7t')
      })
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload).at(-1)).toEqual({ code: 'zY9xW8vU7t' })
    })
  })
  describe('review round 3', () => {
    it('reconnecting after an interrupted join(B) while in room A joins B', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      await act(async () => {
        void result.current.join('zY9xW8vU7t')
        socket.drop()
      })
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: 'zY9xW8vU7t' }, { code: 'zY9xW8vU7t' }])
    })

    it('once the explicit join delivers its state, recovery follows the current room', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.join('zY9xW8vU7t')
      })
      act(() => socket.serverEmit('room:state', view({ matchId: B, code: 'zY9xW8vU7t', version: 1 })))
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload).at(-1)).toEqual({ code: 'zY9xW8vU7t' })
      expect(socket.emitsOf('room:join')).toHaveLength(2)
    })

    it('leave abandons recovery: a reconnection does not rejoin the current room', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.leave()
      })
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join')).toHaveLength(0)
    })

    it('a new join after leave resumes recovery', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.leave()
      })
      act(() => {
        void result.current.join('aB3dE6gH9k')
      })
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload).at(-1)).toEqual({ code: 'aB3dE6gH9k' })
    })

    it('leave stops an automatic join that is retrying', async () => {
      const { socket, result } = connected()
      const next = { matchId: B, code: 'zY9xW8vU7t' }
      act(() => socket.serverEmit('room:state', view({ phase: 'finished', rematch: { state: 'accepted', next }, version: 9 })))
      await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'invalid' }))
      act(() => {
        void result.current.leave()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(socket.emitsOf('room:join')).toHaveLength(1)
      expect(result.current.error).toBeNull()
    })
  })
  describe('review round 4', () => {
    const C = 'k1L2m3N4o5';
    it('ignores the state of a room after leave and tells the server once', () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.leave()
      })
      expect(result.current.room).toBeNull()
      act(() => socket.serverEmit('room:state', view({ matchId: B, code: 'zY9xW8vU7t', version: 1 })))
      act(() => socket.serverEmit('room:state', view({ matchId: B, code: 'zY9xW8vU7t', version: 2 })))
      expect(result.current.room).toBeNull()
      const leaves = socket.emitsOf('room:leave').map(e => e.payload)
      expect(leaves).toEqual([{ matchId: A }, { matchId: B }])
    })

    it('join(C) supersedes a pending automatic retry to B', async () => {
      const { socket, result } = connected()
      const next = { matchId: B, code: 'zY9xW8vU7t' }
      act(() => socket.serverEmit('room:state', view({ phase: 'finished', rematch: { state: 'accepted', next }, version: 9 })))
      await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'invalid' }))
      act(() => {
        void result.current.join(C)
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(socket.emitsOf('room:join').map(e => e.payload)).toEqual([{ code: next.code }, { code: C }])
    })

    it('a definitive rejection of join(B) restores room A for the next reconnection', async () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view()))
      act(() => {
        void result.current.join('zY9xW8vU7t')
      })
      await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'full' }))
      expect(result.current.error).toEqual({ kind: 'join-failed', error: 'full' })
      act(() => socket.drop())
      act(() => socket.open())
      expect(socket.emitsOf('room:join').map(e => e.payload).at(-1)).toEqual({ code: 'aB3dE6gH9k' })
    })

    it('A, then B, then A again shows A', () => {
      const { socket, result } = connected()
      act(() => socket.serverEmit('room:state', view({ version: 5 })))
      act(() => {
        void result.current.join('zY9xW8vU7t')
      })
      act(() => socket.serverEmit('room:state', view({ matchId: B, code: 'zY9xW8vU7t', version: 1 })))
      expect(result.current.room?.matchId).toBe(B)
      act(() => {
        void result.current.join('aB3dE6gH9k')
      })
      act(() => socket.serverEmit('room:state', view({ version: 6 })))
      expect(result.current.room?.matchId).toBe(A)
    })
  })
})
