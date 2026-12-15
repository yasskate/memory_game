import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdentityError, type IdentityApi, type Identity } from './identityClient'
import { RETRY_INTERVAL_MS, RETRY_WINDOW_MS, useIdentity } from './useIdentity'
import { REQUEST_TIMEOUT_MS } from './identityClient'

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

  describe('operation ordering', () => {
    const deferred = <T,>() => {
      let resolve!: (value: T) => void
      let reject!: (error: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }

    it('a late empty session result does not overwrite a newly created identity', async () => {
      const session = deferred<Identity | null>()
      const api = fakeApi({ getSession: vi.fn(() => session.promise) })
      const { result } = renderHook(() => useIdentity(api))
      let started!: Promise<unknown>
      act(() => {
        started = result.current.start()
      })
      await act(() => result.current.createGuest('ZorroVeloz42'))
      expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
      await act(async () => {
        session.resolve(null)
        await started
      })
      expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
    })

    it('a failed write after an aborted session lookup ends in a stable state, not loading', async () => {
      const session = deferred<Identity | null>()
      const api = fakeApi({
        getSession: vi.fn(() => session.promise),
        createGuest: vi.fn(async () => {
          throw new IdentityError('taken')
        }),
      })
      const { result } = renderHook(() => useIdentity(api))
      act(() => void result.current.start())
      expect(result.current.state.status).toBe('loading')
      await act(() => result.current.createGuest('Taken01'))
      expect(result.current.state.status).not.toBe('loading')
      expect(result.current.state).toEqual({ status: 'no-identity', checked: false })
    })

    it('a stale session result resolving late leaves the retry hook of the newer write untouched', async () => {
      const session = deferred<Identity | null>()
      const createGuest = vi
        .fn<IdentityApi['createGuest']>()
        .mockRejectedValueOnce(new IdentityError('version-unsupported', 'old'))
        .mockImplementation(async nickname => ({ ...ana, nickname }))
      const api = fakeApi({ getSession: vi.fn(() => session.promise), createGuest })
      const { result } = renderHook(() => useIdentity(api))
      let started!: Promise<unknown>
      act(() => {
        started = result.current.start()
      })
      await act(() => result.current.createGuest('ZorroVeloz42'))
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'none' })
      await act(async () => {
        session.resolve(ana) // the api ignored the abort signal and answers late
        await started
      })
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'none' })
      await act(() => result.current.retry())
      expect(createGuest).toHaveBeenCalledTimes(2)
      expect(api.getSession).toHaveBeenCalledTimes(1)
      expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
    })

    it('aborts the superseded session request', async () => {
      let signal: AbortSignal | undefined
      const api = fakeApi({
        getSession: vi.fn((s?: AbortSignal) => {
          signal = s
          return new Promise<Identity | null>(() => {})
        }),
      })
      const { result } = renderHook(() => useIdentity(api))
      act(() => void result.current.start())
      await act(() => result.current.createGuest('ZorroVeloz42'))
      expect(signal?.aborted).toBe(true)
    })

    it('start is ignored while a write is in flight, so the write result stands', async () => {
      const create = deferred<Identity>()
      const api = fakeApi({ createGuest: vi.fn(() => create.promise) })
      const { result } = renderHook(() => useIdentity(api))
      let created!: Promise<unknown>
      act(() => {
        created = result.current.createGuest('ZorroVeloz42')
      })
      let ignored!: Promise<unknown>
      act(() => {
        ignored = result.current.start()
      })
      expect(api.getSession).not.toHaveBeenCalled()
      await act(async () => {
        create.resolve(ana)
        await created
        await ignored
      })
      expect(result.current.identity).toEqual(ana)
    })

    it('a failed write restores only its own baseline, not a newer state', async () => {
      const update = deferred<Identity>()
      const api = fakeApi({ getSession: vi.fn(async () => ana), updateNickname: vi.fn(() => update.promise) })
      const { result } = renderHook(() => useIdentity(api))
      await act(() => result.current.start())
      let edit!: Promise<unknown>
      act(() => {
        edit = result.current.updateNickname('Otro01')
      })
      await act(async () => {
        update.reject(new IdentityError('taken'))
        await edit
      })
      expect(result.current.identity).toEqual(ana)
    })
  })

  describe('requests are aborted on unmount', () => {
    it('aborts the pending request and does not update state afterwards', async () => {
      let signal: AbortSignal | undefined
      let resolve: (value: Identity | null) => void = () => {}
      const api = fakeApi({
        getSession: vi.fn((s?: AbortSignal) => {
          signal = s
          return new Promise<Identity | null>(r => (resolve = r))
        }),
      })
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { result, unmount } = renderHook(() => useIdentity(api))
      let started!: Promise<unknown>
      act(() => {
        started = result.current.start()
      })
      unmount()
      expect(signal?.aborted).toBe(true)
      resolve(ana)
      await started
      expect(errorSpy).not.toHaveBeenCalled()
      errorSpy.mockRestore()
    })
  })

  describe('version-unsupported', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    const versionError = (client: 'old' | 'new') => new IdentityError('version-unsupported', client)
    const begin = <T,>(fn: () => Promise<T>) => {
      let promise!: Promise<T>
      act(() => {
        promise = fn()
      })
      return promise
    }

    it('an old client is told to reload and does not retry by itself', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw versionError('old')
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
        .mockRejectedValueOnce(versionError('new'))
        .mockRejectedValueOnce(versionError('new'))
        .mockResolvedValue(ana)
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'waiting' })
      expect(getSession).toHaveBeenCalledTimes(1)

      await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS - 1))
      expect(getSession).toHaveBeenCalledTimes(1)
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(getSession).toHaveBeenCalledTimes(2)
      await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS))
      await started
      expect(getSession).toHaveBeenCalledTimes(3)
      expect(result.current.state).toEqual({ status: 'identified', identity: ana })
    })

    it('uses a real 5-minute deadline: slow responses use up the window sooner', async () => {
      // Each attempt takes 9 s to fail, so fewer than 20 retries fit in 300 s.
      const getSession = vi.fn<IdentityApi['getSession']>(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(versionError('new')), 9_000)
          }),
      )
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS * 2))
      await started
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })
      expect(getSession.mock.calls.length).toBeLessThan(1 + RETRY_WINDOW_MS / RETRY_INTERVAL_MS)
      expect(getSession.mock.calls.length).toBeGreaterThanOrEqual(2)
    })

    it('gives up after 5 minutes and offers a manual retry', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw versionError('new')
      })
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS))
      await started
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })
      const calls = getSession.mock.calls.length
      // The attempt that would start exactly at the deadline is not made.
      expect(calls).toBe(RETRY_WINDOW_MS / RETRY_INTERVAL_MS)
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS))
      expect(getSession).toHaveBeenCalledTimes(calls)

      getSession.mockResolvedValue(ana)
      await act(() => result.current.retry())
      expect(result.current.identity).toEqual(ana)
    })

    it('stops retrying on unmount', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw versionError('new')
      })
      const { result, unmount } = renderHook(() => useIdentity(fakeApi({ getSession })))
      begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(0))
      unmount()
      await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS)
      expect(getSession).toHaveBeenCalledTimes(1)
    })

    it('the deadline also caps the last request: a hung request ends exhausted at the deadline', async () => {
      let calls = 0
      let lastSignal: AbortSignal | undefined
      const getSession = vi.fn<IdentityApi['getSession']>(
        (signal?: AbortSignal) =>
          new Promise((_, reject) => {
            calls += 1
            if (calls === 1) setTimeout(() => reject(versionError('new')), 9_000)
            else if (calls < 20) reject(versionError('new'))
            else {
              lastSignal = signal
              signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            }
          }),
      )
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(294_000))
      expect(getSession).toHaveBeenCalledTimes(20)
      expect(lastSignal?.aborted).toBe(false)
      await act(() => vi.advanceTimersByTimeAsync(5_999))
      expect(lastSignal?.aborted).toBe(false)
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(lastSignal?.aborted).toBe(true)
      expect(await started).toMatchObject({ ok: false, error: { kind: 'version-unsupported' } })
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })
    })

    it('settles at the deadline even when the api ignores the abort signal and never settles', async () => {
      let calls = 0
      const getSession = vi.fn<IdentityApi['getSession']>(() => {
        calls += 1
        if (calls === 1) return new Promise((_, reject) => setTimeout(() => reject(versionError('new')), 9_000))
        if (calls < 20) return Promise.reject(versionError('new'))
        return new Promise(() => {}) // ignores the signal
      })
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS))
      expect(await started).toMatchObject({ ok: false, error: { kind: 'version-unsupported' } })
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })
      expect(getSession).toHaveBeenCalledTimes(20)
    })

    it('does not start a new attempt when the deadline has been reached', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(async () => {
        throw versionError('new')
      })
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS))
      await started
      expect(getSession).toHaveBeenCalledTimes(RETRY_WINDOW_MS / RETRY_INTERVAL_MS)
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })
    })

    it('a request that ignores the signal still ends as network after the timeout, outside the retry loop', async () => {
      const getSession = vi.fn<IdentityApi['getSession']>(() => new Promise(() => {}))
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1))
      expect(result.current.state.status).toBe('loading')
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(await started).toMatchObject({ ok: false, error: { kind: 'network' } })
      expect(result.current.state).toMatchObject({ status: 'error', error: { kind: 'network' }, retry: 'none' })
    })

    it('a request is aborted after the request timeout when the deadline is far', async () => {
      let signal: AbortSignal | undefined
      const getSession = vi.fn<IdentityApi['getSession']>(
        (s?: AbortSignal) =>
          new Promise((_, reject) => {
            signal = s
            s?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          }),
      )
      const { result } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS))
      expect(signal?.aborted).toBe(true)
      expect(await started).toMatchObject({ ok: false, error: { kind: 'network' } })
      expect(result.current.state).toMatchObject({ status: 'error', error: { kind: 'network' }, retry: 'none' })
    })

    it('unmounting during the last request is clean', async () => {
      let calls = 0
      let lastSignal: AbortSignal | undefined
      const getSession = vi.fn<IdentityApi['getSession']>(
        (signal?: AbortSignal) =>
          new Promise((_, reject) => {
            calls += 1
            if (calls === 1) setTimeout(() => reject(versionError('new')), 9_000)
            else if (calls < 20) reject(versionError('new'))
            else {
              lastSignal = signal
              signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
            }
          }),
      )
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { result, unmount } = renderHook(() => useIdentity(fakeApi({ getSession })))
      const started = begin(() => result.current.start())
      await act(() => vi.advanceTimersByTimeAsync(294_000))
      unmount()
      expect(lastSignal?.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS)
      await started
      expect(getSession).toHaveBeenCalledTimes(20)
      expect(errorSpy).not.toHaveBeenCalled()
      errorSpy.mockRestore()
    })

    it.each([
      ['success', async (n: string) => ({ ...ana, nickname: n }), { ok: true }],
      ['taken', async () => { throw new IdentityError('taken') }, { ok: false, error: { kind: 'taken' } }],
      ['network', async () => { throw new IdentityError('network') }, { ok: false, error: { kind: 'network' } }],
    ])('retry() after exhaustion returns the authoritative %s result of the write', async (_n, final, expected) => {
      const createGuest = vi.fn<IdentityApi['createGuest']>().mockRejectedValue(versionError('new'))
      const { result } = renderHook(() => useIdentity(fakeApi({ createGuest })))
      const first = begin(() => result.current.createGuest('ZorroVeloz42'))
      await act(() => vi.advanceTimersByTimeAsync(RETRY_WINDOW_MS))
      expect(await first).toMatchObject({ ok: false, error: { kind: 'version-unsupported' } })
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'exhausted' })

      createGuest.mockImplementation(final)
      const outcome = await act(() => result.current.retry())
      expect(outcome).toMatchObject(expected)
      expect(createGuest).toHaveBeenLastCalledWith('ZorroVeloz42', expect.anything())
      if (expected.ok) expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
      else expect(result.current.state).toEqual({ status: 'no-identity', checked: false })
    })

    it.each([
      ['success', async (n: string) => ({ ...ana, nickname: n }), { ok: true }],
      [
        'taken',
        async () => {
          throw new IdentityError('taken')
        },
        { ok: false, error: { kind: 'taken' } },
      ],
      [
        'network',
        async () => {
          throw new IdentityError('network')
        },
        { ok: false, error: { kind: 'network' } },
      ],
    ])('a write retried after version-unsupported resolves with the final %s outcome', async (_name, final, expected) => {
      const createGuest = vi
        .fn<IdentityApi['createGuest']>()
        .mockRejectedValueOnce(versionError('new'))
        .mockImplementation(final)
      const { result } = renderHook(() => useIdentity(fakeApi({ createGuest })))
      let settled = false
      const created = begin(() => result.current.createGuest('ZorroVeloz42')).then(value => {
        settled = true
        return value
      })
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(settled).toBe(false)
      expect(result.current.state).toMatchObject({ status: 'error', retry: 'waiting' })
      await act(() => vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS))
      expect(await created).toMatchObject(expected)
      expect(createGuest).toHaveBeenCalledTimes(2)
      if (expected.ok) expect(result.current.identity?.nickname).toBe('ZorroVeloz42')
      else expect(result.current.state).toEqual({ status: 'no-identity', checked: false })
    })
  })
})
