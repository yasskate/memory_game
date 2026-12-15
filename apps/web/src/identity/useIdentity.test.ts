import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdentityError, type IdentityApi, type Identity } from './identityClient'
import { RETRY_INTERVAL_MS, RETRY_WINDOW_MS, useIdentity } from './useIdentity'

const ana: Identity = { id: 'u1', nickname: 'ZorroVeloz42', isGuest: true }

const fakeApi = (overrides: Partial<IdentityApi> = {}): IdentityApi => ({
  getSession: vi.fn(async () => null),
  createGuest: vi.fn(async nickname => ({ ...ana, nickname })),
  checkAvailability: vi.fn(async () => true),
  updateNickname: vi.fn(async nickname => ({ ...ana, nickname })),
  ...overrides,
})

const flush = () => act(async () => {})

describe('useIdentity', () => {
  it('does nothing until the flow starts (no automatic request or identity)', () => {
    const api = fakeApi()
    const { result } = renderHook(() => useIdentity(api))
    expect(result.current.state).toEqual({ status: 'no-identity', checked: false })
    expect(result.current.needsNickname).toBe(false)
    expect(api.getSession).not.toHaveBeenCalled()
    expect(api.createGuest).not.toHaveBeenCalled()
  })

  it('reuses an existing session', async () => {
    const api = fakeApi({ getSession: vi.fn(async () => ana) })
    const { result } = renderHook(() => useIdentity(api))
    await act(() => result.current.start())
    expect(result.current.state).toEqual({ status: 'identified', identity: ana })
    expect(api.createGuest).not.toHaveBeenCalled()
  })

  it('asks for a nickname when the flow starts without a session, passing through loading', async () => {
    let resolve: (value: null) => void = () => {}
    const api = fakeApi({ getSession: vi.fn(() => new Promise<null>(r => (resolve = r))) })
    const { result } = renderHook(() => useIdentity(api))
    let started: Promise<unknown> = Promise.resolve()
    act(() => {
      started = result.current.start()
    })
    expect(result.current.state.status).toBe('loading')
    await act(async () => {
      resolve(null)
      await started
    })
    expect(result.current.state).toEqual({ status: 'no-identity', checked: true })
    expect(result.current.needsNickname).toBe(true)
  })

  it('creates one guest even when submitted twice at once', async () => {
    const api = fakeApi()
    const { result } = renderHook(() => useIdentity(api))
    await act(async () => {
      const [first, second] = await Promise.all([
        result.current.createGuest('ZorroVeloz42'),
        result.current.createGuest('ZorroVeloz42'),
      ])
      expect(first).toEqual(second)
    })
    expect(api.createGuest).toHaveBeenCalledTimes(1)
    expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
  })

  it('recovers from a taken nickname and a network failure without changing state', async () => {
    const createGuest = vi
      .fn<IdentityApi['createGuest']>()
      .mockRejectedValueOnce(new IdentityError('taken'))
      .mockRejectedValueOnce(new IdentityError('network'))
      .mockImplementation(async nickname => ({ ...ana, nickname }))
    const { result } = renderHook(() => useIdentity(fakeApi({ createGuest })))
    await act(() => result.current.start())

    let outcome = await act(() => result.current.createGuest('Taken01'))
    expect(outcome).toMatchObject({ ok: false, error: { kind: 'taken' } })
    expect(result.current.needsNickname).toBe(true)
    outcome = await act(() => result.current.createGuest('Taken02'))
    expect(outcome).toMatchObject({ ok: false, error: { kind: 'network' } })
    expect(result.current.needsNickname).toBe(true)
    outcome = await act(() => result.current.createGuest('Libre03'))
    expect(outcome.ok).toBe(true)
    expect(result.current.identity?.nickname).toBe('Libre03')
  })

  it('reflects the confirmed value after an edit', async () => {
    const api = fakeApi({
      getSession: vi.fn(async () => ana),
      updateNickname: vi.fn(async () => ({ ...ana, nickname: 'ConfirmadoPorServidor' })),
    })
    const { result } = renderHook(() => useIdentity(api))
    await act(() => result.current.start())
    await act(() => result.current.updateNickname('lo que escribi'))
    expect(result.current.identity?.nickname).toBe('ConfirmadoPorServidor')
  })

  it('keeps the old identity when an edit fails', async () => {
    const api = fakeApi({
      getSession: vi.fn(async () => ana),
      updateNickname: vi.fn(async () => {
        throw new IdentityError('taken')
      }),
    })
    const { result } = renderHook(() => useIdentity(api))
    await act(() => result.current.start())
    await act(() => result.current.updateNickname('Otro01'))
    expect(result.current.identity).toEqual(ana)
  })

  it('returns to no identity when the session expired during an edit', async () => {
    const api = fakeApi({
      getSession: vi.fn(async () => ana),
      updateNickname: vi.fn(async () => {
        throw new IdentityError('unauthorized')
      }),
    })
    const { result } = renderHook(() => useIdentity(api))
    await act(() => result.current.start())
    await act(() => result.current.updateNickname('Otro01'))
    expect(result.current.state).toEqual({ status: 'no-identity', checked: true })
    expect(result.current.needsNickname).toBe(true)
  })

  it('goes to the error state when the session check fails and lets the user retry', async () => {
    const getSession = vi
      .fn<IdentityApi['getSession']>()
      .mockRejectedValueOnce(new IdentityError('network'))
      .mockResolvedValue(ana)
    const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
    await act(() => result.current.start())
    expect(result.current.state).toMatchObject({ status: 'error', error: { kind: 'network' }, retry: 'none' })
    await act(() => result.current.start())
    expect(result.current.identity).toEqual(ana)
  })

  it('works without an API (solo only): no requests, no identity, no crash', async () => {
    const { result } = renderHook(() => useIdentity(null))
    await act(() => result.current.start())
    expect(result.current.state).toEqual({ status: 'no-identity', checked: false })
    expect(result.current.needsNickname).toBe(false)
    const outcome = await act(() => result.current.createGuest('ZorroVeloz42'))
    expect(outcome).toMatchObject({ ok: false, error: { kind: 'network' } })
  })

  it('never writes the identity to web storage', async () => {
    const api = fakeApi({ getSession: vi.fn(async () => ana) })
    const { result } = renderHook(() => useIdentity(api))
    await act(() => result.current.start())
    await act(() => result.current.createGuest('ZorroVeloz42'))
    expect(window.localStorage).toHaveLength(0)
    expect(window.sessionStorage).toHaveLength(0)
  })

  describe('version-unsupported', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('an old client is told to reload and does not retry by itself', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw new IdentityError('version-unsupported', 'old')
      })
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      await act(() => result.current.start())
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'none', error: { client: 'old' } })
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS * 2))
      expect(getSession).toHaveBeenCalledTimes(1)
    })

    it('a newer client retries every 15 s and recovers when the server catches up', async () => {
      const getSession = vi
        .fn<IdentityApi['getSession']>()
        .mockRejectedValueOnce(new IdentityError('version-unsupported', 'new'))
        .mockRejectedValueOnce(new IdentityError('version-unsupported', 'new'))
        .mockResolvedValue(ana)
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      await act(() => result.current.start())
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'waiting' })
      expect(getSession).toHaveBeenCalledTimes(1)

      await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS - 1))
      expect(getSession).toHaveBeenCalledTimes(1)
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(getSession).toHaveBeenCalledTimes(2)
      await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS))
      expect(getSession).toHaveBeenCalledTimes(3)
      expect(result.current.state).toEqual({ status: 'identified', identity: ana })
    })

    it('gives up after 5 minutes and offers a manual retry', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw new IdentityError('version-unsupported', 'new')
      })
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      await act(() => result.current.start())
      for (let elapsed = 0; elapsed < RETRY_WINDOW_MS; elapsed += RETRY_INTERVAL_MS) {
        await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS))
      }
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })
      const calls = getSession.mock.calls.length
      expect(calls).toBe(1 + RETRY_WINDOW_MS / RETRY_INTERVAL_MS)
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS))
      expect(getSession).toHaveBeenCalledTimes(calls)

      getSession.mockResolvedValue(ana)
      await act(() => result.current.retry())
      expect(result.current.identity).toEqual(ana)
    })

    it('stops retrying on unmount', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw new IdentityError('version-unsupported', 'new')
      })
      const { result, unmount } = renderHook(() => useIdentity(fakeApi({ getSession })))
      await act(() => result.current.start())
      unmount()
      await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS)
      expect(getSession).toHaveBeenCalledTimes(1)
    })

    it('retries a rejected nickname write once the server accepts the version', async () => {
      const createGuest = vi
        .fn<IdentityApi['createGuest']>()
        .mockRejectedValueOnce(new IdentityError('version-unsupported', 'new'))
        .mockImplementation(async nickname => ({ ...ana, nickname }))
      const { result } = renderHook(() => useIdentity(fakeApi({ createGuest })))
      await act(() => result.current.createGuest('ZorroVeloz42'))
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'waiting' })
      await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS))
      await flush()
      expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
      expect(createGuest).toHaveBeenCalledTimes(2)
    })
  })
})
