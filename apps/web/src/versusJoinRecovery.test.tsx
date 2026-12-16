import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import VersusRoom from './components/versus/VersusRoom'
import { translations } from './i18n/translations'
import { CODE, roomView } from './test/versusRoom'
import { FakeSocket } from './test/fakeSocket'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const mount = async () => {
  const socket = new FakeSocket()
  socket.open()
  render(<VersusRoom strings={translations.es} code={CODE} socket={socket} onLeave={vi.fn()} />)
  await act(async () => {})
  return socket
}

describe('joining a room served by another process', () => {
  it('shows no error while waiting, and the room once the owner answers', async () => {
    const socket = await mount()
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 2 }))
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => vi.advanceTimersByTime(2_000))
    act(() => socket.open())
    await act(async () => socket.emitsOf('room:join')[1].ack?.({ ok: true, seat: 0 }))
    act(() => socket.serverEmit('room:state', roomView({ phase: 'waiting', players: [roomView().players[0]!] })))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('group', { name: /Ana/ })).toBeInTheDocument()
  })

  it('clears a failed join once the room is recovered', async () => {
    const socket = await mount()
    // A non-definitive failure is shown, then the automatic retry succeeds.
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'invalid' }))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    act(() => socket.serverEmit('room:state', roomView()))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says so only after the lease time, when nobody ever served the room', async () => {
    const socket = await mount()
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 2 }))
    act(() => vi.advanceTimersByTime(89_000))
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('an explicit retry after the deadline clears the old failure and shows no banner while it waits again', async () => {
    const socket = await mount()
    await act(async () => socket.emitsOf('room:join')[0].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 2 }))
    act(() => vi.advanceTimersByTime(91_000))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Intentar de nuevo' }))
    await act(async () => {})
    const joins = socket.emitsOf('room:join')
    await act(async () => joins[joins.length - 1].ack?.({ ok: false, error: 'moved', retryAfterSeconds: 2 }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Intentar de nuevo' })).toBeNull()
  })
})
